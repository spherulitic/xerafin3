package auth

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func newTestKey(t *testing.T) (*rsa.PrivateKey, string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate RSA key: %v", err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatalf("marshal public key: %v", err)
	}
	return key, base64.StdEncoding.EncodeToString(der)
}

func fakeKeycloak(t *testing.T, publicKey string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"public_key": publicKey})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func signToken(t *testing.T, key *rsa.PrivateKey, claims Claims) string {
	t.Helper()
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	signed, err := token.SignedString(key)
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	return signed
}

func validClaims() Claims {
	return Claims{
		Sub:  "user-1",
		Name: "Alice",
		RegisteredClaims: jwt.RegisteredClaims{
			Audience:  jwt.ClaimStrings{"x-client"},
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	}
}

func newTestMiddleware(url string) *Middleware {
	m := NewMiddleware(url, "x-client")
	m.maxRetries = 1
	m.sleepFn = func(time.Duration) {}
	return m
}

func TestWrapPublicRouteBypassesAuth(t *testing.T) {
	var hits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	var called bool
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		if r.Context().Value(ContextKeyUUID) != nil {
			t.Error("public route should not have uuid in context")
		}
		w.WriteHeader(http.StatusNoContent)
	})

	m := newTestMiddleware(srv.URL)
	h := m.Wrap(map[string]bool{"/health": true}, next)

	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNoContent)
	}
	if !called {
		t.Fatal("next handler was not called")
	}
	if got := atomic.LoadInt32(&hits); got != 0 {
		t.Fatalf("keycloak was fetched %d times for a public route", got)
	}
}

func TestWrapAuthentication(t *testing.T) {
	key, pub := newTestKey(t)
	otherKey, _ := newTestKey(t)
	srv := fakeKeycloak(t, pub)

	hsToken, err := jwt.NewWithClaims(jwt.SigningMethodHS256, validClaims()).SignedString([]byte("secret"))
	if err != nil {
		t.Fatalf("sign HS256 token: %v", err)
	}

	tests := []struct {
		name       string
		authHeader string
		wantStatus int
	}{
		{
			name:       "valid token",
			authHeader: "Bearer " + signToken(t, key, validClaims()),
			wantStatus: http.StatusNoContent,
		},
		{
			name:       "missing authorization header",
			authHeader: "",
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:       "malformed token",
			authHeader: "Bearer not-a-jwt",
			wantStatus: http.StatusUnauthorized,
		},
		{
			name: "wrong audience",
			authHeader: "Bearer " + signToken(t, key, func() Claims {
				c := validClaims()
				c.Audience = jwt.ClaimStrings{"other-client"}
				return c
			}()),
			wantStatus: http.StatusUnauthorized,
		},
		{
			name: "expired token",
			authHeader: "Bearer " + signToken(t, key, func() Claims {
				c := validClaims()
				c.ExpiresAt = jwt.NewNumericDate(time.Now().Add(-time.Hour))
				return c
			}()),
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:       "signed by wrong key",
			authHeader: "Bearer " + signToken(t, otherKey, validClaims()),
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:       "non-RSA algorithm",
			authHeader: "Bearer " + hsToken,
			wantStatus: http.StatusUnauthorized,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var gotUUID, gotName string
			var gotHeaders map[string]string
			next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotUUID, _ = r.Context().Value(ContextKeyUUID).(string)
				gotName, _ = r.Context().Value(ContextKeyName).(string)
				gotHeaders, _ = r.Context().Value(ContextKeyHeaders).(map[string]string)
				w.WriteHeader(http.StatusNoContent)
			})

			m := newTestMiddleware(srv.URL)
			h := m.Wrap(map[string]bool{}, next)

			req := httptest.NewRequest(http.MethodGet, "/getChats", nil)
			if tt.authHeader != "" {
				req.Header.Set("Authorization", tt.authHeader)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d (body: %s)", rec.Code, tt.wantStatus, rec.Body.String())
			}

			if tt.wantStatus == http.StatusNoContent {
				if gotUUID != "user-1" {
					t.Errorf("uuid = %q, want %q", gotUUID, "user-1")
				}
				if gotName != "Alice" {
					t.Errorf("name = %q, want %q", gotName, "Alice")
				}
				rawToken := strings.TrimPrefix(tt.authHeader, "Bearer ")
				if gotHeaders == nil {
					t.Fatal("headers missing from context")
				}
				if gotHeaders["Authorization"] != rawToken {
					t.Errorf("Authorization = %q, want %q", gotHeaders["Authorization"], rawToken)
				}
				if gotHeaders["Accept"] != "application/json" {
					t.Errorf("Accept = %q, want %q", gotHeaders["Accept"], "application/json")
				}
			} else {
				if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
					t.Errorf("Content-Type = %q, want application/json", ct)
				}
				if !strings.Contains(rec.Body.String(), `"error"`) {
					t.Errorf("expected error JSON body, got %q", rec.Body.String())
				}
			}
		})
	}
}

func TestWrapInvalidPublicKey(t *testing.T) {
	srv := fakeKeycloak(t, "not-a-valid-public-key")
	m := newTestMiddleware(srv.URL)
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("next handler should not be called")
	})
	h := m.Wrap(map[string]bool{}, next)

	req := httptest.NewRequest(http.MethodGet, "/getChats", nil)
	req.Header.Set("Authorization", "Bearer some-token")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusUnauthorized)
	}
	if !strings.Contains(rec.Body.String(), "invalid public key") {
		t.Errorf("body = %q, want invalid public key error", rec.Body.String())
	}
}

func TestWrapKeycloakFetchFailure(t *testing.T) {
	var attempts int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&attempts, 1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	var delays []time.Duration
	m := NewMiddleware(srv.URL, "x-client")
	m.maxRetries = 3
	m.baseDelay = time.Millisecond
	m.maxDelay = 3 * time.Millisecond
	m.sleepFn = func(d time.Duration) { delays = append(delays, d) }

	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("next handler should not be called")
	})
	h := m.Wrap(map[string]bool{}, next)

	req := httptest.NewRequest(http.MethodGet, "/getChats", nil)
	req.Header.Set("Authorization", "Bearer some-token")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusServiceUnavailable)
	}
	if got := atomic.LoadInt32(&attempts); got != 3 {
		t.Errorf("attempts = %d, want 3", got)
	}
	if len(delays) != 2 {
		t.Fatalf("sleep calls = %d, want 2", len(delays))
	}
	if delays[0] != time.Millisecond || delays[1] != 2*time.Millisecond {
		t.Errorf("delays = %v, want [1ms 2ms]", delays)
	}
	if !strings.Contains(rec.Body.String(), "cannot reach authentication service") {
		t.Errorf("body = %q, want auth service error", rec.Body.String())
	}

	// sync.Once caches the failure: a second request must not retry.
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/getChats", nil))
	if got := atomic.LoadInt32(&attempts); got != 3 {
		t.Errorf("attempts after cached failure = %d, want 3", got)
	}
}

func TestWrapKeycloakMalformedResponses(t *testing.T) {
	tests := []struct {
		name string
		body string
	}{
		{name: "invalid json", body: "not json"},
		{name: "missing public key", body: `{}`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(tt.body))
			}))
			defer srv.Close()

			m := newTestMiddleware(srv.URL)
			next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				t.Error("next handler should not be called")
			})
			h := m.Wrap(map[string]bool{}, next)

			req := httptest.NewRequest(http.MethodGet, "/getChats", nil)
			req.Header.Set("Authorization", "Bearer some-token")
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != http.StatusServiceUnavailable {
				t.Fatalf("status = %d, want %d", rec.Code, http.StatusServiceUnavailable)
			}
			if !strings.Contains(rec.Body.String(), "cannot reach authentication service") {
				t.Errorf("body = %q, want auth service error", rec.Body.String())
			}
		})
	}
}

func TestDoFetchPublicKeyNetworkError(t *testing.T) {
	m := NewMiddleware("http://127.0.0.1:0", "x-client")
	m.client = &http.Client{Timeout: 100 * time.Millisecond}
	m.maxRetries = 1
	m.sleepFn = func(time.Duration) {}

	_, err := m.getPublicKey()
	if err == nil {
		t.Fatal("expected error from unreachable keycloak")
	}
	if !strings.Contains(err.Error(), "failed to fetch keycloak public key") {
		t.Errorf("err = %v", err)
	}
}

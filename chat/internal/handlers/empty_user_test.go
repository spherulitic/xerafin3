package handlers

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFetchUserInfoEmptyListMakesNoRequest(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("[]"))
	}))
	defer srv.Close()

	got, err := fetchUserInfo(srv.URL, []string{}, map[string]string{
		"Authorization": "Bearer test-token",
	})
	if err != nil {
		t.Fatalf("fetchUserInfo: %v", err)
	}
	if len(got) != 0 {
		t.Errorf("result = %v, want empty map", got)
	}
	if calls != 0 {
		t.Errorf("login service called %d times, want 0", calls)
	}
}

func TestFetchUserInfoTagsCallerAndPreservesHeaders(t *testing.T) {
	var gotCaller, gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotCaller = r.Header.Get("X-Caller-Service")
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"userid":"u1","name":"Alice","photo":"p.png"}]`))
	}))
	defer srv.Close()

	got, err := fetchUserInfo(srv.URL, []string{"u1"}, map[string]string{
		"Authorization": "Bearer test-token",
	})
	if err != nil {
		t.Fatalf("fetchUserInfo: %v", err)
	}
	if gotCaller != "chat" {
		t.Errorf("X-Caller-Service = %q, want chat", gotCaller)
	}
	if gotAuth != "Bearer test-token" {
		t.Errorf("Authorization = %q, want preserved token", gotAuth)
	}
	if got["u1"] == nil || got["u1"].Name == nil || *got["u1"].Name != "Alice" {
		t.Errorf("result = %+v, want Alice", got)
	}
}

func TestGetChatsInitSkipsUserInfoWhenNoChats(t *testing.T) {
	store := &fakeChatStore{}
	h, _ := setupHandler(t, store, "secret")

	oldReset := resetSpoolFn
	resetSpoolFn = func(string) error { return nil }
	t.Cleanup(func() { resetSpoolFn = oldReset })

	fetchCalls := 0
	withFetcher(t, func(string, []string, map[string]string) (map[string]*UserInfo, error) {
		fetchCalls++
		return map[string]*UserInfo{}, nil
	})

	rec := httptest.NewRecorder()
	h.getChatsInit(rec, chatRequest("/getChatsInit", `{}`, nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	if fetchCalls != 0 {
		t.Errorf("fetchUserInfo called %d times for no chats, want 0", fetchCalls)
	}
}

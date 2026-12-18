package handlers

import (
	"errors"
	"reflect"
	"strings"
	"testing"
)

func strPtr(s string) *string { return &s }

func withFetcher(t *testing.T, fn func(string, []string, map[string]string) (map[string]*UserInfo, error)) {
	t.Helper()
	old := fetchUserInfoFn
	fetchUserInfoFn = fn
	t.Cleanup(func() { fetchUserInfoFn = old })
}

func TestParseSpoolLine(t *testing.T) {
	tests := []struct {
		name      string
		line      string
		userInfo  map[string]*UserInfo
		want      ChatMessage
		wantError bool
	}{
		{
			name: "normal line with name and photo",
			line: "u1,1700000000000,hello world",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: "https://img/alice.png"},
			},
			want: ChatMessage{
				ChatDate: 1700000000000,
				Photo:    strPtr("https://img/alice.png"),
				Name:     strPtr("Alice"),
				ChatText: "hello world",
				ChatUser: "u1",
				Expire:   false,
			},
		},
		{
			name: "commas in message are preserved",
			line: "u1,100,a,b,c",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: nil},
			},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("images/unknown_player.gif"),
				Name:     strPtr("Alice"),
				ChatText: "a,b,c",
				ChatUser: "u1",
			},
		},
		{
			name: "message is trimmed",
			line: "u1,100,  hi there  ",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: "p"},
			},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("p"),
				Name:     strPtr("Alice"),
				ChatText: "hi there",
				ChatUser: "u1",
			},
		},
		{
			name:     "empty message marks expiry",
			line:     "0,200,",
			userInfo: map[string]*UserInfo{},
			want: ChatMessage{
				ChatDate: 200,
				Photo:    strPtr("images/unknown_player.gif"),
				Name:     strPtr("Unknown Player"),
				ChatText: "",
				ChatUser: "0",
				Expire:   true,
			},
		},
		{
			name: "whitespace-only message marks expiry",
			line: "0,200,   ",
			userInfo: map[string]*UserInfo{
				"0": {UserID: "0", Name: strPtr("Bot"), Photo: "bot.png"},
			},
			want: ChatMessage{
				ChatDate: 200,
				Photo:    strPtr("bot.png"),
				Name:     strPtr("Bot"),
				ChatText: "",
				ChatUser: "0",
				Expire:   true,
			},
		},
		{
			name:      "malformed line without commas",
			line:      "garbage",
			userInfo:  map[string]*UserInfo{},
			wantError: true,
		},
		{
			name:      "malformed line with two parts",
			line:      "u1,100",
			userInfo:  map[string]*UserInfo{},
			wantError: true,
		},
		{
			name: "malformed timestamp parses as zero",
			line: "u1,not-a-timestamp,hello",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: "p"},
			},
			want: ChatMessage{
				ChatDate: 0,
				Photo:    strPtr("p"),
				Name:     strPtr("Alice"),
				ChatText: "hello",
				ChatUser: "u1",
			},
		},
		{
			name: "photo as json array",
			line: "u1,100,hello",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: []interface{}{"first.png", "second.png"}},
			},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("first.png"),
				Name:     strPtr("Alice"),
				ChatText: "hello",
				ChatUser: "u1",
			},
		},
		{
			name: "photo as string slice",
			line: "u1,100,hello",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: []string{"slice.png"}},
			},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("slice.png"),
				Name:     strPtr("Alice"),
				ChatText: "hello",
				ChatUser: "u1",
			},
		},
		{
			name: "empty photo array falls back",
			line: "u1,100,hello",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: []interface{}{}},
			},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("images/unknown_player.gif"),
				Name:     strPtr("Alice"),
				ChatText: "hello",
				ChatUser: "u1",
			},
		},
		{
			name: "non-string photo element falls back",
			line: "u1,100,hello",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: []interface{}{123}},
			},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("images/unknown_player.gif"),
				Name:     strPtr("Alice"),
				ChatText: "hello",
				ChatUser: "u1",
			},
		},
		{
			name: "empty photo string falls back",
			line: "u1,100,hello",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: ""},
			},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("images/unknown_player.gif"),
				Name:     strPtr("Alice"),
				ChatText: "hello",
				ChatUser: "u1",
			},
		},
		{
			name: "missing name falls back",
			line: "u1,100,hello",
			userInfo: map[string]*UserInfo{
				"u1": {UserID: "u1", Name: nil, Photo: "p.png"},
			},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("p.png"),
				Name:     strPtr("Unknown Player"),
				ChatText: "hello",
				ChatUser: "u1",
			},
		},
		{
			name:     "unknown user falls back to defaults",
			line:     "ghost,100,hello",
			userInfo: map[string]*UserInfo{},
			want: ChatMessage{
				ChatDate: 100,
				Photo:    strPtr("images/unknown_player.gif"),
				Name:     strPtr("Unknown Player"),
				ChatText: "hello",
				ChatUser: "ghost",
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			withFetcher(t, func(url string, userIDs []string, headers map[string]string) (map[string]*UserInfo, error) {
				return tt.userInfo, nil
			})

			got, err := parseSpoolLine(tt.line, map[string]string{})
			if tt.wantError {
				if err == nil {
					t.Fatalf("expected error, got %+v", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("parseSpoolLine: %v", err)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

func TestParseSpoolLineForwardsRequest(t *testing.T) {
	var gotURL string
	var gotIDs []string
	var gotHeaders map[string]string

	withFetcher(t, func(url string, userIDs []string, headers map[string]string) (map[string]*UserInfo, error) {
		gotURL = url
		gotIDs = userIDs
		gotHeaders = headers
		return map[string]*UserInfo{
			"u1": {UserID: "u1", Name: strPtr("Alice"), Photo: "p"},
		}, nil
	})

	headers := map[string]string{
		"Accept":        "application/json",
		"Authorization": "token",
	}
	_, err := parseSpoolLine("u1,100,hello", headers)
	if err != nil {
		t.Fatalf("parseSpoolLine: %v", err)
	}
	if gotURL != "http://login:5000/getUserNamesAndPhotos" {
		t.Errorf("url = %q", gotURL)
	}
	if !reflect.DeepEqual(gotIDs, []string{"u1"}) {
		t.Errorf("userIDs = %v, want [u1]", gotIDs)
	}
	if !reflect.DeepEqual(gotHeaders, headers) {
		t.Errorf("headers = %v, want %v", gotHeaders, headers)
	}
}

func TestParseSpoolLineFetcherError(t *testing.T) {
	unauthorized := errors.New("unauthorized: token may have expired")
	withFetcher(t, func(string, []string, map[string]string) (map[string]*UserInfo, error) {
		return nil, unauthorized
	})

	_, err := parseSpoolLine("u1,100,hello", map[string]string{})
	if err == nil {
		t.Fatal("expected error")
	}
	if !errors.Is(err, unauthorized) {
		t.Errorf("err = %v, want wrapped %v", err, unauthorized)
	}
	if !strings.Contains(err.Error(), "failed to fetch user info for u1") {
		t.Errorf("err = %v", err)
	}
}

func TestNormalizePhoto(t *testing.T) {
	tests := []struct {
		name  string
		photo interface{}
		want  *string
	}{
		{name: "nil", photo: nil, want: nil},
		{name: "string", photo: "a.png", want: strPtr("a.png")},
		{name: "empty string", photo: "", want: nil},
		{name: "string slice", photo: []string{"b.png"}, want: strPtr("b.png")},
		{name: "empty string slice", photo: []string{}, want: nil},
		{name: "interface slice", photo: []interface{}{"c.png", "d.png"}, want: strPtr("c.png")},
		{name: "empty interface slice", photo: []interface{}{}, want: nil},
		{name: "interface slice with empty first", photo: []interface{}{"", "d.png"}, want: nil},
		{name: "interface slice with non-string first", photo: []interface{}{42}, want: nil},
		{name: "unexpected type", photo: 42, want: nil},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := normalizePhoto(tt.photo)
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("normalizePhoto(%#v) = %v, want %v", tt.photo, ptrValue(got), ptrValue(tt.want))
			}
		})
	}
}

func ptrValue(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}

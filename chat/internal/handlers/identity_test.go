package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/xerafin/chat/internal/auth"
	"github.com/xerafin/chat/internal/db"
)

type fakeChatStore struct {
	inserted    []db.Chat
	insertErr   error
	deletedRows []db.Chat
	deleteErr   error
	deleteCalls []deleteCall
}

type deleteCall struct {
	milestoneType string
	milestoneOf   string
}

func (f *fakeChatStore) GetChatsAfter(int64) ([]db.Chat, error) {
	return nil, nil
}

func (f *fakeChatStore) InsertChat(c db.Chat) error {
	f.inserted = append(f.inserted, c)
	return f.insertErr
}

func (f *fakeChatStore) GetAndDeleteMilestoneChats(milestoneType, milestoneOf string) ([]db.Chat, error) {
	f.deleteCalls = append(f.deleteCalls, deleteCall{milestoneType: milestoneType, milestoneOf: milestoneOf})
	return f.deletedRows, f.deleteErr
}

type appendRecorder struct {
	users []string
	lines []string
	calls int
}

const fixedNowMs = int64(1700000000123)

func setupHandler(t *testing.T, store *fakeChatStore, token string) (*Handler, *appendRecorder) {
	t.Helper()
	rec := &appendRecorder{}

	oldNow := nowFn
	oldFetch := fetchLoggedInUsersFn
	oldAppend := appendToUsersFn
	nowFn = func() time.Time { return time.UnixMilli(fixedNowMs) }
	fetchLoggedInUsersFn = func(string, map[string]string) ([]string, error) {
		return []string{"viewer-1", "viewer-2"}, nil
	}
	appendToUsersFn = func(userIDs []string, lines []string) error {
		rec.calls++
		rec.users = append([]string(nil), userIDs...)
		rec.lines = append([]string(nil), lines...)
		return nil
	}
	t.Cleanup(func() {
		nowFn = oldNow
		fetchLoggedInUsersFn = oldFetch
		appendToUsersFn = oldAppend
	})

	return &Handler{db: store, internalToken: token}, rec
}

func chatRequest(path, body string, headers map[string]string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	ctx := context.WithValue(req.Context(), auth.ContextKeyUUID, "user-1")
	ctx = context.WithValue(ctx, auth.ContextKeyHeaders, map[string]string{
		"Accept":        "application/json",
		"Authorization": "Bearer test-token",
	})
	req = req.WithContext(ctx)
	req.Header.Set("User-Agent", "test-agent")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	return req
}

func responseJSON(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("response is not JSON: %v (%s)", err, rec.Body.String())
	}
	return out
}

func TestSubmitChatUsesJWTActorAndServerTime(t *testing.T) {
	store := &fakeChatStore{}
	h, appended := setupHandler(t, store, "secret")

	rec := httptest.NewRecorder()
	h.submitChat(rec, chatRequest("/submitChat", `{"chatText":"hello world"}`, nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	if len(store.inserted) != 1 {
		t.Fatalf("inserted = %d, want 1", len(store.inserted))
	}
	chat := store.inserted[0]
	if chat.UserID != "user-1" {
		t.Errorf("UserID = %q, want user-1", chat.UserID)
	}
	if chat.TimeStamp != fixedNowMs {
		t.Errorf("TimeStamp = %d, want %d", chat.TimeStamp, fixedNowMs)
	}
	if chat.Message != "hello world" {
		t.Errorf("Message = %q", chat.Message)
	}
	if chat.MilestoneType.Valid || chat.MilestoneOf.Valid {
		t.Errorf("milestones should be NULL: %+v", chat)
	}

	wantLine := "user-1,1700000000123,hello world"
	if appended.calls != 1 || len(appended.lines) != 1 || appended.lines[0] != wantLine {
		t.Errorf("appended lines = %v, want [%q]", appended.lines, wantLine)
	}
	if len(appended.users) != 2 || appended.users[0] != "viewer-1" {
		t.Errorf("appended users = %v", appended.users)
	}
	body := responseJSON(t, rec)
	if body["status"] != "success" {
		t.Errorf("status body = %v", body["status"])
	}
	msgs, ok := body["msg"].([]any)
	if !ok || len(msgs) != 1 || msgs[0] != wantLine {
		t.Errorf("msg = %#v, want [%q]", body["msg"], wantLine)
	}
}

func TestSubmitChatRejectsReservedFields(t *testing.T) {
	tests := []struct {
		name  string
		body  string
		field string
	}{
		{name: "userid", body: `{"chatText":"hi","userid":"victim"}`, field: "userid"},
		{name: "empty userid", body: `{"chatText":"hi","userid":""}`, field: "userid"},
		{name: "null userid", body: `{"chatText":"hi","userid":null}`, field: "userid"},
		{name: "chatTime", body: `{"chatText":"hi","chatTime":123}`, field: "chatTime"},
		{name: "null chatTime", body: `{"chatText":"hi","chatTime":null}`, field: "chatTime"},
		{name: "milestoneType", body: `{"chatText":"hi","milestoneType":"user questions"}`, field: "milestoneType"},
		{name: "milestoneOf", body: `{"chatText":"hi","milestoneOf":"victim"}`, field: "milestoneOf"},
		{name: "expire true", body: `{"chatText":"hi","expire":true}`, field: "expire"},
		{name: "expire false", body: `{"chatText":"hi","expire":false}`, field: "expire"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &fakeChatStore{}
			h, appended := setupHandler(t, store, "secret")
			rec := httptest.NewRecorder()
			h.submitChat(rec, chatRequest("/submitChat", tt.body, nil))

			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
			}
			body := responseJSON(t, rec)
			want := "reserved field not allowed: " + tt.field
			if body["error"] != want {
				t.Errorf("error = %q, want %q", body["error"], want)
			}
			if len(store.inserted) != 0 || appended.calls != 0 {
				t.Errorf("rejected request inserted %d rows and appended %d times", len(store.inserted), appended.calls)
			}
		})
	}
}

func TestSubmitChatValidation(t *testing.T) {
	tests := []struct {
		name      string
		body      string
		wantError string
	}{
		{name: "invalid JSON", body: `not json`, wantError: "invalid JSON"},
		{name: "non-string chatText", body: `{"chatText":123}`, wantError: "invalid chatText"},
		{name: "markup", body: `{"chatText":"<script>alert(1)</script>"}`, wantError: "chat message may not contain HTML"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &fakeChatStore{}
			h, _ := setupHandler(t, store, "secret")
			rec := httptest.NewRecorder()
			h.submitChat(rec, chatRequest("/submitChat", tt.body, nil))
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
			}
			if got := responseJSON(t, rec)["error"]; got != tt.wantError {
				t.Errorf("error = %q, want %q", got, tt.wantError)
			}
			if len(store.inserted) != 0 {
				t.Errorf("validation failure inserted %d rows", len(store.inserted))
			}
		})
	}
}

func TestSubmitSystemChatAccounts(t *testing.T) {
	tests := []struct {
		account string
		userID  string
	}{
		{account: "xerafin", userID: "0"},
		{account: "sloth", userID: "1"},
		{account: "invaders", userID: "2"},
		{account: "alphashark", userID: "3"},
	}
	for _, tt := range tests {
		t.Run(tt.account, func(t *testing.T) {
			store := &fakeChatStore{}
			h, appended := setupHandler(t, store, "secret")
			body := `{"account":"` + tt.account + `","chatText":"hello from system"}`
			rec := httptest.NewRecorder()
			h.submitSystemChat(rec, chatRequest("/submitSystemChat", body, map[string]string{
				"X-Internal-Token": "secret",
			}))

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
			}
			if len(store.inserted) != 1 {
				t.Fatalf("inserted = %d, want 1", len(store.inserted))
			}
			chat := store.inserted[0]
			if chat.UserID != tt.userID {
				t.Errorf("UserID = %q, want %q", chat.UserID, tt.userID)
			}
			if chat.TimeStamp != fixedNowMs {
				t.Errorf("TimeStamp = %d, want %d", chat.TimeStamp, fixedNowMs)
			}
			if chat.Message != "hello from system" {
				t.Errorf("Message = %q", chat.Message)
			}
			wantLine := tt.userID + ",1700000000123,hello from system"
			if len(appended.lines) != 1 || appended.lines[0] != wantLine {
				t.Errorf("appended lines = %v, want [%q]", appended.lines, wantLine)
			}
		})
	}
}

func TestSubmitSystemChatToken(t *testing.T) {
	tests := []struct {
		name          string
		configured    string
		header        string
		wantStatus    int
		wantError     string
		wantInsertion int
	}{
		{name: "missing header", configured: "secret", header: "", wantStatus: http.StatusUnauthorized, wantError: "unauthorized"},
		{name: "wrong header", configured: "secret", header: "wrong", wantStatus: http.StatusUnauthorized, wantError: "unauthorized"},
		{name: "not configured", configured: "", header: "secret", wantStatus: http.StatusServiceUnavailable, wantError: "system chat not configured"},
		{name: "correct", configured: "secret", header: "secret", wantStatus: http.StatusOK, wantInsertion: 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &fakeChatStore{}
			h, _ := setupHandler(t, store, tt.configured)
			headers := map[string]string{}
			if tt.header != "" {
				headers["X-Internal-Token"] = tt.header
			}
			body := `{"account":"xerafin","chatText":"hi"}`
			rec := httptest.NewRecorder()
			h.submitSystemChat(rec, chatRequest("/submitSystemChat", body, headers))

			if rec.Code != tt.wantStatus {
				t.Fatalf("status = %d, want %d (%s)", rec.Code, tt.wantStatus, rec.Body.String())
			}
			if tt.wantError != "" {
				if got := responseJSON(t, rec)["error"]; got != tt.wantError {
					t.Errorf("error = %q, want %q", got, tt.wantError)
				}
			}
			if len(store.inserted) != tt.wantInsertion {
				t.Errorf("inserted = %d, want %d", len(store.inserted), tt.wantInsertion)
			}
		})
	}
}

func TestSubmitSystemChatValidation(t *testing.T) {
	tests := []struct {
		name      string
		body      string
		wantError string
	}{
		{name: "unknown account", body: `{"account":"quiz","chatText":"hi"}`, wantError: "unknown account"},
		{name: "missing account", body: `{"chatText":"hi"}`, wantError: "unknown account"},
		{name: "unknown field", body: `{"account":"xerafin","chatText":"hi","userid":"victim"}`, wantError: "invalid JSON"},
		{name: "markup", body: `{"account":"xerafin","chatText":"<b>hi</b>"}`, wantError: "chat message may not contain HTML"},
		{name: "expire without milestone", body: `{"account":"xerafin","chatText":"hi","expire":true}`, wantError: "expire requires milestone"},
		{name: "milestone missing of", body: `{"account":"xerafin","chatText":"hi","milestone":{"type":"t"}}`, wantError: "milestone requires type and of"},
		{name: "milestone empty type", body: `{"account":"xerafin","chatText":"hi","milestone":{"type":"","of":"u"}}`, wantError: "milestone requires type and of"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store := &fakeChatStore{}
			h, appended := setupHandler(t, store, "secret")
			rec := httptest.NewRecorder()
			h.submitSystemChat(rec, chatRequest("/submitSystemChat", tt.body, map[string]string{
				"X-Internal-Token": "secret",
			}))
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
			}
			if got := responseJSON(t, rec)["error"]; got != tt.wantError {
				t.Errorf("error = %q, want %q", got, tt.wantError)
			}
			if len(store.inserted) != 0 || len(store.deleteCalls) != 0 || appended.calls != 0 {
				t.Errorf("invalid request had side effects: insert=%d delete=%d append=%d",
					len(store.inserted), len(store.deleteCalls), appended.calls)
			}
		})
	}
}

func TestSubmitSystemChatMilestoneExpire(t *testing.T) {
	store := &fakeChatStore{
		deletedRows: []db.Chat{{TimeStamp: 111}, {TimeStamp: 222}},
	}
	h, appended := setupHandler(t, store, "secret")
	body := `{"account":"xerafin","chatText":"Milestone msg",` +
		`"milestone":{"type":"user questions","of":"target-user"},"expire":true}`
	rec := httptest.NewRecorder()
	h.submitSystemChat(rec, chatRequest("/submitSystemChat", body, map[string]string{
		"X-Internal-Token": "secret",
	}))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	if len(store.deleteCalls) != 1 {
		t.Fatalf("deleteCalls = %d, want 1", len(store.deleteCalls))
	}
	if store.deleteCalls[0].milestoneType != "user questions" || store.deleteCalls[0].milestoneOf != "target-user" {
		t.Errorf("delete args = %+v", store.deleteCalls[0])
	}
	if len(store.inserted) != 1 {
		t.Fatalf("inserted = %d, want 1", len(store.inserted))
	}
	chat := store.inserted[0]
	if !chat.MilestoneType.Valid || chat.MilestoneType.String != "user questions" {
		t.Errorf("MilestoneType = %+v", chat.MilestoneType)
	}
	if !chat.MilestoneOf.Valid || chat.MilestoneOf.String != "target-user" {
		t.Errorf("MilestoneOf = %+v", chat.MilestoneOf)
	}
	wantLines := []string{
		"0,111,",
		"0,222,",
		"0,1700000000123,Milestone msg",
	}
	if len(appended.lines) != len(wantLines) {
		t.Fatalf("appended lines = %v, want %v", appended.lines, wantLines)
	}
	for i := range wantLines {
		if appended.lines[i] != wantLines[i] {
			t.Errorf("appended line %d = %q, want %q", i, appended.lines[i], wantLines[i])
		}
	}
}

func TestSubmitSystemChatMilestoneWithoutExpire(t *testing.T) {
	store := &fakeChatStore{}
	h, _ := setupHandler(t, store, "secret")
	body := `{"account":"xerafin","chatText":"Milestone msg",` +
		`"milestone":{"type":"user questions","of":"target-user"}}`
	rec := httptest.NewRecorder()
	h.submitSystemChat(rec, chatRequest("/submitSystemChat", body, map[string]string{
		"X-Internal-Token": "secret",
	}))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	if len(store.deleteCalls) != 0 {
		t.Errorf("deleteCalls = %d, want 0", len(store.deleteCalls))
	}
	if len(store.inserted) != 1 || !store.inserted[0].MilestoneOf.Valid {
		t.Errorf("inserted = %+v", store.inserted)
	}
}

func TestSubmitChatRejectsTooLongMessage(t *testing.T) {
	store := &fakeChatStore{}
	h, appended := setupHandler(t, store, "secret")
	body := `{"chatText":"` + strings.Repeat("a", 1001) + `"}`
	rec := httptest.NewRecorder()
	h.submitChat(rec, chatRequest("/submitChat", body, nil))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
	}
	if got := responseJSON(t, rec)["error"]; got != "chat message exceeds 1000 characters" {
		t.Errorf("error = %q", got)
	}
	if len(store.inserted) != 0 || appended.calls != 0 {
		t.Errorf("rejected message had side effects: insert=%d append=%d",
			len(store.inserted), appended.calls)
	}
}

func TestSubmitSystemChatRejectsTooLongMessage(t *testing.T) {
	store := &fakeChatStore{}
	h, appended := setupHandler(t, store, "secret")
	body := `{"account":"xerafin","chatText":"` + strings.Repeat("😀", 1001) + `"}`
	rec := httptest.NewRecorder()
	h.submitSystemChat(rec, chatRequest("/submitSystemChat", body, map[string]string{
		"X-Internal-Token": "secret",
	}))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
	}
	if got := responseJSON(t, rec)["error"]; got != "chat message exceeds 1000 characters" {
		t.Errorf("error = %q", got)
	}
	if len(store.inserted) != 0 || appended.calls != 0 {
		t.Errorf("rejected system message had side effects: insert=%d append=%d",
			len(store.inserted), appended.calls)
	}
}

func TestSubmitChatUnstorableTextReturns400(t *testing.T) {
	store := &fakeChatStore{
		insertErr: fmt.Errorf("InsertChat: %w: mysql 3988", db.ErrUnstorableText),
	}
	h, appended := setupHandler(t, store, "secret")
	rec := httptest.NewRecorder()
	h.submitChat(rec, chatRequest("/submitChat", `{"chatText":"hello"}`, nil))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
	}
	if got := responseJSON(t, rec)["error"]; got != "chat message could not be stored" {
		t.Errorf("error = %q", got)
	}
	if appended.calls != 0 {
		t.Errorf("appended %d times after rejected insert", appended.calls)
	}
}

func TestSubmitSystemChatUnstorableTextReturns400(t *testing.T) {
	store := &fakeChatStore{
		insertErr: fmt.Errorf("InsertChat: %w: mysql 1406", db.ErrUnstorableText),
	}
	h, _ := setupHandler(t, store, "secret")
	body := `{"account":"xerafin","chatText":"hello"}`
	rec := httptest.NewRecorder()
	h.submitSystemChat(rec, chatRequest("/submitSystemChat", body, map[string]string{
		"X-Internal-Token": "secret",
	}))

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
	}
	if got := responseJSON(t, rec)["error"]; got != "chat message could not be stored" {
		t.Errorf("error = %q", got)
	}
}

func TestSubmitChatDatabaseFailure(t *testing.T) {
	store := &fakeChatStore{insertErr: errors.New("boom")}
	h, appended := setupHandler(t, store, "secret")
	rec := httptest.NewRecorder()
	h.submitChat(rec, chatRequest("/submitChat", `{"chatText":"hi"}`, nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if got := responseJSON(t, rec)["error"]; got != "database error" {
		t.Errorf("error = %q, want database error", got)
	}
	if appended.calls != 0 {
		t.Errorf("appended %d times after insert failure", appended.calls)
	}
}

func TestSubmitSystemChatDeleteFailure(t *testing.T) {
	store := &fakeChatStore{deleteErr: errors.New("boom")}
	h, _ := setupHandler(t, store, "secret")
	body := `{"account":"xerafin","chatText":"Milestone msg",` +
		`"milestone":{"type":"user questions","of":"target-user"},"expire":true}`
	rec := httptest.NewRecorder()
	h.submitSystemChat(rec, chatRequest("/submitSystemChat", body, map[string]string{
		"X-Internal-Token": "secret",
	}))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if got := responseJSON(t, rec)["error"]; got != "database error" {
		t.Errorf("error = %q, want database error", got)
	}
	if len(store.inserted) != 0 {
		t.Errorf("inserted %d rows after delete failure", len(store.inserted))
	}
}

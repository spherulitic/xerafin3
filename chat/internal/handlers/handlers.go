// Package handlers wires up the HTTP routes and implements the handler logic
// for the Xerafin Chat Service.
package handlers

import (
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/xerafin/chat/internal/auth"
	"github.com/xerafin/chat/internal/db"
	"github.com/xerafin/chat/internal/spool"
)

// ChatStore is the subset of the chat database used by the handlers.
type ChatStore interface {
	GetChatsAfter(sinceMs int64) ([]db.Chat, error)
	InsertChat(c db.Chat) error
	GetAndDeleteMilestoneChats(milestoneType, milestoneOf string) ([]db.Chat, error)
}

// Handler holds injected dependencies for all route handlers
type Handler struct {
	db            ChatStore
	internalToken string
}

// Login-service calls are package-level hooks so tests can inject fakes.
// Production code uses the real implementations below.
var (
	fetchUserInfoFn      = fetchUserInfo
	fetchLoggedInUsersFn = fetchLoggedInUsers
	resetSpoolFn         = spool.Reset
	appendToUsersFn      = spool.AppendToUsers
	nowFn                = time.Now
)

// systemAccounts maps the internal account enum to its fixed chat user id.
var systemAccounts = map[string]string{
	"xerafin":    "0",
	"sloth":      "1",
	"invaders":   "2",
	"alphashark": "3",
}

// reservedChatFields are body fields that only the user identity contract may
// supply. They are rejected on /submitChat when present at all.
var reservedChatFields = []string{
	"userid",
	"chatTime",
	"milestoneType",
	"milestoneOf",
	"expire",
}

// ChatMessage is the outbound representation of a chat row
type ChatMessage struct {
	ChatDate int64   `json:"chatDate"`
	Photo    *string `json:"photo"`
	Name     *string `json:"name"`
	ChatText string  `json:"chatText"`
	ChatUser string  `json:"chatUser"`
	Expire   bool    `json:"expire"`
}

// UserInfo is the response shape from the login service
type UserInfo struct {
	UserID string      `json:"userid"`
	Photo  interface{} `json:"photo"` // Can be string or []string (array from Keycloak)
	Name   *string     `json:"name"`
}

// NewMux constructs the HTTP mux with all routes registered
func NewMux(database ChatStore, authMiddleware *auth.Middleware, internalToken string) http.Handler {
	h := &Handler{db: database, internalToken: internalToken}

	mux := http.NewServeMux()

	// Register routes
	mux.HandleFunc("/health", h.health)
	mux.HandleFunc("/getChatsInit", h.getChatsInit)
	mux.HandleFunc("/getChats", h.getChats)
	mux.HandleFunc("/submitChat", h.submitChat)
	mux.HandleFunc("/submitSystemChat", h.submitSystemChat)

	// Wrap the entire mux with auth middleware
	// /health is declared as a public route — no token required
	return authMiddleware.Wrap(map[string]bool{
		"/health": true,
	}, mux)
}

// health is a public liveness probe endpoint
func (h *Handler) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// getChatsInit resets the user's spool file and returns recent chat history
func (h *Handler) getChatsInit(w http.ResponseWriter, r *http.Request) {
	// Extract verified identity from context (set by auth middleware)
	uuid := r.Context().Value(auth.ContextKeyUUID).(string)
	headers := r.Context().Value(auth.ContextKeyHeaders).(map[string]string)

	// Parse request body
	var params struct {
		MostRecent *int64 `json:"mostRecent"`
	}
	if err := json.NewDecoder(r.Body).Decode(&params); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON"})
		return
	}

	// Default mostRecent to now if not provided
	now := time.Now().UnixMilli()
	if params.MostRecent != nil {
		now = *params.MostRecent
	}

	// Reset the user's spool file for this session
	if err := resetSpoolFn(uuid); err != nil {
		slog.Error("failed to reset spool file", "uuid", uuid, "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "spool error"})
		return
	}

	// Fetch chats from the database newer than the requested timestamp
	chats, err := h.db.GetChatsAfter(now)
	if err != nil {
		slog.Error("GetChatsAfter failed", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "database error"})
		return
	}

	// Collect unique user IDs to batch-fetch names and photos
	userIDs := make([]string, 0, len(chats))
	for _, c := range chats {
		userIDs = append(userIDs, c.UserID)
	}

	var userInfoMap map[string]*UserInfo
	if len(userIDs) > 0 {
		userInfoMap, err = fetchUserInfoFn("http://login:5000/getUserNamesAndPhotos", userIDs, headers)
		if err != nil {
			slog.Info("failed to fetch user info", "err", err)
			// Non-fatal — we continue with nil photo/name
		}
	}

	// Build the response messages
	result := make([]ChatMessage, 0, len(chats))
	for _, c := range chats {
		info := userInfoMap[c.UserID]
		msg := ChatMessage{
			ChatDate: c.TimeStamp,
			ChatText: c.Message,
			ChatUser: c.UserID,
			Expire:   false,
		}
		if info != nil {
			msg.Photo = normalizePhoto(info.Photo)
			msg.Name = info.Name
		}
		result = append(result, msg)
	}

	// TODO: When issue #417 is implemented, login service will return map[userid]{name,photo}
	// instead of array[{userid,name,photo}]. Update fetchUserInfo to handle new format.
	// Current format requires O(n) lookup; new format will be O(1) direct access.

	// Response envelope matches the original Python format:
	// [messages, rownum, serverTimestampMs, statusObject]
	writeJSON(w, http.StatusOK, []any{
		result,
		0,
		time.Now().UnixMilli(),
		map[string]string{"status": "success"},
	})
}

// getChats is the long-poll endpoint. It blocks up to 45 seconds waiting
// for new lines in the user's spool file.
func (h *Handler) getChats(w http.ResponseWriter, r *http.Request) {
	uuid := r.Context().Value(auth.ContextKeyUUID).(string)
	headers := r.Context().Value(auth.ContextKeyHeaders).(map[string]string)

	var params struct {
		RowNum int `json:"rownum"`
	}
	if err := json.NewDecoder(r.Body).Decode(&params); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON"})
		return
	}

	// Preserve the original 4-second initial delay before polling begins
	time.Sleep(4 * time.Second)

	// Ensure the spool file exists before we try to read it
	if err := spool.EnsureExists(uuid); err != nil {
		slog.Error("failed to ensure spool exists", "uuid", uuid, "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "spool error"})
		return
	}

	// Block up to 45 seconds for new chat lines
	lines, lastRow, err := spool.LongPoll(uuid, params.RowNum, 45*time.Second)
	if err != nil {
		slog.Error("long poll error", "uuid", uuid, "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "spool read error"})
		return
	}

	// Enrich each spool line with user info from the login service
	result := make([]ChatMessage, 0, len(lines))
	for _, line := range lines {
		msg, err := parseSpoolLine(line, headers)
		if err != nil {
			slog.Error("failed to parse spool line", "line", line, "err", err)
			// Check if error is due to token expiration
			if strings.Contains(err.Error(), "unauthorized") || strings.Contains(err.Error(), "401") {
				writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "token may have expired"})
			} else {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			}
			return
		}
		result = append(result, msg)
	}

	writeJSON(w, http.StatusOK, []any{
		result,
		lastRow,
		time.Now().UnixMilli(),
		map[string]string{"status": "success"},
	})
}

// tagLikeChatText matches an HTML/XML tag opener: '<' followed by a letter,
// '/', '!' or '?'. It deliberately allows '<3' and 'a < b'.
var tagLikeChatText = regexp.MustCompile(`<(?:[A-Za-z/!?])`)

// maxChatRunes matches the varchar(1000) character limit on chat.message.
const maxChatRunes = 1000

// validateChatText rejects tag-like markup and text that would not fit the
// chat.message column. Rendering never interprets HTML (the client treats chat
// text as text), so the markup check is defence in depth that keeps new rows
// clean. Count runes, not bytes, because MySQL counts characters.
func validateChatText(text string) error {
	if tagLikeChatText.MatchString(text) {
		return errors.New("chat message may not contain HTML")
	}
	if utf8.RuneCountInString(text) > maxChatRunes {
		return errors.New("chat message exceeds 1000 characters")
	}
	return nil
}

// submitChat writes a new user chat row. The author is the JWT subject and the
// timestamp is server time; client-supplied identity, timestamp, and milestone
// fields are rejected.
func (h *Handler) submitChat(w http.ResponseWriter, r *http.Request) {
	uuid := r.Context().Value(auth.ContextKeyUUID).(string)
	headers := r.Context().Value(auth.ContextKeyHeaders).(map[string]string)

	var raw map[string]json.RawMessage
	if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON"})
		return
	}

	for _, field := range reservedChatFields {
		if _, present := raw[field]; present {
			slog.Warn("submitChat rejected reserved field",
				"userid", uuid, "user_agent", r.UserAgent(), "field", field)
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "reserved field not allowed: " + field,
			})
			return
		}
	}

	var chatText string
	if rawText, ok := raw["chatText"]; ok {
		if err := json.Unmarshal(rawText, &chatText); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid chatText"})
			return
		}
	}

	if err := validateChatText(chatText); err != nil {
		slog.Warn("submitChat rejected text", "userid", uuid, "reason", err.Error())
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	chat := db.Chat{
		UserID:    uuid,
		TimeStamp: nowFn().UnixMilli(),
		Message:   chatText,
	}
	spoolLines, status, errMsg := h.publishChat(chat, false, headers)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": errMsg})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status": "success",
		"msg":    spoolLines,
	})
}

// systemMilestone identifies the milestone rows a system chat revises.
type systemMilestone struct {
	Type string `json:"type"`
	Of   string `json:"of"`
}

// systemChatRequest is the internal /submitSystemChat contract.
type systemChatRequest struct {
	Account   string           `json:"account"`
	ChatText  string           `json:"chatText"`
	Milestone *systemMilestone `json:"milestone"`
	Expire    bool             `json:"expire"`
}

// tokensEqual compares two tokens in constant time even when their lengths
// differ, by hashing both to a fixed-size digest first.
func tokensEqual(want, got string) bool {
	wantHash := sha256.Sum256([]byte(want))
	gotHash := sha256.Sum256([]byte(got))
	return subtle.ConstantTimeCompare(wantHash[:], gotHash[:]) == 1
}

// submitSystemChat lets internal services post as a fixed system account.
// It is not exposed through nginx and requires X-Internal-Token.
func (h *Handler) submitSystemChat(w http.ResponseWriter, r *http.Request) {
	uuid := r.Context().Value(auth.ContextKeyUUID).(string)
	headers := r.Context().Value(auth.ContextKeyHeaders).(map[string]string)

	if h.internalToken == "" {
		slog.Error("submitSystemChat rejected: CHAT_INTERNAL_TOKEN not configured")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "system chat not configured"})
		return
	}
	if !tokensEqual(h.internalToken, r.Header.Get("X-Internal-Token")) {
		slog.Warn("submitSystemChat rejected internal token",
			"userid", uuid, "user_agent", r.UserAgent())
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	var params systemChatRequest
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&params); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON"})
		return
	}

	userID, ok := systemAccounts[params.Account]
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown account"})
		return
	}

	if err := validateChatText(params.ChatText); err != nil {
		slog.Warn("submitSystemChat rejected text",
			"userid", uuid, "account", params.Account, "reason", err.Error())
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	if params.Milestone != nil &&
		(params.Milestone.Type == "" || params.Milestone.Of == "") {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "milestone requires type and of",
		})
		return
	}
	if params.Expire && params.Milestone == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{
			"error": "expire requires milestone",
		})
		return
	}

	chat := db.Chat{
		UserID:    userID,
		TimeStamp: nowFn().UnixMilli(),
		Message:   params.ChatText,
	}
	if params.Milestone != nil {
		chat.MilestoneType = sql.NullString{String: params.Milestone.Type, Valid: true}
		chat.MilestoneOf = sql.NullString{String: params.Milestone.Of, Valid: true}
	}

	spoolLines, status, errMsg := h.publishChat(chat, params.Expire, headers)
	if status != http.StatusOK {
		writeJSON(w, status, map[string]string{"error": errMsg})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status": "success",
		"msg":    spoolLines,
	})
}

// publishChat deletes expired milestone rows when requested, inserts the new
// row, and broadcasts the resulting spool lines to logged-in users.
func (h *Handler) publishChat(chat db.Chat, expire bool, headers map[string]string) ([]string, int, string) {
	var spoolLines []string

	if expire && chat.MilestoneType.Valid && chat.MilestoneOf.Valid {
		deleted, err := h.db.GetAndDeleteMilestoneChats(chat.MilestoneType.String, chat.MilestoneOf.String)
		if err != nil {
			slog.Error("GetAndDeleteMilestoneChats failed", "err", err)
			return nil, http.StatusInternalServerError, "database error"
		}
		// Expiry signal format: "0,<timestamp>," — empty message signals deletion
		for _, row := range deleted {
			spoolLines = append(spoolLines, fmt.Sprintf("0,%d,", row.TimeStamp))
		}
	}

	if err := h.db.InsertChat(chat); err != nil {
		slog.Error("InsertChat failed", "err", err)
		if errors.Is(err, db.ErrUnstorableText) {
			return nil, http.StatusBadRequest, "chat message could not be stored"
		}
		return nil, http.StatusInternalServerError, "database error"
	}

	spoolLines = append(spoolLines, fmt.Sprintf("%s,%d,%s", chat.UserID, chat.TimeStamp, chat.Message))

	loggedInUsers, err := fetchLoggedInUsersFn("http://login:5000/getLoggedInUsers", headers)
	if err != nil {
		slog.Warn("failed to fetch logged in users", "err", err)
		// Non-fatal — we still return success
	} else {
		if err := appendToUsersFn(loggedInUsers, spoolLines); err != nil {
			slog.Error("AppendToUsers failed", "err", err)
		}
	}

	return spoolLines, http.StatusOK, ""
}

// ── Internal helpers ──────────────────────────────────────────────────────────

// parseSpoolLine parses a CSV spool line and enriches it with user info
// Spool line format: "userid,timestampMs,message text"
func parseSpoolLine(line string, headers map[string]string) (ChatMessage, error) {
	parts := strings.SplitN(line, ",", 3)
	if len(parts) < 3 {
		return ChatMessage{}, fmt.Errorf("malformed spool line: %q", line)
	}

	userID := parts[0]
	message := strings.TrimSpace(parts[2])
	expire := message == ""

	var ts int64
	fmt.Sscanf(parts[1], "%d", &ts)

	// Fetch user info for this single user
	infoMap, err := fetchUserInfoFn("http://login:5000/getUserNamesAndPhotos", []string{userID}, headers)
	if err != nil {
		slog.Info("parseSpoolLine: failed to fetch user info (token may be expired)", "userID", userID, "err", err)
		// Return the error so getChats knows something went wrong
		return ChatMessage{}, fmt.Errorf("failed to fetch user info for %s: %w", userID, err)
	}

	msg := ChatMessage{
		ChatDate: ts,
		ChatText: message,
		ChatUser: userID,
		Expire:   expire,
	}

	if info, ok := infoMap[userID]; ok {
		msg.Photo = normalizePhoto(info.Photo)
		msg.Name = info.Name
	}

	// Fallback values match the original Python defaults
	if msg.Photo == nil {
		fallback := "images/unknown_player.gif"
		msg.Photo = &fallback
	}
	if msg.Name == nil {
		fallback := "Unknown Player"
		msg.Name = &fallback
	}

	return msg, nil
}

// normalizePhoto extracts the first photo string from the forms the login
// service can return (string, []string, or []interface{} from JSON arrays).
// Returns nil when no usable photo string is present.
func normalizePhoto(photo interface{}) *string {
	if photo == nil {
		return nil
	}
	var photoStr string
	switch v := photo.(type) {
	case string:
		photoStr = v
	case []interface{}:
		if len(v) > 0 {
			if s, ok := v[0].(string); ok {
				photoStr = s
			}
		}
	case []string:
		if len(v) > 0 {
			photoStr = v[0]
		}
	}
	if photoStr == "" {
		return nil
	}
	return &photoStr
}

// fetchUserInfo calls the login service to get names and photos for a list of userIDs.
// Returns a map keyed by userid for O(1) lookup.
func fetchUserInfo(url string, userIDs []string, headers map[string]string) (map[string]*UserInfo, error) {
	if len(userIDs) == 0 {
		return map[string]*UserInfo{}, nil
	}

	body, _ := json.Marshal(map[string]any{"userList": userIDs})
	req, err := http.NewRequest(http.MethodPost, url, strings.NewReader(string(body)))
	if err != nil {
		slog.Error("fetchUserInfo: failed to create request", "url", url, "err", err)
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("X-Caller-Service", "chat")
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		slog.Error("fetchUserInfo: HTTP request failed", "url", url, "err", err)
		return nil, err
	}
	defer resp.Body.Close()

	// Log the status code
	slog.Debug("fetchUserInfo response", "status", resp.StatusCode, "url", url)

	if resp.StatusCode != http.StatusOK {
		if resp.StatusCode == http.StatusUnauthorized {
			slog.Info("fetchUserInfo: login service returned 401 (token likely expired)", "url", url)
			return nil, fmt.Errorf("unauthorized: token may have expired")
		}
		slog.Error("fetchUserInfo: non-200 response", "status", resp.StatusCode, "url", url)
		return nil, fmt.Errorf("login service returned %d", resp.StatusCode)
	}

	var users []UserInfo
	if err := json.NewDecoder(resp.Body).Decode(&users); err != nil {
		slog.Error("fetchUserInfo: failed to decode response", "err", err)
		return nil, err
	}

	result := make(map[string]*UserInfo, len(users))
	for i := range users {
		result[users[i].UserID] = &users[i]
	}
	return result, nil
}

// fetchLoggedInUsers calls the login service and returns a slice of active userIDs
func fetchLoggedInUsers(url string, headers map[string]string) ([]string, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("X-Caller-Service", "chat")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var users []struct {
		UserID string `json:"userId"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&users); err != nil {
		return nil, err
	}

	ids := make([]string, 0, len(users))
	for _, u := range users {
		ids = append(ids, u.UserID)
	}
	return ids, nil
}

// writeJSON writes a JSON-encoded response with the given status code
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

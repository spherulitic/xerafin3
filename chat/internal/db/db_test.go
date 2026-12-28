package db

import (
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	mysql "github.com/go-sql-driver/mysql"
)

const (
	selectChatsQuery = `SELECT userid, timeStamp, message, milestoneType, milestoneOf FROM chat WHERE timeStamp > ? ORDER BY timeStamp ASC`
	insertChatQuery  = `INSERT INTO chat (userid, timeStamp, message, milestoneType, milestoneOf) VALUES (?, ?, ?, ?, ?)`
	selectMileQuery  = `SELECT userid, timeStamp, message, milestoneType, milestoneOf FROM chat WHERE milestoneType = ? AND milestoneOf = ?`
	deleteMileQuery  = `DELETE FROM chat WHERE milestoneType = ? AND milestoneOf = ?`
)

func newMockDB(t *testing.T) (*DB, sqlmock.Sqlmock) {
	t.Helper()
	sqlDB, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock.New: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unmet sqlmock expectations: %v", err)
		}
		_ = sqlDB.Close()
	})
	return &DB{conn: sqlDB}, mock
}

func chatRows() *sqlmock.Rows {
	return sqlmock.NewRows([]string{"userid", "timeStamp", "message", "milestoneType", "milestoneOf"})
}

func TestGetChatsAfterSuccess(t *testing.T) {
	database, mock := newMockDB(t)

	rows := chatRows().
		AddRow("u1", int64(1000), "hello", nil, nil).
		AddRow("u2", int64(2000), "hi", "quiz", "target")

	mock.ExpectQuery(regexp.QuoteMeta(selectChatsQuery)).
		WithArgs(int64(500)).
		WillReturnRows(rows)

	chats, err := database.GetChatsAfter(500)
	if err != nil {
		t.Fatalf("GetChatsAfter: %v", err)
	}
	if len(chats) != 2 {
		t.Fatalf("len(chats) = %d, want 2", len(chats))
	}
	if chats[0].UserID != "u1" || chats[0].TimeStamp != 1000 || chats[0].Message != "hello" {
		t.Errorf("chat[0] = %+v", chats[0])
	}
	if chats[0].MilestoneType.Valid || chats[0].MilestoneOf.Valid {
		t.Errorf("chat[0] milestones should be NULL: %+v", chats[0])
	}
	if !chats[1].MilestoneType.Valid || chats[1].MilestoneType.String != "quiz" {
		t.Errorf("chat[1].MilestoneType = %+v, want quiz", chats[1].MilestoneType)
	}
	if !chats[1].MilestoneOf.Valid || chats[1].MilestoneOf.String != "target" {
		t.Errorf("chat[1].MilestoneOf = %+v, want target", chats[1].MilestoneOf)
	}
}

func TestGetChatsAfterEmpty(t *testing.T) {
	database, mock := newMockDB(t)

	mock.ExpectQuery(regexp.QuoteMeta(selectChatsQuery)).
		WithArgs(int64(0)).
		WillReturnRows(chatRows())

	chats, err := database.GetChatsAfter(0)
	if err != nil {
		t.Fatalf("GetChatsAfter: %v", err)
	}
	if len(chats) != 0 {
		t.Errorf("len(chats) = %d, want 0", len(chats))
	}
}

func TestGetChatsAfterQueryError(t *testing.T) {
	database, mock := newMockDB(t)
	boom := errors.New("boom")

	mock.ExpectQuery(regexp.QuoteMeta(selectChatsQuery)).
		WithArgs(int64(1)).
		WillReturnError(boom)

	_, err := database.GetChatsAfter(1)
	if err == nil {
		t.Fatal("expected error")
	}
	if !errors.Is(err, boom) || !regexp.MustCompile(`GetChatsAfter query`).MatchString(err.Error()) {
		t.Errorf("err = %v", err)
	}
}

func TestGetChatsAfterScanError(t *testing.T) {
	database, mock := newMockDB(t)

	rows := chatRows().AddRow("u1", "not-a-number", "hello", nil, nil)
	mock.ExpectQuery(regexp.QuoteMeta(selectChatsQuery)).
		WithArgs(int64(0)).
		WillReturnRows(rows)

	_, err := database.GetChatsAfter(0)
	if err == nil {
		t.Fatal("expected scan error")
	}
	if !regexp.MustCompile(`GetChatsAfter scan`).MatchString(err.Error()) {
		t.Errorf("err = %v", err)
	}
}

func TestGetChatsAfterRowsError(t *testing.T) {
	database, mock := newMockDB(t)
	rowErr := errors.New("row iteration failed")

	rows := chatRows().AddRow("u1", int64(1), "hello", nil, nil).RowError(0, rowErr)
	mock.ExpectQuery(regexp.QuoteMeta(selectChatsQuery)).
		WithArgs(int64(0)).
		WillReturnRows(rows)

	_, err := database.GetChatsAfter(0)
	if !errors.Is(err, rowErr) {
		t.Errorf("err = %v, want %v", err, rowErr)
	}
}

func TestInsertChatSuccess(t *testing.T) {
	database, mock := newMockDB(t)

	chat := Chat{
		UserID:        "u1",
		TimeStamp:     12345,
		Message:       "hello",
		MilestoneType: sql.NullString{},
		MilestoneOf:   sql.NullString{String: "target", Valid: true},
	}

	mock.ExpectExec(regexp.QuoteMeta(insertChatQuery)).
		WithArgs("u1", int64(12345), "hello", nil, "target").
		WillReturnResult(sqlmock.NewResult(1, 1))

	if err := database.InsertChat(chat); err != nil {
		t.Fatalf("InsertChat: %v", err)
	}
}

func TestInsertChatError(t *testing.T) {
	database, mock := newMockDB(t)
	boom := errors.New("insert failed")

	mock.ExpectExec(regexp.QuoteMeta(insertChatQuery)).
		WithArgs("u1", int64(1), "hello", nil, nil).
		WillReturnError(boom)

	err := database.InsertChat(Chat{UserID: "u1", TimeStamp: 1, Message: "hello"})
	if err == nil {
		t.Fatal("expected error")
	}
	if !errors.Is(err, boom) || !regexp.MustCompile(`InsertChat`).MatchString(err.Error()) {
		t.Errorf("err = %v", err)
	}
}

func TestBuildDSNPinsUTF8MB4AndEscapesCredentials(t *testing.T) {
	dsn := buildDSN("chat", "p@ss/w:o?rd", "mysql.example", "3307", "chat")
	cfg, err := mysql.ParseDSN(dsn)
	if err != nil {
		t.Fatalf("ParseDSN(%q): %v", dsn, err)
	}
	if cfg.User != "chat" || cfg.Passwd != "p@ss/w:o?rd" {
		t.Errorf("credentials = %q / %q", cfg.User, cfg.Passwd)
	}
	if cfg.Net != "tcp" || cfg.Addr != "mysql.example:3307" || cfg.DBName != "chat" {
		t.Errorf("target = %q %q %q", cfg.Net, cfg.Addr, cfg.DBName)
	}
	if !cfg.ParseTime {
		t.Error("ParseTime = false, want true")
	}
	if cfg.Collation != "utf8mb4_general_ci" {
		t.Errorf("Collation = %q, want utf8mb4_general_ci", cfg.Collation)
	}
	if !strings.Contains(dsn, "charset=utf8mb4") {
		t.Errorf("dsn = %q, want explicit charset=utf8mb4", dsn)
	}
}

func TestInsertChatUnstorableErrors(t *testing.T) {
	for _, code := range []uint16{1366, 3988, 1406} {
		database, mock := newMockDB(t)
		mock.ExpectExec(regexp.QuoteMeta(insertChatQuery)).
			WithArgs("u1", int64(1), "😀", nil, nil).
			WillReturnError(&mysql.MySQLError{Number: code, Message: "cannot store"})

		err := database.InsertChat(Chat{UserID: "u1", TimeStamp: 1, Message: "😀"})
		if !errors.Is(err, ErrUnstorableText) {
			t.Errorf("code %d: err = %v, want ErrUnstorableText", code, err)
		}
	}
}

func TestInsertChatOtherMySQLErrorIsNotUnstorable(t *testing.T) {
	database, mock := newMockDB(t)
	mock.ExpectExec(regexp.QuoteMeta(insertChatQuery)).
		WithArgs("u1", int64(1), "hello", nil, nil).
		WillReturnError(&mysql.MySQLError{Number: 1062, Message: "duplicate"})

	err := database.InsertChat(Chat{UserID: "u1", TimeStamp: 1, Message: "hello"})
	if errors.Is(err, ErrUnstorableText) {
		t.Errorf("err = %v, should not be ErrUnstorableText", err)
	}
}

func TestGetAndDeleteMilestoneChatsSuccess(t *testing.T) {
	database, mock := newMockDB(t)

	rows := chatRows().
		AddRow("u1", int64(100), "msg1", "quiz", "target").
		AddRow("u2", int64(200), "msg2", "quiz", "target")

	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(selectMileQuery)).
		WithArgs("quiz", "target").
		WillReturnRows(rows)
	mock.ExpectExec(regexp.QuoteMeta(deleteMileQuery)).
		WithArgs("quiz", "target").
		WillReturnResult(sqlmock.NewResult(0, 2))
	mock.ExpectCommit()

	chats, err := database.GetAndDeleteMilestoneChats("quiz", "target")
	if err != nil {
		t.Fatalf("GetAndDeleteMilestoneChats: %v", err)
	}
	if len(chats) != 2 {
		t.Fatalf("len(chats) = %d, want 2", len(chats))
	}
	if chats[0].Message != "msg1" || chats[1].Message != "msg2" {
		t.Errorf("unexpected chats: %+v", chats)
	}
}

func TestGetAndDeleteMilestoneChatsNoRows(t *testing.T) {
	database, mock := newMockDB(t)

	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(selectMileQuery)).
		WithArgs("quiz", "missing").
		WillReturnRows(chatRows())
	mock.ExpectExec(regexp.QuoteMeta(deleteMileQuery)).
		WithArgs("quiz", "missing").
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectCommit()

	chats, err := database.GetAndDeleteMilestoneChats("quiz", "missing")
	if err != nil {
		t.Fatalf("GetAndDeleteMilestoneChats: %v", err)
	}
	if len(chats) != 0 {
		t.Errorf("len(chats) = %d, want 0", len(chats))
	}
}

func TestGetAndDeleteMilestoneChatsBeginError(t *testing.T) {
	database, mock := newMockDB(t)
	boom := errors.New("begin failed")

	mock.ExpectBegin().WillReturnError(boom)

	_, err := database.GetAndDeleteMilestoneChats("quiz", "target")
	if !errors.Is(err, boom) || !regexp.MustCompile(`begin transaction`).MatchString(err.Error()) {
		t.Errorf("err = %v", err)
	}
}

func TestGetAndDeleteMilestoneChatsSelectError(t *testing.T) {
	database, mock := newMockDB(t)
	boom := errors.New("select failed")

	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(selectMileQuery)).
		WithArgs("quiz", "target").
		WillReturnError(boom)
	mock.ExpectRollback()

	_, err := database.GetAndDeleteMilestoneChats("quiz", "target")
	if !errors.Is(err, boom) || !regexp.MustCompile(`GetAndDeleteMilestoneChats select`).MatchString(err.Error()) {
		t.Errorf("err = %v", err)
	}
}

func TestGetAndDeleteMilestoneChatsScanError(t *testing.T) {
	database, mock := newMockDB(t)

	rows := chatRows().AddRow("u1", "bad-timestamp", "msg", "quiz", "target")
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(selectMileQuery)).
		WithArgs("quiz", "target").
		WillReturnRows(rows)
	mock.ExpectRollback()

	_, err := database.GetAndDeleteMilestoneChats("quiz", "target")
	if err == nil || !regexp.MustCompile(`GetAndDeleteMilestoneChats scan`).MatchString(err.Error()) {
		t.Errorf("err = %v", err)
	}
}

func TestGetAndDeleteMilestoneChatsDeleteError(t *testing.T) {
	database, mock := newMockDB(t)
	boom := errors.New("delete failed")

	rows := chatRows().AddRow("u1", int64(100), "msg", "quiz", "target")
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(selectMileQuery)).
		WithArgs("quiz", "target").
		WillReturnRows(rows)
	mock.ExpectExec(regexp.QuoteMeta(deleteMileQuery)).
		WithArgs("quiz", "target").
		WillReturnError(boom)
	mock.ExpectRollback()

	_, err := database.GetAndDeleteMilestoneChats("quiz", "target")
	if !errors.Is(err, boom) || !regexp.MustCompile(`GetAndDeleteMilestoneChats delete`).MatchString(err.Error()) {
		t.Errorf("err = %v", err)
	}
}

func TestGetAndDeleteMilestoneChatsCommitError(t *testing.T) {
	database, mock := newMockDB(t)
	boom := errors.New("commit failed")

	rows := chatRows().AddRow("u1", int64(100), "msg", "quiz", "target")
	mock.ExpectBegin()
	mock.ExpectQuery(regexp.QuoteMeta(selectMileQuery)).
		WithArgs("quiz", "target").
		WillReturnRows(rows)
	mock.ExpectExec(regexp.QuoteMeta(deleteMileQuery)).
		WithArgs("quiz", "target").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit().WillReturnError(boom)

	_, err := database.GetAndDeleteMilestoneChats("quiz", "target")
	if !errors.Is(err, boom) || !regexp.MustCompile(`GetAndDeleteMilestoneChats commit`).MatchString(err.Error()) {
		t.Errorf("err = %v", err)
	}
}

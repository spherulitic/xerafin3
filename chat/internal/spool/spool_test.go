package spool

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func setupChatDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	old := chatDir
	chatDir = dir
	t.Cleanup(func() { chatDir = old })
	return dir
}

func spoolPath(dir, uuid string) string {
	return filepath.Join(dir, uuid+".chat")
}

func TestResetCreatesAndTruncates(t *testing.T) {
	dir := setupChatDir(t)

	if err := Reset("u1"); err != nil {
		t.Fatalf("Reset: %v", err)
	}
	path := spoolPath(dir, "u1")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read spool file: %v", err)
	}
	if len(data) != 0 {
		t.Errorf("new spool file content = %q, want empty", data)
	}

	if err := os.WriteFile(path, []byte("old content\n"), 0644); err != nil {
		t.Fatalf("seed file: %v", err)
	}
	if err := Reset("u1"); err != nil {
		t.Fatalf("Reset existing: %v", err)
	}
	data, err = os.ReadFile(path)
	if err != nil {
		t.Fatalf("read spool file: %v", err)
	}
	if len(data) != 0 {
		t.Errorf("truncated spool file content = %q, want empty", data)
	}
}

func TestResetError(t *testing.T) {
	old := chatDir
	chatDir = filepath.Join(t.TempDir(), "does-not-exist")
	t.Cleanup(func() { chatDir = old })

	err := Reset("u1")
	if err == nil {
		t.Fatal("expected error for missing chat directory")
	}
	if !strings.Contains(err.Error(), "reset spool file") {
		t.Errorf("err = %v", err)
	}
}

func TestEnsureExistsCreatesAndPreserves(t *testing.T) {
	dir := setupChatDir(t)

	if err := EnsureExists("u1"); err != nil {
		t.Fatalf("EnsureExists: %v", err)
	}
	path := spoolPath(dir, "u1")
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("spool file not created: %v", err)
	}

	if err := os.WriteFile(path, []byte("keep me\n"), 0644); err != nil {
		t.Fatalf("seed file: %v", err)
	}
	if err := EnsureExists("u1"); err != nil {
		t.Fatalf("EnsureExists existing: %v", err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read spool file: %v", err)
	}
	if string(data) != "keep me\n" {
		t.Errorf("content = %q, want preserved content", data)
	}
}

func TestEnsureExistsError(t *testing.T) {
	old := chatDir
	chatDir = filepath.Join(t.TempDir(), "does-not-exist")
	t.Cleanup(func() { chatDir = old })

	err := EnsureExists("u1")
	if err == nil {
		t.Fatal("expected error for missing chat directory")
	}
	if !strings.Contains(err.Error(), "ensure spool exists") {
		t.Errorf("err = %v", err)
	}
}

func TestAppendToUsers(t *testing.T) {
	dir := setupChatDir(t)

	if err := AppendToUsers([]string{"a", "b"}, []string{"line1", "line2"}); err != nil {
		t.Fatalf("AppendToUsers: %v", err)
	}
	for _, uid := range []string{"a", "b"} {
		data, err := os.ReadFile(spoolPath(dir, uid))
		if err != nil {
			t.Fatalf("read %s: %v", uid, err)
		}
		if string(data) != "line1\nline2\n" {
			t.Errorf("%s content = %q", uid, data)
		}
	}

	// A second append adds to the existing contents.
	if err := AppendToUsers([]string{"a"}, []string{"line3"}); err != nil {
		t.Fatalf("AppendToUsers second: %v", err)
	}
	data, err := os.ReadFile(spoolPath(dir, "a"))
	if err != nil {
		t.Fatalf("read a: %v", err)
	}
	if string(data) != "line1\nline2\nline3\n" {
		t.Errorf("a content = %q", data)
	}
}

func TestAppendToUsersIgnoresFailures(t *testing.T) {
	dir := setupChatDir(t)

	// "bad/name" has no parent directory, so opening its spool file fails.
	if err := AppendToUsers([]string{"good", "bad/name"}, []string{"line1"}); err != nil {
		t.Fatalf("AppendToUsers: %v", err)
	}
	data, err := os.ReadFile(spoolPath(dir, "good"))
	if err != nil {
		t.Fatalf("read good: %v", err)
	}
	if string(data) != "line1\n" {
		t.Errorf("good content = %q", data)
	}

	if err := AppendToUsers(nil, []string{"line1"}); err != nil {
		t.Errorf("AppendToUsers with no users: %v", err)
	}
}

func TestLongPollExistingLines(t *testing.T) {
	dir := setupChatDir(t)

	if err := os.WriteFile(spoolPath(dir, "u1"), []byte("l1\nl2\nl3\n"), 0644); err != nil {
		t.Fatalf("seed spool: %v", err)
	}

	lines, lastRow, err := LongPoll("u1", 0, time.Second)
	if err != nil {
		t.Fatalf("LongPoll: %v", err)
	}
	if strings.Join(lines, ",") != "l1,l2,l3" || lastRow != 3 {
		t.Errorf("lines = %v, lastRow = %d; want [l1 l2 l3], 3", lines, lastRow)
	}

	lines, lastRow, err = LongPoll("u1", 2, 100*time.Millisecond)
	if err != nil {
		t.Fatalf("LongPoll from row 2: %v", err)
	}
	if strings.Join(lines, ",") != "l3" || lastRow != 3 {
		t.Errorf("lines = %v, lastRow = %d; want [l3], 3", lines, lastRow)
	}
}

func TestLongPollPicksUpNewLines(t *testing.T) {
	dir := setupChatDir(t)
	path := spoolPath(dir, "u1")
	if err := os.WriteFile(path, []byte("l1\n"), 0644); err != nil {
		t.Fatalf("seed spool: %v", err)
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		time.Sleep(100 * time.Millisecond)
		f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0644)
		if err == nil {
			_, _ = f.WriteString("l2\n")
			_ = f.Close()
		}
	}()

	lines, lastRow, err := LongPoll("u1", 1, 3*time.Second)
	<-done
	if err != nil {
		t.Fatalf("LongPoll: %v", err)
	}
	if strings.Join(lines, ",") != "l2" || lastRow != 2 {
		t.Errorf("lines = %v, lastRow = %d; want [l2], 2", lines, lastRow)
	}
}

func TestLongPollTimeoutIsBounded(t *testing.T) {
	dir := setupChatDir(t)
	if err := os.WriteFile(spoolPath(dir, "u1"), []byte("l1\n"), 0644); err != nil {
		t.Fatalf("seed spool: %v", err)
	}

	start := time.Now()
	lines, lastRow, err := LongPoll("u1", 1, 100*time.Millisecond)
	elapsed := time.Since(start)

	if err != nil {
		t.Fatalf("LongPoll: %v", err)
	}
	if len(lines) != 0 {
		t.Errorf("lines = %v, want none", lines)
	}
	if lastRow != 1 {
		t.Errorf("lastRow = %d, want 1", lastRow)
	}
	if elapsed >= 900*time.Millisecond {
		t.Errorf("LongPoll took %v for a 100ms timeout; should not sleep a full second past the deadline", elapsed)
	}
}

func TestLongPollMissingFile(t *testing.T) {
	setupChatDir(t)

	if _, _, err := LongPoll("missing", 0, 100*time.Millisecond); err == nil {
		t.Fatal("expected error for missing spool file")
	}
}

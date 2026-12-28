// Package db provides a thin wrapper around the MySQL connection pool
// and all raw SQL query functions used by the chat service.
package db

import (
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net"

	mysql "github.com/go-sql-driver/mysql"
)

// ErrUnstorableText marks insert failures caused by the message content
// (unconvertible characters or over-length text) rather than a database outage.
var ErrUnstorableText = errors.New("chat text cannot be stored")

// DB wraps the standard sql.DB connection pool
type DB struct {
	conn *sql.DB
}

// Chat represents a row in the chat table
type Chat struct {
	UserID        string
	TimeStamp     int64
	Message       string
	MilestoneType sql.NullString
	MilestoneOf   sql.NullString
}

// buildDSN builds an explicit utf8mb4 DSN so the session charset does not
// depend on driver defaults, and so credentials are escaped by the driver.
func buildDSN(user, pwd, host, port, dbName string) string {
	cfg := mysql.NewConfig()
	cfg.User = user
	cfg.Passwd = pwd
	cfg.Net = "tcp"
	cfg.Addr = net.JoinHostPort(host, port)
	cfg.DBName = dbName
	cfg.ParseTime = true
	// Charset is a static valid option, so Apply cannot fail here.
	_ = cfg.Apply(mysql.Charset("utf8mb4", "utf8mb4_general_ci"))
	return cfg.FormatDSN()
}

// New creates and validates a new MySQL connection pool
func New(user, pwd, host, port, dbName string) (*DB, error) {
	dsn := buildDSN(user, pwd, host, port, dbName)

	conn, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, fmt.Errorf("sql.Open: %w", err)
	}

	// Ping validates the connection is actually reachable
	if err := conn.Ping(); err != nil {
		return nil, fmt.Errorf("db ping: %w", err)
	}

	slog.Info("database connection established")
	return &DB{conn: conn}, nil
}

// Close releases the connection pool
func (d *DB) Close() error {
	return d.conn.Close()
}

// GetChatsAfter returns all chat rows with a timestamp greater than sinceMs
// ordered ascending by timestamp
func (d *DB) GetChatsAfter(sinceMs int64) ([]Chat, error) {
	const query = `
		SELECT userid, timeStamp, message, milestoneType, milestoneOf
		FROM chat
		WHERE timeStamp > ?
		ORDER BY timeStamp ASC`

	rows, err := d.conn.Query(query, sinceMs)
	if err != nil {
		return nil, fmt.Errorf("GetChatsAfter query: %w", err)
	}
	defer rows.Close()

	var chats []Chat
	for rows.Next() {
		var c Chat
		if err := rows.Scan(
			&c.UserID,
			&c.TimeStamp,
			&c.Message,
			&c.MilestoneType,
			&c.MilestoneOf,
		); err != nil {
			return nil, fmt.Errorf("GetChatsAfter scan: %w", err)
		}
		chats = append(chats, c)
	}
	return chats, rows.Err()
}

// InsertChat writes a new chat row to the database
func (d *DB) InsertChat(c Chat) error {
	const query = `
		INSERT INTO chat (userid, timeStamp, message, milestoneType, milestoneOf)
		VALUES (?, ?, ?, ?, ?)`

	_, err := d.conn.Exec(query,
		c.UserID,
		c.TimeStamp,
		c.Message,
		c.MilestoneType,
		c.MilestoneOf,
	)
	if err != nil {
		if isUnstorable(err) {
			return fmt.Errorf("InsertChat: %w: %v", ErrUnstorableText, err)
		}
		return fmt.Errorf("InsertChat: %w", err)
	}
	return nil
}

// isUnstorable reports whether a MySQL error means the text itself could not
// be stored: truncated/wrong value, utf8mb4-to-latin1 conversion impossible,
// or data too long for the column.
func isUnstorable(err error) bool {
	var mysqlErr *mysql.MySQLError
	if !errors.As(err, &mysqlErr) {
		return false
	}
	switch mysqlErr.Number {
	case 1366, 3988, 1406:
		return true
	}
	return false
}

// GetAndDeleteMilestoneChats fetches all chats matching a milestone type and
// target, deletes them, and returns the deleted rows so expiry signals can
// be spooled. Uses a transaction to keep fetch and delete atomic.
func (d *DB) GetAndDeleteMilestoneChats(milestoneType, milestoneOf string) ([]Chat, error) {
	// Begin a transaction so we don't delete rows we failed to read
	tx, err := d.conn.Begin()
	if err != nil {
		return nil, fmt.Errorf("begin transaction: %w", err)
	}
	defer tx.Rollback() // no-op if committed

	const selectQuery = `
		SELECT userid, timeStamp, message, milestoneType, milestoneOf
		FROM chat
		WHERE milestoneType = ? AND milestoneOf = ?`

	rows, err := tx.Query(selectQuery, milestoneType, milestoneOf)
	if err != nil {
		return nil, fmt.Errorf("GetAndDeleteMilestoneChats select: %w", err)
	}
	defer rows.Close()

	var chats []Chat
	for rows.Next() {
		var c Chat
		if err := rows.Scan(
			&c.UserID,
			&c.TimeStamp,
			&c.Message,
			&c.MilestoneType,
			&c.MilestoneOf,
		); err != nil {
			return nil, fmt.Errorf("GetAndDeleteMilestoneChats scan: %w", err)
		}
		chats = append(chats, c)
	}
	rows.Close()

	// Delete the matched rows within the same transaction
	const deleteQuery = `
		DELETE FROM chat
		WHERE milestoneType = ? AND milestoneOf = ?`

	if _, err := tx.Exec(deleteQuery, milestoneType, milestoneOf); err != nil {
		return nil, fmt.Errorf("GetAndDeleteMilestoneChats delete: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("GetAndDeleteMilestoneChats commit: %w", err)
	}

	return chats, nil
}

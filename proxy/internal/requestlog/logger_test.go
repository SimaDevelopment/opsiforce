package requestlog

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func urlsIn(t *testing.T, path string) []string {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	rows, err := db.Query("SELECT url FROM app_requests ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var urls []string
	for rows.Next() {
		var url string
		if err := rows.Scan(&url); err != nil {
			t.Fatal(err)
		}
		urls = append(urls, url)
	}
	return urls
}

func TestLoggerStartsAFreshFileWhenTheOldOneIsMovedAside(t *testing.T) {
	root := t.TempDir()
	directory := "projects/env-1"
	dbPath := filepath.Join(root, directory, "data", "database.db")
	movedPath := dbPath + ".corrupt-test"

	logger := New(root, 1)
	logger.Log(directory, Entry{Method: "GET", URL: "/before", Status: 200})
	waitForURL(t, dbPath, "/before")

	if err := os.Rename(dbPath, movedPath); err != nil {
		t.Fatal(err)
	}

	logger.Log(directory, Entry{Method: "GET", URL: "/after", Status: 200})
	if err := logger.Close(context.Background()); err != nil {
		t.Fatal(err)
	}

	if got := urlsIn(t, dbPath); len(got) != 1 || got[0] != "/after" {
		t.Fatalf("expected the new file to hold only /after, got %v", got)
	}
	if got := urlsIn(t, movedPath); len(got) != 1 || got[0] != "/before" {
		t.Fatalf("expected the moved file to keep only /before, got %v", got)
	}
}

func waitForURL(t *testing.T, path, url string) {
	t.Helper()
	waitForURLWithin(t, path, url, 2*time.Second)
}

func waitForURLWithin(t *testing.T, path, url string, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		db, err := sql.Open("sqlite", path)
		if err == nil {
			var count int
			err = db.QueryRow("SELECT COUNT(*) FROM app_requests WHERE url = ?", url).Scan(&count)
			_ = db.Close()
			if err == nil && count > 0 {
				return
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("%s never reached %s", url, path)
}

func TestLoggerCreatesTheFileWithIncrementalAutoVacuum(t *testing.T) {
	root := t.TempDir()
	directory := "projects/env-1"
	dbPath := filepath.Join(root, directory, "data", "database.db")

	logger := New(root, 1)
	logger.Log(directory, Entry{Method: "GET", URL: "/first", Status: 200})
	if err := logger.Close(context.Background()); err != nil {
		t.Fatal(err)
	}

	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var mode int
	if err := db.QueryRow("PRAGMA auto_vacuum").Scan(&mode); err != nil {
		t.Fatal(err)
	}
	if mode != 2 {
		t.Fatalf("expected auto_vacuum INCREMENTAL (2), got %d", mode)
	}
}

func TestLoggerPausesADirectoryWhoseFileIsLockedWithoutStallingOthers(t *testing.T) {
	root := t.TempDir()
	locked, other := "projects/locked", "projects/other"
	lockedPath := filepath.Join(root, locked, "data", "database.db")
	otherPath := filepath.Join(root, other, "data", "database.db")

	logger := New(root, 8)
	logger.Log(locked, Entry{Method: "GET", URL: "/before-lock", Status: 200})
	waitForURL(t, lockedPath, "/before-lock")

	db, err := sql.Open("sqlite", lockedPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	lock, err := db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := lock.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatal(err)
	}

	logger.Log(locked, Entry{Method: "GET", URL: "/during-lock", Status: 200})
	logger.Log(other, Entry{Method: "GET", URL: "/other-during-lock", Status: 200})
	waitForURLWithin(t, otherPath, "/other-during-lock", 10*time.Second)

	if _, err := lock.ExecContext(context.Background(), "ROLLBACK"); err != nil {
		t.Fatal(err)
	}
	_ = lock.Close()

	logger.Log(locked, Entry{Method: "GET", URL: "/after-lock", Status: 200})
	logger.Log(other, Entry{Method: "GET", URL: "/other-after-lock", Status: 200})
	if err := logger.Close(context.Background()); err != nil {
		t.Fatal(err)
	}

	if got := urlsIn(t, lockedPath); len(got) != 1 || got[0] != "/before-lock" {
		t.Fatalf("expected the locked directory to stay paused after the lock, got %v", got)
	}
	if got := urlsIn(t, otherPath); len(got) != 2 {
		t.Fatalf("expected the other directory to keep logging, got %v", got)
	}
}

func TestLoggerWritesToAReplacedFileDuringAPause(t *testing.T) {
	root := t.TempDir()
	locked, other := "projects/locked", "projects/other"
	lockedPath := filepath.Join(root, locked, "data", "database.db")
	otherPath := filepath.Join(root, other, "data", "database.db")

	logger := New(root, 8)
	logger.Log(locked, Entry{Method: "GET", URL: "/before-lock", Status: 200})
	waitForURL(t, lockedPath, "/before-lock")

	db, err := sql.Open("sqlite", lockedPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	lock, err := db.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := lock.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatal(err)
	}

	logger.Log(locked, Entry{Method: "GET", URL: "/during-lock", Status: 200})
	logger.Log(other, Entry{Method: "GET", URL: "/other-during-lock", Status: 200})
	waitForURLWithin(t, otherPath, "/other-during-lock", 10*time.Second)

	if err := os.Rename(lockedPath, lockedPath+".moved"); err != nil {
		t.Fatal(err)
	}
	logger.Log(locked, Entry{Method: "GET", URL: "/after-replace", Status: 200})
	if err := logger.Close(context.Background()); err != nil {
		t.Fatal(err)
	}

	if got := urlsIn(t, lockedPath); len(got) != 1 || got[0] != "/after-replace" {
		t.Fatalf("expected the replacement file to receive /after-replace, got %v", got)
	}
}

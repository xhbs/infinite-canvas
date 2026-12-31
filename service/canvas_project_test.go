package service

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

func TestCanvasProjectDatabaseVersions(t *testing.T) {
	const marker = "CANVAS_DATABASE_TEST_CHILD"
	if os.Getenv(marker) != "1" {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestCanvasProjectDatabaseVersions$", "-test.timeout=40s", "-test.v")
		cmd.Env = append(os.Environ(), marker+"=1")
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated canvas test: %v\n%s", err, output)
		}
		return
	}
	config.Cfg = config.Config{StorageDriver: "sqlite", DatabaseDSN: ":memory:"}
	db, err := repository.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	owner := WithUser(context.Background(), model.AuthUser{ID: "owner", Role: model.UserRoleUser})
	other := WithUser(context.Background(), model.AuthUser{ID: "other", Role: model.UserRoleUser})
	raw := json.RawMessage(`{"id":"canvas","createdAt":"2099-01-01T00:00:00Z","updatedAt":"2099-01-01T00:00:00Z","nodes":[{"id":"first","metadata":{"draft":{"layers":[{"id":"layer"}]}}}],"connections":[]}`)
	created, err := SaveCurrentUserCanvasProject(owner, raw, "")
	if err != nil {
		t.Fatal(err)
	}
	var first canvasProjectMetadata
	if err := json.Unmarshal(created, &first); err != nil {
		t.Fatal(err)
	}
	if first.UpdatedAt == "2099-01-01T00:00:00Z" {
		t.Fatal("client clock became server version")
	}
	if _, err := SaveCurrentUserCanvasProject(owner, raw, ""); !errors.Is(err, ErrCanvasProjectConflict) {
		t.Fatalf("duplicate create: %v", err)
	}
	updated, err := SaveCurrentUserCanvasProject(owner, json.RawMessage(`{"id":"canvas","createdAt":"2026-01-01T00:00:00Z","updatedAt":"1990-01-01T00:00:00Z","nodes":[{"id":"tablet"}],"connections":[]}`), first.UpdatedAt)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := SaveCurrentUserCanvasProject(owner, raw, first.UpdatedAt); !errors.Is(err, ErrCanvasProjectConflict) {
		t.Fatalf("stale desktop overwrote tablet: %v", err)
	}
	projects, err := CurrentUserCanvasProjects(owner)
	if err != nil || len(projects) != 1 || string(projects[0]) != string(updated) {
		t.Fatalf("database did not retain newest edit: %v", err)
	}
	projects, err = CurrentUserCanvasProjects(other)
	if err != nil || len(projects) != 0 {
		t.Fatalf("cross-account read: %v", err)
	}
	if _, err := SaveCurrentUserCanvasProject(other, raw, first.UpdatedAt); !errors.Is(err, ErrCanvasProjectConflict) {
		t.Fatalf("cross-account write: %v", err)
	}
	if _, err := SaveCurrentUserCanvasProject(context.Background(), raw, ""); err == nil {
		t.Fatal("anonymous write accepted")
	}
	var latest canvasProjectMetadata
	if err := json.Unmarshal(updated, &latest); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", "canvas"} {
		versions, err := CurrentUserCanvasVersions(owner, id)
		if err != nil || len(versions) != 1 || versions[0].ID != "canvas" || versions[0].UpdatedAt != latest.UpdatedAt {
			t.Fatalf("canvas versions for %q: %v, %v", id, versions, err)
		}
	}
	if versions, err := CurrentUserCanvasVersions(owner, "absent"); err != nil || len(versions) != 0 {
		t.Fatalf("unrelated project version returned: %v, %v", versions, err)
	}
	if versions, err := CurrentUserCanvasVersions(other, "canvas"); err != nil || len(versions) != 0 {
		t.Fatalf("cross-account version read: %v, %v", versions, err)
	}
	if err := DeleteCurrentUserCanvasProjects(owner, []string{"canvas"}); err != nil {
		t.Fatal(err)
	}
	if versions, err := CurrentUserCanvasVersions(owner, ""); err != nil || len(versions) != 0 {
		t.Fatalf("deleted version returned: %v, %v", versions, err)
	}
	for _, version := range []string{"", first.UpdatedAt, latest.UpdatedAt} {
		if _, err := SaveCurrentUserCanvasProject(owner, raw, version); !errors.Is(err, ErrCanvasProjectConflict) {
			t.Fatalf("deleted project resurrected: %v", err)
		}
	}
}

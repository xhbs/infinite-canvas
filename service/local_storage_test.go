package service

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
	"gorm.io/gorm"
)

func TestLocalStorageLifecycle(t *testing.T) {
	// 隔离 repository.DB 的 sync.Once，绝不加载真实配置或数据库。
	const marker = "LOCAL_STORAGE_TEST_CHILD"
	if os.Getenv(marker) != "1" {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestLocalStorageLifecycle$", "-test.timeout=40s", "-test.v")
		cmd.Env = append(os.Environ(), marker+"=1")
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated storage test: %v\n%s", err, output)
		}
		t.Log(string(output))
		return
	}
	config.Cfg = config.Config{StorageDriver: "sqlite", DatabaseDSN: ":memory:", LocalStorageDir: filepath.Join(t.TempDir(), "素材", "assets")}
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
	admin := WithUser(context.Background(), model.AuthUser{ID: "admin", Role: model.UserRoleAdmin})
	guest := WithUser(context.Background(), model.AuthUser{ID: "guest", Role: model.UserRoleGuest})
	saveSettings := func(storage model.PrivateStorageSetting) {
		t.Helper()
		if _, err := repository.SaveSettings(model.Settings{Private: model.PrivateSetting{Storage: storage}}, now()); err != nil {
			t.Fatal(err)
		}
	}

	t.Run("defaults and permissions", func(t *testing.T) {
		public, err := PublicStorageConfig()
		if err != nil || public.Mode != "server_local" || !public.AutoSyncAllAssets || !public.AllowUserGlobalProvider {
			t.Fatalf("public config = %+v, %v", public, err)
		}
		for _, test := range []struct {
			name string
			ctx  context.Context
			want bool
		}{{"owner", owner, true}, {"admin", admin, true}, {"guest", guest, false}, {"anonymous", context.Background(), false}} {
			active, err := HasActiveCloudStorage(test.ctx)
			if err != nil || active != test.want {
				t.Fatalf("%s: active=%v, %v", test.name, active, err)
			}
			if !test.want {
				if _, err := UploadStorageObject(test.ctx, "file.bin", "application/octet-stream", []byte("denied")); err == nil {
					t.Fatalf("%s upload accepted", test.name)
				}
			}
		}
		saveSettings(model.PrivateStorageSetting{Mode: "local_indexeddb"})
		if active, err := HasActiveCloudStorage(owner); err != nil || active {
			t.Fatalf("disabled global storage: %v, %v", active, err)
		}
		if _, err := UploadStorageObject(owner, "denied", "", nil); err == nil {
			t.Fatal("disabled global storage allowed upload")
		}
		if active, err := HasActiveCloudStorage(admin); err != nil || !active {
			t.Fatalf("admin override: %v, %v", active, err)
		}
		saveSettings(model.PrivateStorageSetting{})
	})

	t.Run("external providers retain priority", func(t *testing.T) {
		for _, provider := range []model.StorageProvider{
			{Type: model.StorageProviderTypeS3, Endpoint: "https://s3.invalid", Bucket: "assets", AccessKeyID: "test", SecretAccessKey: "test", Enabled: true},
			{Type: model.StorageProviderTypeWebDAV, Endpoint: "https://dav.invalid", Username: "test", Password: "test", Enabled: true},
		} {
			storage := normalizePrivateStorageSetting(model.PrivateStorageSetting{Providers: []model.StorageProvider{provider}})
			saveSettings(storage)
			public, err := PublicStorageConfig()
			if err != nil || public.Mode != "server_sqlite_s3" || public.AutoSyncAllAssets {
				t.Fatalf("external public config = %+v, %v", public, err)
			}
			selected, err := selectStorageProvider(storage)
			if err != nil || selected.Type != provider.Type {
				t.Fatalf("selected provider = %+v, %v", selected, err)
			}
			storage.Providers[0].Enabled = false
			saveSettings(storage)
			public, err = PublicStorageConfig()
			if err != nil || public.Mode != "server_local" || !public.AutoSyncAllAssets {
				t.Fatalf("disabled provider fallback = %+v, %v", public, err)
			}
		}
		saveSettings(model.PrivateStorageSetting{Providers: []model.StorageProvider{{Type: model.StorageProviderTypeS3, Enabled: true}}})
		public, err := PublicStorageConfig()
		if err != nil || public.Mode != "server_local" || !public.AutoSyncAllAssets {
			t.Fatalf("incomplete provider fallback = %+v, %v", public, err)
		}
		saveSettings(model.PrivateStorageSetting{AllowUserProvider: true})
		if _, err := UploadStorageObjectWithProvider(owner, "file", "", nil, &StorageObjectProviderInput{Type: model.StorageProviderTypeLocal, PathPrefix: t.TempDir()}); err == nil {
			t.Fatal("user supplied local provider accepted")
		}
		saveSettings(model.PrivateStorageSetting{})
	})

	t.Run("upload read delete and missing files", func(t *testing.T) {
		data := []byte("0123456789")
		upload, err := UploadStorageObject(owner, `C:\escape\..\video.mp4:stream`, "video/mp4", data)
		if err != nil {
			t.Fatal(err)
		}
		if upload.StorageKey != "server:"+upload.ID || upload.URL != "/api/files/"+upload.ID+"/content" {
			t.Fatalf("upload result = %+v", upload)
		}
		object, err := repository.GetStorageObject(upload.ID)
		if err != nil || object.ProviderID != model.StorageProviderIDLocal || object.ObjectKey != upload.ID || object.CreatedBy != "owner" {
			t.Fatalf("object = %+v, %v", object, err)
		}
		entries, err := os.ReadDir(config.Cfg.LocalStorageDir)
		if err != nil || len(entries) != 1 || entries[0].Name() != upload.ID {
			t.Fatalf("disk entries = %v, %v", entries, err)
		}
		// 更换全局配置后仍可按固定 provider 读取和删除旧本机对象。
		saveSettings(model.PrivateStorageSetting{Mode: "server_sqlite_s3", Providers: []model.StorageProvider{{Type: model.StorageProviderTypeS3, Endpoint: "https://s3.invalid", Bucket: "assets", AccessKeyID: "test", SecretAccessKey: "test", Enabled: true}}})
		download, err := DownloadStorageObject(owner, upload.ID, "bytes=2-4")
		if err != nil {
			t.Fatal(err)
		}
		body, readErr := io.ReadAll(download.Stream)
		_ = download.Stream.Close()
		if readErr != nil || string(body) != string(data) || download.LocalFile == nil {
			t.Fatalf("download = %q, %v", body, readErr)
		}
		for _, ctx := range []context.Context{context.Background(), guest, admin} {
			if err := DeleteStorageObject(ctx, upload.ID, nil); err == nil {
				t.Fatal("non-owner deletion accepted")
			}
		}
		if err := DeleteDirectStorageObjectRecord(owner, upload.ID); err == nil {
			t.Fatal("direct deletion of local index accepted")
		}
		for i := 0; i < 2; i++ {
			if err := DeleteStorageObject(owner, upload.ID, nil); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := os.Stat(filepath.Join(config.Cfg.LocalStorageDir, upload.ID)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("deleted file still exists: %v", err)
		}
		if _, err := repository.GetStorageObject(upload.ID); !errors.Is(err, gorm.ErrRecordNotFound) {
			t.Fatalf("deleted index still exists: %v", err)
		}
		saveSettings(model.PrivateStorageSetting{})
		missing, err := UploadStorageObject(owner, "missing", "audio/mpeg", data)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(filepath.Join(config.Cfg.LocalStorageDir, missing.ID)); err != nil {
			t.Fatal(err)
		}
		if _, err := DownloadStorageObject(owner, missing.ID, ""); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("missing read: %v", err)
		}
		if err := DeleteStorageObject(owner, missing.ID, nil); err != nil {
			t.Fatalf("missing file deletion: %v", err)
		}
	})

	t.Run("index failure rolls back disk write", func(t *testing.T) {
		if err := db.Exec("CREATE TRIGGER reject_storage_insert BEFORE INSERT ON storage_objects BEGIN SELECT RAISE(FAIL, 'forced storage index failure'); END").Error; err != nil {
			t.Fatal(err)
		}
		defer db.Exec("DROP TRIGGER reject_storage_insert")
		if _, err := UploadStorageObject(owner, "failed", "image/png", []byte("failed")); err == nil || !strings.Contains(err.Error(), "forced storage index failure") {
			t.Fatalf("expected index failure: %v", err)
		}
		entries, err := os.ReadDir(config.Cfg.LocalStorageDir)
		if err != nil || len(entries) != 0 {
			t.Fatalf("orphaned data or temporary file: %v, %v", entries, err)
		}
	})
}

func TestLocalStorageDefaultDirectory(t *testing.T) {
	previous := config.Cfg
	t.Cleanup(func() { config.Cfg = previous })
	config.Cfg.LocalStorageDir = ""
	t.Chdir(t.TempDir())
	if root, err := openLocalStorageRoot(false); !errors.Is(err, os.ErrNotExist) {
		if root != nil {
			root.Close()
		}
		t.Fatalf("reading absent root should not create it: %v", err)
	}
	root, err := openLocalStorageRoot(true)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if info, err := os.Stat(filepath.Join("data", "storages", "assets")); err != nil || !info.IsDir() {
		t.Fatalf("default local storage directory: %v", err)
	}
}

func TestLocalStoragePathBoundary(t *testing.T) {
	previous := config.Cfg
	t.Cleanup(func() { config.Cfg = previous })
	base := t.TempDir()
	config.Cfg.LocalStorageDir = filepath.Join(base, "assets")
	if err := os.Mkdir(config.Cfg.LocalStorageDir, 0700); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(base, "outside")
	if err := os.WriteFile(outside, []byte("unchanged"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"", ".", "..", "../outside", "a/../../outside", `/outside`, `C:\outside`, `..\outside`, `\\server\share\file`, "NUL", "CON", "file:stream", uuid.NewString() + ".", uuid.NewString() + " "} {
		object := model.StorageObject{ObjectKey: key}
		if err := saveLocalStorageObject(object, []byte("bad")); err == nil {
			t.Fatalf("write accepted key %q", key)
		}
		if _, err := downloadLocalStorageObject(object); err == nil {
			t.Fatalf("read accepted key %q", key)
		}
		if err := deleteLocalStorageObject(key); err == nil {
			t.Fatalf("delete accepted key %q", key)
		}
	}
	t.Run("existing object is never overwritten", func(t *testing.T) {
		key := uuid.NewString()
		target := filepath.Join(config.Cfg.LocalStorageDir, key)
		if err := os.WriteFile(target, []byte("original"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := saveLocalStorageObject(model.StorageObject{ObjectKey: key}, []byte("replacement")); err == nil {
			t.Fatal("existing object overwritten")
		}
		data, err := os.ReadFile(target)
		if err != nil || string(data) != "original" {
			t.Fatalf("original data = %q, %v", data, err)
		}
	})
	t.Run("file symlink", func(t *testing.T) {
		key := uuid.NewString()
		if err := os.Symlink(outside, filepath.Join(config.Cfg.LocalStorageDir, key)); err != nil {
			t.Skipf("symlink creation unavailable: %v", err)
		}
		object := model.StorageObject{ObjectKey: key}
		if _, err := downloadLocalStorageObject(object); err == nil {
			t.Fatal("read through file symlink")
		}
		if err := deleteLocalStorageObject(key); err == nil {
			t.Fatal("delete accepted file symlink")
		}
		if err := saveLocalStorageObject(object, []byte("bad")); err == nil {
			t.Fatal("write accepted file symlink")
		}
	})
	t.Run("directory symlink or Windows junction", func(t *testing.T) {
		link := filepath.Join(base, "linked")
		if runtime.GOOS == "windows" {
			// Junction 创建不需要开启 Windows 开发者模式；目标全部位于本测试临时目录。
			quote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
			cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "New-Item -ItemType Junction -Path "+quote(link)+" -Target "+quote(config.Cfg.LocalStorageDir)+" | Out-Null")
			if output, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("create temporary junction: %v: %s", err, output)
			}
		} else if err := os.Symlink(config.Cfg.LocalStorageDir, link); err != nil {
			t.Fatal(err)
		}
		defer os.Remove(link)
		old := config.Cfg.LocalStorageDir
		defer func() { config.Cfg.LocalStorageDir = old }()
		for _, directory := range []string{link, filepath.Join(link, "nested")} {
			config.Cfg.LocalStorageDir = directory
			for _, create := range []bool{true, false} {
				root, err := openLocalStorageRoot(create)
				if err == nil {
					root.Close()
					t.Fatalf("opened linked directory %q", directory)
				}
			}
		}
		if _, err := os.Stat(filepath.Join(old, "nested")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("created directory through junction: %v", err)
		}
	})
	data, err := os.ReadFile(outside)
	if err != nil || string(data) != "unchanged" {
		t.Fatalf("outside file changed: %q, %v", data, err)
	}
}

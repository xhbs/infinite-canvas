package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/repository"
	"github.com/tigerowo/infinite-canvas/service"
)

func TestCanvasAPITokenCannotAccessAdminRoutes(t *testing.T) {
	previousConfig := config.Cfg
	config.Cfg = config.Config{
		StorageDriver:  "sqlite",
		DatabaseDSN:    ":memory:",
		JWTSecret:      "test-jwt-secret",
		AdminUsername:  "test-admin",
		AdminPassword:  "test-admin-password",
		CanvasAPIToken: "test-canvas-api-token",
	}
	t.Cleanup(func() { config.Cfg = previousConfig })

	db, err := repository.DB()
	if err != nil {
		t.Fatalf("open isolated test database: %v", err)
	}
	dbConn, err := db.DB()
	if err != nil {
		t.Fatalf("get isolated test database connection: %v", err)
	}
	dbConn.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = dbConn.Close() })
	if err := service.EnsureDefaultAdmin(); err != nil {
		t.Fatalf("create isolated test admin: %v", err)
	}

	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/admin", AdminAuth, func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/user", UserAuth, func(c *gin.Context) { c.Status(http.StatusNoContent) })

	adminRequest := httptest.NewRequest(http.MethodGet, "/admin", nil)
	adminRequest.Header.Set("Authorization", "Bearer "+config.Cfg.CanvasAPIToken)
	adminResponse := httptest.NewRecorder()
	router.ServeHTTP(adminResponse, adminRequest)
	if adminResponse.Code != http.StatusUnauthorized {
		t.Fatalf("Canvas API token admin access status = %d, want %d", adminResponse.Code, http.StatusUnauthorized)
	}

	userRequest := httptest.NewRequest(http.MethodGet, "/user", nil)
	userRequest.Header.Set("Authorization", "Bearer "+config.Cfg.CanvasAPIToken)
	userResponse := httptest.NewRecorder()
	router.ServeHTTP(userResponse, userRequest)
	if userResponse.Code != http.StatusNoContent {
		t.Fatalf("Canvas API token user access status = %d, want %d", userResponse.Code, http.StatusNoContent)
	}

	admin, ok, err := repository.GetUserByUsername(config.Cfg.AdminUsername)
	if err != nil || !ok {
		t.Fatal("missing test admin", err)
	}
	key, token, err := service.CreateCanvasAPIKey(admin.ID, "Kettu")
	if err != nil {
		t.Fatal(err)
	}
	admin.Username = "renamed"
	if _, err := repository.SaveUser(admin); err != nil {
		t.Fatal(err)
	}
	if owner, ok := service.CanvasAPIKeyUser(token); !ok || owner.ID != admin.ID || owner.Username != admin.Username {
		t.Fatal("key lost its owner after rename")
	}
	if err := service.RevokeCanvasAPIKey("other", key.ID); err != nil {
		t.Fatal(err)
	}
	if _, ok := service.CanvasAPIKeyUser(token); !ok {
		t.Fatal("another account revoked the key")
	}
	if err := service.RevokeCanvasAPIKey(admin.ID, key.ID); err != nil {
		t.Fatal(err)
	}
	if _, ok := service.CanvasAPIKeyUser(token); ok {
		t.Fatal("revoked key accepted")
	}
}

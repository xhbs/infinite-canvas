package service

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

const CanvasAPIKeyPrefix = "ic_"

func accessTokenHash(token string) string {
	hash := sha256.Sum256([]byte(token))
	return hex.EncodeToString(hash[:])
}

func CreateCanvasAPIKey(userID, name string) (model.CanvasAPIKey, string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 80 {
		return model.CanvasAPIKey{}, "", safeMessageError{message: "密钥名称需为 1 到 80 个字符"}
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return model.CanvasAPIKey{}, "", err
	}
	token := CanvasAPIKeyPrefix + base64.RawURLEncoding.EncodeToString(secret)
	key := model.CanvasAPIKey{ID: newID("key"), UserID: userID, Name: name, TokenHash: accessTokenHash(token), CreatedAt: time.Now().UTC()}
	if err := repository.CreateCanvasAPIKey(key); err != nil {
		return model.CanvasAPIKey{}, "", err
	}
	return key, token, nil
}

func ListCanvasAPIKeys(userID string) ([]model.CanvasAPIKey, error) {
	return repository.ListCanvasAPIKeys(userID)
}

func RevokeCanvasAPIKey(userID, id string) error {
	return repository.RevokeCanvasAPIKey(userID, id)
}

func CanvasAPIKeyUser(token string) (model.AuthUser, bool) {
	if !strings.HasPrefix(token, CanvasAPIKeyPrefix) || len(token) != len(CanvasAPIKeyPrefix)+base64.RawURLEncoding.EncodedLen(32) {
		return model.AuthUser{}, false
	}
	return canvasAPIKeyUserByHash(accessTokenHash(token))
}

func canvasAPIKeyUserByHash(hash string) (model.AuthUser, bool) {
	user, ok, err := repository.CanvasAPIKeyOwner(hash)
	if err != nil || !ok || user.Status == model.UserStatusBan || user.Role == model.UserRoleGuest {
		return model.AuthUser{}, false
	}
	return model.PublicUser(user), true
}

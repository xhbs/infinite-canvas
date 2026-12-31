package middleware

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/tigerowo/infinite-canvas/handler"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/service"
)

func AdminAuth(c *gin.Context) {
	user, ok := jwtAuthUser(c)
	if !ok || user.Role != model.UserRoleAdmin {
		handler.FailWithStatus(c.Writer, http.StatusUnauthorized, "未登录或权限不足")
		c.Abort()
		return
	}
	c.Request = c.Request.WithContext(service.WithUser(c.Request.Context(), user))
	c.Next()
}

func UserAuth(c *gin.Context) {
	requireUser(c, authUser)
}

// 管理密钥必须使用网页登录会话，程序凭据不能签发新凭据。
func SessionAuth(c *gin.Context) {
	requireUser(c, jwtAuthUser)
}

func CanvasAuth(c *gin.Context) {
	if strings.HasPrefix(c.GetHeader("Authorization"), "Bearer "+service.CanvasAPIKeyPrefix) {
		CanvasKeyAuth(c)
		return
	}
	UserAuth(c)
}

func CanvasKeyAuth(c *gin.Context) {
	requireUser(c, func(c *gin.Context) (model.AuthUser, bool) {
		token, ok := strings.CutPrefix(c.GetHeader("Authorization"), "Bearer ")
		if !ok {
			return model.AuthUser{}, false
		}
		return service.CanvasAPIKeyUser(token)
	})
}

func requireUser(c *gin.Context, authenticate func(*gin.Context) (model.AuthUser, bool)) {
	user, ok := authenticate(c)
	if !ok || user.Role == model.UserRoleGuest {
		handler.FailWithStatus(c.Writer, http.StatusUnauthorized, "未登录或权限不足")
		c.Abort()
		return
	}
	c.Request = c.Request.WithContext(service.WithUser(c.Request.Context(), user))
	c.Next()
}

func OptionalAuth(c *gin.Context) {
	if user, ok := jwtAuthUser(c); ok {
		c.Request = c.Request.WithContext(service.WithUser(c.Request.Context(), user))
	}
	c.Next()
}

func NotFoundJSON(c *gin.Context) {
	c.JSON(http.StatusNotFound, gin.H{"code": 1, "data": nil, "msg": "接口不存在"})
}

func authUser(c *gin.Context) (model.AuthUser, bool) {
	token := service.AuthTokenFromRequest(c.Request)
	if strings.TrimSpace(token) == "" {
		return model.AuthUser{}, false
	}
	if user, ok := service.CurrentAuthUser(token); ok {
		return user, true
	}
	return service.CanvasAPIOperator(token)
}

func jwtAuthUser(c *gin.Context) (model.AuthUser, bool) {
	token := service.AuthTokenFromRequest(c.Request)
	if strings.TrimSpace(token) == "" {
		return model.AuthUser{}, false
	}
	return service.CurrentAuthUser(token)
}

package middleware

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
)

func CORS(c *gin.Context) {
	origin := strings.TrimSpace(c.GetHeader("Origin"))
	if origin != "" && sameOrigin(c, origin) {
		c.Header("Access-Control-Allow-Origin", origin)
		c.Header("Access-Control-Allow-Credentials", "true")
		c.Header("Vary", "Origin")
	}

	if c.Request.Method != http.MethodOptions {
		c.Next()
		return
	}

	c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
	allowHeaders := strings.TrimSpace(c.GetHeader("Access-Control-Request-Headers"))
	if allowHeaders == "" {
		allowHeaders = "Authorization, Content-Type"
	}
	c.Header("Access-Control-Allow-Headers", allowHeaders)
	c.Header("Access-Control-Max-Age", "600")
	c.AbortWithStatus(http.StatusNoContent)
}

func sameOrigin(c *gin.Context, origin string) bool {
	parsedOrigin, err := url.Parse(origin)
	if err != nil || parsedOrigin.Host == "" || parsedOrigin.Path != "" || parsedOrigin.RawQuery != "" || parsedOrigin.Fragment != "" {
		return false
	}
	if parsedOrigin.Scheme != "http" && parsedOrigin.Scheme != "https" {
		return false
	}

	forwardedProto := firstForwardedValue(c.GetHeader("X-Forwarded-Proto"))
	if forwardedProto == "" {
		forwardedProto = "http"
		if c.Request.TLS != nil {
			forwardedProto = "https"
		}
	}
	forwardedHost := firstForwardedValue(c.GetHeader("X-Forwarded-Host"))
	if forwardedHost == "" {
		forwardedHost = c.Request.Host
	}
	return strings.EqualFold(parsedOrigin.Scheme, forwardedProto) && strings.EqualFold(parsedOrigin.Host, forwardedHost)
}

func firstForwardedValue(value string) string {
	if index := strings.IndexByte(value, ','); index >= 0 {
		value = value[:index]
	}
	return strings.TrimSpace(value)
}

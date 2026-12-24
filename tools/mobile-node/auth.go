package main

import (
	"crypto/subtle"
	"net"
	"net/http"
	"strings"
)

func safeEqualStr(a, b string) bool {
	if len(a) == 0 || len(b) == 0 {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

func extractBearerHeader(r *http.Request) string {
	if r == nil {
		return ""
	}
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	return ""
}

func extractRequestToken(r *http.Request) string {
	if r == nil {
		return ""
	}
	if v := strings.TrimSpace(r.Header.Get("x-secret-key")); v != "" {
		return v
	}
	if v := strings.TrimSpace(r.Header.Get("x-peer-token")); v != "" {
		return v
	}
	if v := extractBearerHeader(r); v != "" {
		return v
	}
	if r.URL != nil {
		q := r.URL.Query()
		if v := strings.TrimSpace(q.Get("secret-key")); v != "" {
			return v
		}
		if v := strings.TrimSpace(q.Get("secret_key")); v != "" {
			return v
		}
	}
	return ""
}

func isLoopbackHost(rawHost string) bool {
	h := strings.TrimSpace(rawHost)
	h = strings.TrimPrefix(strings.TrimSuffix(h, "]"), "[")
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

func isLoopbackRemote(r *http.Request) bool {
	if r == nil {
		return false
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		host = strings.TrimSpace(r.RemoteAddr)
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func authorizeRequest(r *http.Request, secretKey string) bool {
	return authorizeRequestWithOAuth(r, secretKey, nil)
}

func authorizeRequestWithOAuth(r *http.Request, secretKey string, oauth *oauthStore) bool {
	if strings.TrimSpace(secretKey) == "" {
		return isLoopbackRemote(r)
	}
	if safeEqualStr(extractRequestToken(r), secretKey) {
		return true
	}
	if oauth != nil {
		if bearer := extractBearerHeader(r); bearer != "" && oauth.verifyAccessToken(bearer, secretKey) {
			return true
		}
	}
	return false
}

func normalizePermission(raw string) string {
	clean := strings.ToLower(strings.TrimSpace(raw))
	switch clean {
	case "readonly", "read_only", "read-only", "read", "ro":
		return "readonly"
	default:
		return "readwrite"
	}
}

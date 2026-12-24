package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	oauthMaxClients      = 256
	oauthMaxCodes        = 256
	oauthMaxTokens       = 1024
	oauthCodeTTL         = 5 * time.Minute
	oauthAccessTTL       = 30 * 24 * time.Hour
	oauthRefreshTTL      = 90 * 24 * time.Hour
	oauthRegisterWindow  = time.Minute
	oauthMaxRegPerWindow = 60
	oauthMaxBodyBytes    = 32 * 1024
	oauthDefaultScope    = "local.read local.control"
)

var (
	oauthPKCERe     = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	oauthVerifierRe = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)
	oauthHostCharRe = regexp.MustCompile(`^[A-Za-z0-9.\-:\[\]]+$`)
)

type oauthClient struct {
	clientID     string
	clientName   string
	redirectURIs []string
	createdAt    time.Time
}

type oauthCodeRecord struct {
	clientID       string
	redirectURI    string
	codeChallenge  string
	scope          string
	secretDigest   string
	expiresAt      time.Time
}

type oauthTokenRecord struct {
	clientID      string
	scope         string
	secretDigest  string
	pairedTokenID string
	expiresAt     time.Time
}

type oauthStore struct {
	mu             sync.Mutex
	clients        map[string]oauthClient
	clientOrder    []string
	codes          map[string]oauthCodeRecord
	accessTokens   map[string]oauthTokenRecord
	refreshTokens  map[string]oauthTokenRecord
	regWindowStart time.Time
	regCount       int
}

func newOAuthStore() *oauthStore {
	return &oauthStore{
		clients:       make(map[string]oauthClient),
		codes:         make(map[string]oauthCodeRecord),
		accessTokens:  make(map[string]oauthTokenRecord),
		refreshTokens: make(map[string]oauthTokenRecord),
	}
}

func oauthSecretDigest(secretKey string) string {
	trimmed := strings.TrimSpace(secretKey)
	if trimmed == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("lmcp-mobile-oauth-v1:" + trimmed))
	return hex.EncodeToString(sum[:])
}

func randomOAuthToken(prefix string, nBytes int) (string, error) {
	buf := make([]byte, nBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return prefix + base64.RawURLEncoding.EncodeToString(buf), nil
}

func sanitizeForwardedHost(raw string) string {
	first := strings.TrimSpace(strings.Split(raw, ",")[0])
	if first == "" || len(first) > 253 {
		return ""
	}
	if !oauthHostCharRe.MatchString(first) {
		return ""
	}
	if strings.HasPrefix(first, "[") {
		h, p, err := net.SplitHostPort(first)
		if err == nil {
			if net.ParseIP(h) == nil || p == "" {
				return ""
			}
			return first
		}
		inner := strings.TrimPrefix(strings.TrimSuffix(first, "]"), "[")
		if net.ParseIP(inner) == nil {
			return ""
		}
		return first
	}
	if strings.Count(first, ":") > 1 {
		if net.ParseIP(first) == nil {
			return ""
		}
		return "[" + first + "]"
	}
	if strings.Contains(first, ":") {
		h, p, err := net.SplitHostPort(first)
		if err != nil || h == "" || p == "" {
			return ""
		}
		for _, ch := range p {
			if ch < '0' || ch > '9' {
				return ""
			}
		}
	}
	return first
}

func publicOrigin(r *http.Request) string {
	if r == nil {
		return "http://127.0.0.1"
	}
	proto := "http"
	if r.TLS != nil {
		proto = "https"
	}
	if fp := strings.ToLower(strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0])); fp == "https" || fp == "http" {
		proto = fp
	}
	host := sanitizeForwardedHost(r.Header.Get("X-Forwarded-Host"))
	if host == "" {
		host = sanitizeForwardedHost(r.Host)
	}
	if host == "" {
		host = "127.0.0.1"
	}
	return proto + "://" + host
}

func validateRedirectURI(raw string) bool {
	if raw == "" || strings.TrimSpace(raw) != raw || strings.Contains(raw, "#") {
		return false
	}
	for _, ch := range raw {
		if ch < 0x20 || ch == 0x7f {
			return false
		}
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Host == "" || u.User != nil || u.Fragment != "" {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	hostname := strings.ToLower(u.Hostname())
	if hostname == "" {
		return false
	}
	if scheme == "https" {
		return true
	}
	if scheme == "http" {
		return hostname == "localhost" || hostname == "127.0.0.1" || hostname == "::1"
	}
	return false
}

func normalizeOAuthScope(raw string) string {
	fields := strings.Fields(strings.TrimSpace(raw))
	if len(fields) == 0 {
		return oauthDefaultScope
	}
	hasRead := false
	hasControl := false
	for _, f := range fields {
		switch f {
		case "local.read":
			hasRead = true
		case "local.control":
			hasControl = true
		}
	}
	var out []string
	if hasRead {
		out = append(out, "local.read")
	}
	if hasControl {
		out = append(out, "local.control")
	}
	if len(out) == 0 {
		return oauthDefaultScope
	}
	return strings.Join(out, " ")
}

func verifyPKCE(verifier, challenge string) bool {
	if !oauthVerifierRe.MatchString(verifier) || !oauthPKCERe.MatchString(challenge) {
		return false
	}
	sum := sha256.Sum256([]byte(verifier))
	computed := base64.RawURLEncoding.EncodeToString(sum[:])
	return safeEqualStr(computed, challenge)
}

func (o *oauthStore) allowRegistrationLocked(now time.Time) bool {
	if o.regWindowStart.IsZero() || now.Before(o.regWindowStart) || now.Sub(o.regWindowStart) >= oauthRegisterWindow {
		o.regWindowStart = now
		o.regCount = 0
	}
	if o.regCount >= oauthMaxRegPerWindow {
		return false
	}
	o.regCount++
	return true
}

func (o *oauthStore) pruneCodesLocked(now time.Time) {
	for k, v := range o.codes {
		if !v.expiresAt.After(now) {
			delete(o.codes, k)
		}
	}
	for len(o.codes) >= oauthMaxCodes {
		var oldestKey string
		var oldestExp time.Time
		for k, v := range o.codes {
			if oldestKey == "" || v.expiresAt.Before(oldestExp) {
				oldestKey = k
				oldestExp = v.expiresAt
			}
		}
		if oldestKey == "" {
			break
		}
		delete(o.codes, oldestKey)
	}
}

func pruneTokenMapLocked(m map[string]oauthTokenRecord, maxSize int, now time.Time) {
	for k, v := range m {
		if !v.expiresAt.After(now) {
			delete(m, k)
		}
	}
	for len(m) >= maxSize {
		var oldestKey string
		var oldestExp time.Time
		for k, v := range m {
			if oldestKey == "" || v.expiresAt.Before(oldestExp) {
				oldestKey = k
				oldestExp = v.expiresAt
			}
		}
		if oldestKey == "" {
			break
		}
		delete(m, oldestKey)
	}
}

func (o *oauthStore) registerClient(name string, redirectURIs []string) (oauthClient, int, string) {
	o.mu.Lock()
	defer o.mu.Unlock()

	now := time.Now()
	if !o.allowRegistrationLocked(now) {
		return oauthClient{}, http.StatusTooManyRequests, "temporarily_unavailable"
	}
	for len(o.clients) >= oauthMaxClients {
		if len(o.clientOrder) == 0 {
			break
		}
		evictID := o.clientOrder[0]
		o.clientOrder = o.clientOrder[1:]
		delete(o.clients, evictID)
	}
	cid, err := randomOAuthToken("lmcp_m_", 12)
	if err != nil {
		return oauthClient{}, http.StatusInternalServerError, "server_error"
	}
	cleanName := strings.TrimSpace(name)
	if cleanName == "" {
		cleanName = "MCP Client"
	}
	if len([]rune(cleanName)) > 80 {
		cleanName = string([]rune(cleanName)[:80])
	}
	client := oauthClient{
		clientID:     cid,
		clientName:   cleanName,
		redirectURIs: append([]string(nil), redirectURIs...),
		createdAt:    now,
	}
	o.clients[cid] = client
	o.clientOrder = append(o.clientOrder, cid)
	return client, http.StatusCreated, ""
}

func (o *oauthStore) lookupClient(clientID, redirectURI string) (oauthClient, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	client, ok := o.clients[clientID]
	if !ok || redirectURI == "" {
		return oauthClient{}, false
	}
	for _, u := range client.redirectURIs {
		if u == redirectURI {
			return client, true
		}
	}
	return oauthClient{}, false
}

func (o *oauthStore) issueCode(clientID, redirectURI, codeChallenge, scope, secretKey string) (string, bool) {
	digest := oauthSecretDigest(secretKey)
	if digest == "" {
		return "", false
	}
	code, err := randomOAuthToken("lmcp_ac_", 24)
	if err != nil {
		return "", false
	}
	now := time.Now()
	o.mu.Lock()
	defer o.mu.Unlock()
	o.pruneCodesLocked(now)
	o.codes[code] = oauthCodeRecord{
		clientID:      clientID,
		redirectURI:   redirectURI,
		codeChallenge: codeChallenge,
		scope:         scope,
		secretDigest:  digest,
		expiresAt:     now.Add(oauthCodeTTL),
	}
	return code, true
}

func (o *oauthStore) consumeCode(code string) (oauthCodeRecord, bool) {
	if code == "" {
		return oauthCodeRecord{}, false
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	rec, ok := o.codes[code]
	if !ok {
		return oauthCodeRecord{}, false
	}
	// Single-use: always delete on first lookup attempt.
	delete(o.codes, code)
	if !rec.expiresAt.After(time.Now()) {
		return oauthCodeRecord{}, false
	}
	return rec, true
}

func (o *oauthStore) issueTokenPair(clientID, scope, secretKey string) (accessTok, refreshTok string, ok bool) {
	digest := oauthSecretDigest(secretKey)
	if digest == "" {
		return "", "", false
	}
	aTok, err := randomOAuthToken("lmcp_at_", 24)
	if err != nil {
		return "", "", false
	}
	rTok, err := randomOAuthToken("lmcp_rt_", 24)
	if err != nil {
		return "", "", false
	}
	now := time.Now()
	o.mu.Lock()
	defer o.mu.Unlock()
	pruneTokenMapLocked(o.accessTokens, oauthMaxTokens, now)
	pruneTokenMapLocked(o.refreshTokens, oauthMaxTokens, now)
	o.accessTokens[aTok] = oauthTokenRecord{
		clientID:      clientID,
		scope:         scope,
		secretDigest:  digest,
		pairedTokenID: rTok,
		expiresAt:     now.Add(oauthAccessTTL),
	}
	o.refreshTokens[rTok] = oauthTokenRecord{
		clientID:      clientID,
		scope:         scope,
		secretDigest:  digest,
		pairedTokenID: aTok,
		expiresAt:     now.Add(oauthRefreshTTL),
	}
	return aTok, rTok, true
}

func (o *oauthStore) rotateRefreshToken(refreshTok, clientID, secretKey string) (nextAccess, nextRefresh, scope string, ok bool) {
	digest := oauthSecretDigest(secretKey)
	if digest == "" || refreshTok == "" {
		return "", "", "", false
	}
	o.mu.Lock()
	rec, exists := o.refreshTokens[refreshTok]
	if !exists {
		o.mu.Unlock()
		return "", "", "", false
	}
	now := time.Now()
	if !rec.expiresAt.After(now) || !safeEqualStr(rec.secretDigest, digest) {
		delete(o.refreshTokens, refreshTok)
		if rec.pairedTokenID != "" {
			delete(o.accessTokens, rec.pairedTokenID)
		}
		o.mu.Unlock()
		return "", "", "", false
	}
	if clientID != "" && rec.clientID != "" && clientID != rec.clientID {
		o.mu.Unlock()
		return "", "", "", false
	}
	// Rotate: revoke old refresh token and its paired access token.
	delete(o.refreshTokens, refreshTok)
	if rec.pairedTokenID != "" {
		delete(o.accessTokens, rec.pairedTokenID)
	}
	o.mu.Unlock()

	aTok, rTok, issued := o.issueTokenPair(rec.clientID, rec.scope, secretKey)
	if !issued {
		return "", "", "", false
	}
	return aTok, rTok, rec.scope, true
}

func (o *oauthStore) verifyAccessToken(token, secretKey string) bool {
	digest := oauthSecretDigest(secretKey)
	if digest == "" || token == "" {
		return false
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	rec, ok := o.accessTokens[token]
	if !ok {
		return false
	}
	if !rec.expiresAt.After(time.Now()) || !safeEqualStr(rec.secretDigest, digest) {
		delete(o.accessTokens, token)
		return false
	}
	return true
}

func (s *nodeServer) ensureOAuth() *oauthStore {
	s.oauthMu.Lock()
	defer s.oauthMu.Unlock()
	if s.oauth == nil {
		s.oauth = newOAuthStore()
	}
	return s.oauth
}

func (s *nodeServer) handleOAuthProtectedResource(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method_not_allowed"})
		return
	}
	origin := publicOrigin(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"resource":                 origin + "/mcp",
		"authorization_servers":    []string{origin},
		"scopes_supported":         []string{"local.read", "local.control"},
		"bearer_methods_supported": []string{"header"},
	})
}

func (s *nodeServer) handleOAuthMetadata(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method_not_allowed"})
		return
	}
	origin := publicOrigin(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"issuer":                                        origin,
		"authorization_response_iss_parameter_supported": true,
		"authorization_endpoint":                        origin + "/oauth/authorize",
		"token_endpoint":                                origin + "/oauth/token",
		"registration_endpoint":                         origin + "/oauth/register",
		"response_types_supported":                      []string{"code"},
		"grant_types_supported":                         []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":              []string{"S256"},
		"token_endpoint_auth_methods_supported":         []string{"none"},
		"scopes_supported":                              []string{"local.read", "local.control"},
	})
}

func (s *nodeServer) handleOAuthRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method_not_allowed"})
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, oauthMaxBodyBytes+1))
	if err != nil || len(raw) > oauthMaxBodyBytes {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
		return
	}
	var payload struct {
		ClientName   string   `json:"client_name"`
		RedirectURIs []string `json:"redirect_uris"`
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_client_metadata", "error_description": "redirect_uris is required."})
		return
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
		return
	}
	if len(payload.RedirectURIs) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_client_metadata", "error_description": "redirect_uris is required."})
		return
	}
	seen := make(map[string]struct{}, len(payload.RedirectURIs))
	deduped := make([]string, 0, len(payload.RedirectURIs))
	for _, uri := range payload.RedirectURIs {
		if !validateRedirectURI(uri) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_redirect_uri"})
			return
		}
		if _, dup := seen[uri]; dup {
			continue
		}
		seen[uri] = struct{}{}
		deduped = append(deduped, uri)
	}
	client, code, errCode := s.ensureOAuth().registerClient(payload.ClientName, deduped)
	if errCode != "" {
		if code == http.StatusTooManyRequests {
			w.Header().Set("Retry-After", "60")
		}
		writeJSON(w, code, map[string]any{"error": errCode})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"client_id":                  client.clientID,
		"client_name":                client.clientName,
		"redirect_uris":              client.redirectURIs,
		"token_endpoint_auth_method": "none",
	})
}

func writeAuthorizeHTML(w http.ResponseWriter, status int, htmlBody string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(htmlBody))
}

func renderOAuthAuthorizePage(serverName, clientName, redirectHost, scope, errText string, hidden map[string]string, disabled bool) string {
	var fields strings.Builder
	for _, key := range []string{"client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope"} {
		val := hidden[key]
		fields.WriteString(`<input type="hidden" name="`)
		fields.WriteString(html.EscapeString(key))
		fields.WriteString(`" value="`)
		fields.WriteString(html.EscapeString(val))
		fields.WriteString(`" />`)
	}
	errBlock := ""
	if errText != "" {
		errBlock = `<div class="err" role="alert">` + html.EscapeString(errText) + `</div>`
	}
	btnDisabled := ""
	if disabled {
		btnDisabled = ` disabled`
	}
	return fmt.Sprintf(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Authorize %s</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #111110; color: #f5f4f1; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 16px; box-sizing: border-box; }
  .card { width: 100%%; max-width: 400px; background: #1a1a18; border: 1px solid #2e2e2a; border-radius: 4px; padding: 24px; box-sizing: border-box; }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; color: #f5f4f1; }
  p { margin: 0 0 16px; font-size: 13px; line-height: 1.5; color: #a9a79f; }
  .meta { background: #141412; border: 1px solid #2a2a26; border-radius: 3px; padding: 10px 12px; margin-bottom: 16px; font-size: 13px; color: #d6d3cb; word-break: break-word; }
  .meta div + div { margin-top: 6px; }
  label { display: block; font-size: 13px; color: #c7c4bc; margin-bottom: 6px; }
  input[type="password"] { width: 100%%; box-sizing: border-box; height: 38px; padding: 0 10px; background: #111110; border: 1px solid #3a3a35; border-radius: 3px; color: #f5f4f1; font-size: 14px; margin-bottom: 16px; }
  input[type="password"]:focus { outline: none; border-color: #dfb053; }
  .err { margin-bottom: 14px; padding: 8px 10px; border-left: 3px solid #e55353; background: rgba(229,83,83,0.12); color: #ff8e8e; font-size: 13px; border-radius: 2px; }
  .actions { display: flex; gap: 10px; }
  button { flex: 1; height: 38px; border-radius: 3px; font-size: 14px; font-weight: 600; cursor: pointer; border: 1px solid #3a3a35; background: #22221f; color: #f5f4f1; }
  button.primary { background: #dfb053; border-color: #dfb053; color: #16130d; }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
</style>
</head>
<body>
  <main class="card">
    <h1>Authorize %s</h1>
    <p>Enter the node access key on this Android device to grant access.</p>
    <div class="meta">
      <div><strong>Client:</strong> %s</div>
      <div><strong>Redirect:</strong> %s</div>
      <div><strong>Scope:</strong> %s</div>
    </div>
    %s
    <form method="post" action="/oauth/authorize" autocomplete="off">
      %s
      <label for="secret_key">Access Key</label>
      <input id="secret_key" name="secret_key" type="password" required autocomplete="off"%s />
      <div class="actions">
        <button type="submit" name="approve" value="0">Deny</button>
        <button type="submit" name="approve" value="1" class="primary"%s>Approve</button>
      </div>
    </form>
  </main>
</body>
</html>`,
		html.EscapeString(serverName),
		html.EscapeString(serverName),
		html.EscapeString(clientName),
		html.EscapeString(redirectHost),
		html.EscapeString(scope),
		errBlock,
		fields.String(),
		btnDisabled,
		btnDisabled,
	)
}

func (s *nodeServer) handleOAuthAuthorize(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method_not_allowed"})
		return
	}
	var params url.Values
	if r.Method == http.MethodPost {
		raw, err := io.ReadAll(io.LimitReader(r.Body, oauthMaxBodyBytes+1))
		if err != nil || len(raw) > oauthMaxBodyBytes {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
			return
		}
		parsed, err := url.ParseQuery(string(raw))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
			return
		}
		params = parsed
	} else {
		params = r.URL.Query()
	}

	clientID := params.Get("client_id")
	redirectURI := params.Get("redirect_uri")
	state := params.Get("state")
	responseType := strings.TrimSpace(params.Get("response_type"))
	codeChallenge := params.Get("code_challenge")
	codeChallengeMethod := params.Get("code_challenge_method")
	if codeChallengeMethod == "" {
		codeChallengeMethod = "S256"
	}
	scope := normalizeOAuthScope(params.Get("scope"))

	if responseType != "" && responseType != "code" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "unsupported_response_type"})
		return
	}

	client, ok := s.ensureOAuth().lookupClient(clientID, redirectURI)
	if !ok || !validateRedirectURI(redirectURI) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_client", "error_description": "Unknown client_id or redirect_uri."})
		return
	}
	if !oauthPKCERe.MatchString(codeChallenge) || codeChallengeMethod != "S256" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request", "error_description": "PKCE S256 code_challenge is required."})
		return
	}

	serverName := strings.TrimSpace(s.deviceName)
	if serverName == "" {
		serverName = "LocalMCP"
	}
	redirectHost := redirectURI
	if u, err := url.Parse(redirectURI); err == nil && u.Host != "" {
		redirectHost = u.Host
	}
	hidden := map[string]string{
		"client_id":             clientID,
		"redirect_uri":          redirectURI,
		"state":                 state,
		"code_challenge":        codeChallenge,
		"code_challenge_method": "S256",
		"scope":                 scope,
	}

	// Fail-closed: refuse OAuth token issuance when no node secret key is configured.
	if strings.TrimSpace(s.secretKey) == "" {
		accept := strings.ToLower(r.Header.Get("Accept"))
		if strings.Contains(accept, "application/json") && !strings.Contains(accept, "text/html") {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "access_denied", "error_description": "Node access key is not configured."})
			return
		}
		writeAuthorizeHTML(w, http.StatusForbidden, renderOAuthAuthorizePage(
			serverName, client.clientName, redirectHost, scope,
			"Node access key is not configured. OAuth authorization is disabled in loopback-only mode.",
			hidden, true,
		))
		return
	}

	if r.Method == http.MethodPost {
		approve := params.Get("approve")
		if approve == "0" {
			dest, _ := url.Parse(redirectURI)
			q := dest.Query()
			q.Set("error", "access_denied")
			q.Set("iss", publicOrigin(r))
			if state != "" {
				q.Set("state", state)
			}
			dest.RawQuery = q.Encode()
			w.Header().Set("Location", dest.String())
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			w.WriteHeader(http.StatusFound)
			return
		}

		provided := strings.TrimSpace(params.Get("secret_key"))
		if provided == "" {
			provided = strings.TrimSpace(params.Get("pin"))
		}
		if !safeEqualStr(provided, s.secretKey) {
			accept := strings.ToLower(r.Header.Get("Accept"))
			if strings.Contains(accept, "application/json") && !strings.Contains(accept, "text/html") {
				writeJSON(w, http.StatusForbidden, map[string]any{"error": "access_denied", "error_description": "Invalid access key."})
				return
			}
			writeAuthorizeHTML(w, http.StatusForbidden, renderOAuthAuthorizePage(
				serverName, client.clientName, redirectHost, scope,
				"Invalid access key.", hidden, false,
			))
			return
		}

		code, issued := s.ensureOAuth().issueCode(clientID, redirectURI, codeChallenge, scope, s.secretKey)
		if !issued {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "server_error"})
			return
		}
		dest, _ := url.Parse(redirectURI)
		q := dest.Query()
		q.Set("code", code)
		q.Set("iss", publicOrigin(r))
		if state != "" {
			q.Set("state", state)
		}
		dest.RawQuery = q.Encode()
		w.Header().Set("Location", dest.String())
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.WriteHeader(http.StatusFound)
		return
	}

	writeAuthorizeHTML(w, http.StatusOK, renderOAuthAuthorizePage(
		serverName, client.clientName, redirectHost, scope, "", hidden, false,
	))
}

func (s *nodeServer) handleOAuthToken(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method_not_allowed"})
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, oauthMaxBodyBytes+1))
	if err != nil || len(raw) > oauthMaxBodyBytes {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
		return
	}
	params := url.Values{}
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	if strings.Contains(ct, "application/json") {
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
			return
		}
		for k, v := range m {
			if str, ok := v.(string); ok {
				params.Set(k, str)
			}
		}
	} else {
		parsed, err := url.ParseQuery(string(raw))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request"})
			return
		}
		params = parsed
	}

	if strings.TrimSpace(s.secretKey) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant", "error_description": "Node access key is not configured."})
		return
	}

	grantType := params.Get("grant_type")
	clientID := params.Get("client_id")
	expiresIn := int(oauthAccessTTL / time.Second)

	switch grantType {
	case "refresh_token":
		refreshToken := params.Get("refresh_token")
		nextAccess, nextRefresh, scope, ok := s.ensureOAuth().rotateRefreshToken(refreshToken, clientID, s.secretKey)
		if !ok {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant", "error_description": "Invalid or expired refresh_token."})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"access_token":  nextAccess,
			"refresh_token": nextRefresh,
			"token_type":    "Bearer",
			"expires_in":    expiresIn,
			"scope":         scope,
		})
	case "authorization_code":
		code := params.Get("code")
		redirectURI := params.Get("redirect_uri")
		codeVerifier := params.Get("code_verifier")
		rec, ok := s.ensureOAuth().consumeCode(code)
		if !ok || !safeEqualStr(rec.secretDigest, oauthSecretDigest(s.secretKey)) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant", "error_description": "Code expired or invalid."})
			return
		}
		if rec.clientID != clientID || rec.redirectURI != redirectURI {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant", "error_description": "Client or redirect_uri mismatch."})
			return
		}
		if !verifyPKCE(codeVerifier, rec.codeChallenge) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant", "error_description": "PKCE verification failed."})
			return
		}
		accessTok, refreshTok, issued := s.ensureOAuth().issueTokenPair(clientID, rec.scope, s.secretKey)
		if !issued {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "server_error"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"access_token":  accessTok,
			"refresh_token": refreshTok,
			"token_type":    "Bearer",
			"expires_in":    expiresIn,
			"scope":         rec.scope,
		})
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "unsupported_grant_type"})
	}
}

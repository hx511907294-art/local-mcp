package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestNormalizeDNSAddrAndPublicIPv4(t *testing.T) {
	if got := normalizeDNSAddr("223.5.5.5"); got != "223.5.5.5:53" {
		t.Fatalf("expected 223.5.5.5:53, got %q", got)
	}
	if got := normalizeDNSAddr("[2001:4860:4860::8888]:53"); got != "[2001:4860:4860::8888]:53" {
		t.Fatalf("unexpected IPv6 DNS: %q", got)
	}
	if isPublicIPv4("100.64.1.2") || isPublicIPv4("198.18.0.10") || isPublicIPv4("192.168.1.1") {
		t.Fatalf("private/CGNAT/FakeIP must not be treated as public IPv4")
	}
	if !isPublicIPv4("198.41.192.7") {
		t.Fatalf("expected Cloudflare edge IP to be public IPv4")
	}
}

func TestWriteCloudflareQuickFiles(t *testing.T) {
	dir := t.TempDir()
	cfgPath, err := writeCloudflareQuickFiles(dir, quickTunnelCredentials{
		ID:         "tun-123",
		Hostname:   "demo.trycloudflare.com",
		AccountTag: "acc-1",
		Secret:     "sec-1",
	}, 8790)
	if err != nil {
		t.Fatalf("writeCloudflareQuickFiles failed: %v", err)
	}
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatalf("read cfg failed: %v", err)
	}
	text := string(raw)
	for _, want := range []string{"protocol: http2", "hostname: demo.trycloudflare.com", "http://127.0.0.1:8790"} {
		if !strings.Contains(text, want) {
			t.Fatalf("config missing %q: %s", want, text)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "cf-quick-creds.json")); err != nil {
		t.Fatalf("missing creds file: %v", err)
	}
}

func TestMCPServerAuthAndReadonlyBridgeForward(t *testing.T) {
	var seenAction string
	var seenTok string
	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenTok = r.Header.Get("X-Bridge-Token")
		if r.URL.Path == "/health" {
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "accessibility": true})
			return
		}
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		seenAction, _ = req["action"].(string)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "action": seenAction})
	}))
	defer bridge.Close()

	srv := &nodeServer{
		deviceID:   "and_23456789abcd",
		deviceName: "Test Phone",
		secretKey:  "top-secret",
		permission: "readonly",
		rpc:        newRPCClient(bridge.URL, "bridge-tok"),
		tunnels:    newTunnelManager(context.Background(), newEventEmitter(&bytes.Buffer{}), 0, t.TempDir(), "", "and_23456789abcd"),
	}
	ts := httptest.NewServer(srv.handler())
	defer ts.Close()

	// Unauthorized MCP rejected
	unauthResp, err := http.Post(ts.URL+"/mcp", "application/json", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	if err != nil {
		t.Fatal(err)
	}
	unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", unauthResp.StatusCode)
	}

	callMCP := func(body string) map[string]any {
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/mcp", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer top-secret")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	// Readonly call succeeds and forwards X-Bridge-Token
	okOut := callMCP(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"phone_status","arguments":{}}}`)
	res := okOut["result"].(map[string]any)
	if res["isError"] == true {
		t.Fatalf("expected phone_status success, got %v", res)
	}
	if seenAction != "status" || seenTok != "bridge-tok" {
		t.Fatalf("unexpected bridge call: action=%q tok=%q", seenAction, seenTok)
	}

	// Mutating call blocked in readonly mode
	blockedOut := callMCP(`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"phone_click","arguments":{"x":1,"y":2}}}`)
	bRes := blockedOut["result"].(map[string]any)
	if bRes["isError"] != true {
		t.Fatalf("expected phone_click blocked in readonly mode, got %v", bRes)
	}
}

func TestTOFUHostKeyCallbackPinsAndRejectsChanges(t *testing.T) {
	dir := t.TempDir()
	cb := buildTOFUHostKeyCallback(dir)

	pub1, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key1, err := ssh.NewPublicKey(pub1)
	if err != nil {
		t.Fatal(err)
	}
	pub2, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key2, err := ssh.NewPublicKey(pub2)
	if err != nil {
		t.Fatal(err)
	}

	if err := cb("proxy.tunnl.gg:22", nil, key1); err != nil {
		t.Fatalf("first TOFU connection should succeed: %v", err)
	}
	if err := cb("proxy.tunnl.gg:22", nil, key1); err != nil {
		t.Fatalf("matching pinned host key should succeed: %v", err)
	}
	if err := cb("proxy.tunnl.gg:22", nil, key2); err == nil {
		t.Fatalf("changed host key must be rejected")
	}
}

func TestLoopbackHostAndNonLoopbackFailClosedAuth(t *testing.T) {
	for _, host := range []string{"127.0.0.1", "::1", "[::1]", "localhost", "LOCALHOST"} {
		if !isLoopbackHost(host) {
			t.Fatalf("expected %q to be loopback", host)
		}
	}
	for _, host := range []string{"", "0.0.0.0", "::", "192.168.18.55", "10.0.0.1"} {
		if isLoopbackHost(host) {
			t.Fatalf("expected %q to be non-loopback", host)
		}
	}

	srv := &nodeServer{
		deviceID:   "and_23456789abcd",
		deviceName: "Test Phone",
		secretKey:  "lan-secret-123",
		permission: "readonly",
		tunnels:    newTunnelManager(context.Background(), newEventEmitter(&bytes.Buffer{}), 0, t.TempDir(), "", "and_23456789abcd"),
	}
	h := srv.handler()

	makeReq := func(method, target, remoteAddr, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, target, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		req.RemoteAddr = remoteAddr
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// Non-loopback without secret or with wrong secret is rejected (401).
	if code := makeReq(http.MethodPost, "/mcp", "192.168.18.20:54321", "").Code; code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for LAN /mcp without token, got %d", code)
	}
	if code := makeReq(http.MethodGet, "/api/peer/status", "192.168.18.20:54321", "wrong").Code; code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for LAN /api/peer/status with wrong token, got %d", code)
	}
	// Non-loopback control endpoint is ALWAYS forbidden (403), even with valid secret.
	if code := makeReq(http.MethodPost, "/api/node/tunnel", "192.168.18.20:54321", "lan-secret-123").Code; code != http.StatusForbidden {
		t.Fatalf("expected 403 for LAN /api/node/tunnel even with token, got %d", code)
	}
	// Non-loopback with valid secret succeeds on /api/peer/status and /mcp.
	if code := makeReq(http.MethodGet, "/api/peer/status", "192.168.18.20:54321", "lan-secret-123").Code; code != http.StatusOK {
		t.Fatalf("expected 200 for LAN /api/peer/status with valid token, got %d", code)
	}
	if code := makeReq(http.MethodPost, "/mcp", "192.168.18.20:54321", "lan-secret-123").Code; code != http.StatusOK {
		t.Fatalf("expected 200 for LAN /mcp with valid token, got %d", code)
	}
	// Empty secret fails closed for non-loopback requests.
	emptySrv := &nodeServer{
		deviceID:   "and_23456789abcd",
		deviceName: "Test Phone",
		secretKey:  "",
		permission: "readonly",
		tunnels:    newTunnelManager(context.Background(), newEventEmitter(&bytes.Buffer{}), 0, t.TempDir(), "", "and_23456789abcd"),
	}
	req := httptest.NewRequest(http.MethodGet, "/api/peer/status", nil)
	req.RemoteAddr = "192.168.18.20:54321"
	rec := httptest.NewRecorder()
	emptySrv.handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for non-loopback with empty secret, got %d", rec.Code)
	}
}

func TestScanOutputHandlesTSFunnelAuthURLConnectedAndReady(t *testing.T) {
	var out bytes.Buffer
	m := newTunnelManager(context.Background(), newEventEmitter(&out), 8790, t.TempDir(), "", "and_23456789abcd")
	m.mu.Lock()
	m.st = tunnelStatus{Mode: tunnelModeTSFunnel, State: "starting", LastError: "old transient error"}
	m.mu.Unlock()

	stream := strings.Join([]string{
		`{"event":"auth_url","url":"https://login.tailscale.com/a/abc123"}`,
		`{"event":"connected","fqdn":"phone.tailnet.ts.net"}`,
		`{"event":"ready","url":"https://phone.tailnet.ts.net","funnel":true}`,
	}, "\n")
	m.scanOutput(tunnelModeTSFunnel, strings.NewReader(stream), false)

	st := m.status()
	if st.State != "starting" {
		t.Fatalf("expected state starting before cert_ready, got %q", st.State)
	}
	if st.CertReady {
		t.Fatalf("expected certReady false before cert_ready")
	}
	if st.AuthURL != "" {
		t.Fatalf("expected authUrl cleared after connected/ready, got %q", st.AuthURL)
	}
	if st.LastError != "" {
		t.Fatalf("expected lastError cleared after auth_url/ready, got %q", st.LastError)
	}
	if st.PublicURL != "https://phone.tailnet.ts.net" {
		t.Fatalf("expected public URL populated from ready event, got %q", st.PublicURL)
	}

	preLines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(preLines) != 1 {
		t.Fatalf("expected only tunnel_auth_url emitted before cert_ready, got %d: %s", len(preLines), out.String())
	}

	m.scanOutput(tunnelModeTSFunnel, strings.NewReader(`{"event":"cert_ready","fqdn":"phone.tailnet.ts.net"}`+"\n"), false)
	st = m.status()
	if st.State != "connected" || !st.CertReady {
		t.Fatalf("expected connected and certReady=true after cert_ready, got state=%q certReady=%v", st.State, st.CertReady)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 emitted events after cert_ready, got %d: %s", len(lines), out.String())
	}
	var ev0, ev1 nodeEvent
	if err := json.Unmarshal([]byte(lines[0]), &ev0); err != nil {
		t.Fatal(err)
	}
	if ev0.Event != "tunnel_auth_url" || ev0.AuthURL != "https://login.tailscale.com/a/abc123" {
		t.Fatalf("unexpected auth event: %+v", ev0)
	}
	if err := json.Unmarshal([]byte(lines[1]), &ev1); err != nil {
		t.Fatal(err)
	}
	if ev1.Event != "tunnel_ready" || ev1.URL != "https://phone.tailnet.ts.net" {
		t.Fatalf("unexpected ready event: %+v", ev1)
	}
}

func TestTSFunnelCertErrorAndFatalError(t *testing.T) {
	var out bytes.Buffer
	m := newTunnelManager(context.Background(), newEventEmitter(&out), 8790, t.TempDir(), "", "and_23456789abcd")
	m.setTSAuthKey("super-secret-authkey")
	m.mu.Lock()
	m.st = tunnelStatus{Mode: tunnelModeTSFunnel, State: "starting"}
	m.mu.Unlock()

	stream := strings.Join([]string{
		`{"event":"ready","url":"https://phone.tailnet.ts.net","funnel":true}`,
		`{"event":"cert_error","fqdn":"phone.tailnet.ts.net","code":"cert_error","message":"ACME failed with super-secret-authkey Bearer abc.def.ghi"}`,
	}, "\n")
	m.scanOutput(tunnelModeTSFunnel, strings.NewReader(stream), false)
	st := m.status()
	if st.State != "error" || st.CertReady {
		t.Fatalf("expected error state and certReady=false after cert_error, got state=%q certReady=%v", st.State, st.CertReady)
	}
	if strings.Contains(st.LastError, "super-secret-authkey") || strings.Contains(st.LastError, "abc.def.ghi") || !strings.Contains(st.LastError, "[REDACTED]") {
		t.Fatalf("expected sanitized lastError, got %q", st.LastError)
	}

	m.scanOutput(tunnelModeTSFunnel, strings.NewReader(`{"event":"error","code":"other","message":"fatal token=my-token-123"}`+"\n"), false)
	st = m.status()
	if st.State != "error" || st.CertReady || strings.Contains(st.LastError, "my-token-123") {
		t.Fatalf("expected fatal error state and redacted message, got %+v", st)
	}

	m.scanOutput(tunnelModeTSFunnel, strings.NewReader(`{"event":"cert_ready","fqdn":"phone.tailnet.ts.net"}`+"\n"), false)
	st = m.status()
	if st.State != "connected" || !st.CertReady || st.LastError != "" {
		t.Fatalf("expected recovery to connected/certReady=true after cert_ready, got %+v", st)
	}
}

func TestTunnelStderrTailBoundedAndRedacted(t *testing.T) {
	var out bytes.Buffer
	m := newTunnelManager(context.Background(), newEventEmitter(&out), 8790, t.TempDir(), "", "and_23456789abcd")
	m.setTSAuthKey("custom-ts-key-999")
	m.mu.Lock()
	m.st = tunnelStatus{Mode: tunnelModeTSFunnel, State: "starting"}
	m.mu.Unlock()

	var lines []string
	for i := 1; i <= 25; i++ {
		lines = append(lines, "line-"+string(rune('a'+(i-1)%26))+" tskey-auth-secret999 Bearer tok123 token=xyz custom-ts-key-999")
	}
	m.scanOutput(tunnelModeTSFunnel, strings.NewReader(strings.Join(lines, "\n")), true)
	st := m.status()
	if len(st.StderrTail) != maxTunnelStderrLines {
		t.Fatalf("expected stderrTail capped at %d, got %d", maxTunnelStderrLines, len(st.StderrTail))
	}
	for _, entry := range st.StderrTail {
		if strings.Contains(entry, "tskey-auth-secret999") || strings.Contains(entry, "tok123") || strings.Contains(entry, "xyz") || strings.Contains(entry, "custom-ts-key-999") {
			t.Fatalf("unredacted secret in stderrTail: %q", entry)
		}
	}
	// Mutating returned slice must not affect manager state.
	st.StderrTail[0] = "mutated"
	st2 := m.status()
	if st2.StderrTail[0] == "mutated" {
		t.Fatalf("status() must return defensive copy of StderrTail")
	}
}

func TestSubprocessEnvForTunnelStripsTinyGoMemLimit(t *testing.T) {
	got := subprocessEnvForTunnel(
		[]string{"PATH=/bin", "GOGC=20", "GOMEMLIMIT=4MiB", "HOME=/old"},
		"HOME=/new",
		"TS_AUTHKEY=k",
	)
	joined := strings.Join(got, "\n")
	if strings.Contains(joined, "GOGC=") || strings.Contains(joined, "GOMEMLIMIT=") {
		t.Fatalf("expected GOGC and GOMEMLIMIT stripped, got %v", got)
	}
	if !strings.Contains(joined, "PATH=/bin") || !strings.Contains(joined, "HOME=/new") || !strings.Contains(joined, "TS_AUTHKEY=k") {
		t.Fatalf("expected PATH and extras preserved, got %v", got)
	}
}

func TestPhoneFilesReadonlyPolicyAndStructuredError(t *testing.T) {
	spec, ok := findPhoneTool("phone_files")
	if !ok {
		t.Fatal("phone_files spec missing")
	}
	for _, prop := range []string{"action", "location", "path", "destination", "content", "encoding", "offset", "max_bytes", "recursive", "limit", "file_id", "overwrite"} {
		if _, exists := spec.Properties[prop]; !exists {
			t.Fatalf("phone_files missing schema property %q", prop)
		}
	}
	for _, allowed := range []string{"list", "get", "read", "stat"} {
		if !isToolAllowedInReadonly(spec, map[string]any{"action": allowed}) {
			t.Fatalf("expected phone_files action %q allowed in readonly mode", allowed)
		}
	}
	for _, blocked := range []string{"write", "put", "mkdir", "delete", "copy", ""} {
		if isToolAllowedInReadonly(spec, map[string]any{"action": blocked}) {
			t.Fatalf("expected phone_files action %q blocked in readonly mode", blocked)
		}
	}

	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"outcome":    "not_sent",
			"error_code": "STORAGE_PERMISSION_REQUIRED",
			"error":      "All Files Access permission is required.",
		})
	}))
	defer bridge.Close()

	srv := &nodeServer{
		deviceID:   "and_23456789abcd",
		deviceName: "Test Phone",
		secretKey:  "top-secret",
		permission: "readonly",
		rpc:        newRPCClient(bridge.URL, "bridge-tok"),
		tunnels:    newTunnelManager(context.Background(), newEventEmitter(&bytes.Buffer{}), 0, t.TempDir(), "", "and_23456789abcd"),
	}
	ts := httptest.NewServer(srv.handler())
	defer ts.Close()

	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"phone_files","arguments":{"action":"list","location":"storage"}}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer top-secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	res := out["result"].(map[string]any)
	if res["isError"] != true {
		t.Fatalf("expected STORAGE_PERMISSION_REQUIRED to produce isError=true, got %v", res)
	}
}

func TestReadCloudflareCertMetaAndResolveHostname(t *testing.T) {
	dir := t.TempDir()
	cfDir := cfConfigDir(dir)
	if err := os.MkdirAll(cfDir, 0o700); err != nil {
		t.Fatal(err)
	}
	payload := `{"zoneID":"zone-123","accountID":"acc-456","apiToken":"tok-789"}`
	encoded := "eyJ6b25lSUQiOiJ6b25lLTEyMyIsImFjY291bnRJRCI6ImFjYy00NTYiLCJhcGlUb2tlbiI6InRvay03ODkifQ=="
	_ = payload
	pemContent := "-----BEGIN ARGO TUNNEL TOKEN-----\n" + encoded + "\n-----END ARGO TUNNEL TOKEN-----\n"
	if err := os.WriteFile(cfCertPath(dir), []byte(pemContent), 0o600); err != nil {
		t.Fatal(err)
	}
	if !hasCloudflareCert(dir) {
		t.Fatalf("expected hasCloudflareCert true")
	}
	meta, err := readCloudflareCertMeta(cfCertPath(dir))
	if err != nil {
		t.Fatalf("readCloudflareCertMeta failed: %v", err)
	}
	if meta.ZoneID != "zone-123" || meta.AccountID != "acc-456" || meta.APIToken != "tok-789" {
		t.Fatalf("unexpected cert meta: %+v", meta)
	}

	fakeFetch := func(_ context.Context, zoneID, apiToken string) (string, error) {
		if zoneID != "zone-123" || apiToken != "tok-789" {
			t.Fatalf("unexpected zone fetch args: %s %s", zoneID, apiToken)
		}
		return "example.com", nil
	}
	hostAuto, err := resolveCFAuthHostname(context.Background(), "", "and_23456789abcd", meta, fakeFetch)
	if err != nil || hostAuto != "localmcp-and-23456789abcd.example.com" {
		t.Fatalf("unexpected auto hostname: %q err=%v", hostAuto, err)
	}
	hostPrefix, err := resolveCFAuthHostname(context.Background(), "my-phone", "and_23456789abcd", meta, fakeFetch)
	if err != nil || hostPrefix != "my-phone.example.com" {
		t.Fatalf("unexpected prefix hostname: %q err=%v", hostPrefix, err)
	}
	hostFull, err := resolveCFAuthHostname(context.Background(), "https://phone.custom.dev/mcp", "and_23456789abcd", meta, fakeFetch)
	if err != nil || hostFull != "phone.custom.dev" {
		t.Fatalf("unexpected full hostname: %q err=%v", hostFull, err)
	}
	resetCloudflareAuthFiles(dir)
	if hasCloudflareCert(dir) {
		t.Fatalf("expected cert removed after resetCloudflareAuthFiles")
	}
}

func TestLocalConnectProxyAuthAndTunnel(t *testing.T) {
	echoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("proxy-ok"))
	}))
	defer echoSrv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	proxy, err := startLocalConnectProxy(ctx)
	if err != nil {
		t.Fatalf("startLocalConnectProxy failed: %v", err)
	}
	defer proxy.Close()

	// Unauthenticated CONNECT must return 407.
	reqUnauth, _ := http.NewRequest(http.MethodConnect, strings.TrimPrefix(proxy.proxyURL, "http://lmcp:"+proxy.pass+"@"), nil)
	_ = reqUnauth
	targetAddr := strings.TrimPrefix(echoSrv.URL, "http://")
	proxyAddr := strings.TrimPrefix(proxy.proxyURL, "http://lmcp:"+proxy.pass+"@")
	rawUnauth, err := http.Get("http://" + proxyAddr)
	if err != nil {
		t.Fatal(err)
	}
	rawUnauth.Body.Close()
	if rawUnauth.StatusCode != http.StatusProxyAuthRequired {
		t.Fatalf("expected 407 without Proxy-Authorization, got %d", rawUnauth.StatusCode)
	}

	// Authenticated CONNECT succeeds end-to-end.
	conn, err := (&http.Client{
		Transport: &http.Transport{},
	}).Post("http://127.0.0.1:0", "text/plain", nil)
	if conn != nil {
		conn.Body.Close()
	}
	_ = err
	tcpConn, err := netDialTimeout("tcp", proxyAddr)
	if err != nil {
		t.Fatal(err)
	}
	defer tcpConn.Close()
	_, _ = tcpConn.Write([]byte("CONNECT " + targetAddr + " HTTP/1.1\r\nHost: " + targetAddr + "\r\nProxy-Authorization: " + proxy.authHdr + "\r\n\r\n"))
	buf := make([]byte, 256)
	n, err := tcpConn.Read(buf)
	if err != nil || !strings.Contains(string(buf[:n]), "200 Connection Established") {
		t.Fatalf("expected 200 Connection Established, got %q err=%v", string(buf[:n]), err)
	}
	// Proxy credentials must be redacted from diagnostic logs.
	redacted := sanitizeTunnelLogLine("dial failed via " + proxy.proxyURL)
	if strings.Contains(redacted, proxy.pass) {
		t.Fatalf("expected proxy password redacted, got %q", redacted)
	}
}

func netDialTimeout(network, addr string) (interface{ Read([]byte) (int, error); Write([]byte) (int, error); Close() error }, error) {
	return (&net.Dialer{}).Dial(network, addr)
}

func TestCloudflaredEnvSetsSSLCertDirAndStripsGoMemLimit(t *testing.T) {
	env := cloudflaredEnv([]string{"PATH=/bin", "GOGC=20", "GOMEMLIMIT=4MiB"}, "/data/node", "http://lmcp:pw@127.0.0.1:1234")
	joined := strings.Join(env, "\n")
	if strings.Contains(joined, "GOGC=") || strings.Contains(joined, "GOMEMLIMIT=") {
		t.Fatalf("expected GOGC and GOMEMLIMIT stripped, got %v", env)
	}
	if !strings.Contains(joined, "HOME=/data/node") || !strings.Contains(joined, "HTTPS_PROXY=http://lmcp:pw@127.0.0.1:1234") || !strings.Contains(joined, "NO_PROXY=127.0.0.1,localhost") {
		t.Fatalf("expected HOME and proxy env set, got %v", env)
	}
}

func TestWriteCloudflareAuthConfigFiles(t *testing.T) {
	dir := t.TempDir()
	cfgPath, err := writeCloudflareAuthConfigFiles(dir, "tid-123", "/tmp/tid-123.json", "phone.example.com", 8790)
	if err != nil {
		t.Fatalf("writeCloudflareAuthConfigFiles failed: %v", err)
	}
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, want := range []string{"tunnel: tid-123", "credentials-file: /tmp/tid-123.json", "protocol: http2", "hostname: phone.example.com", "http://127.0.0.1:8790"} {
		if !strings.Contains(text, want) {
			t.Fatalf("config missing %q: %s", want, text)
		}
	}
}

func TestScanOutputHandlesCFAuthLoginAndRegistration(t *testing.T) {
	var out bytes.Buffer
	m := newTunnelManager(context.Background(), newEventEmitter(&out), 8790, t.TempDir(), "", "and_23456789abcd")
	m.mu.Lock()
	m.st = tunnelStatus{Mode: tunnelModeCFAuth, State: "starting", CFHostname: "phone.example.com", PublicURL: "https://phone.example.com"}
	m.mu.Unlock()

	stream := strings.Join([]string{
		"Please open https://dash.cloudflare.com/argotunnel?aud=&callback=abc123",
		"INF Registered tunnel connection connIndex=0 event=0",
	}, "\n")
	m.scanOutput(tunnelModeCFAuth, strings.NewReader(stream), false)
	st := m.status()
	if st.State != "connected" || !st.CFAuthorized || st.AuthURL != "" {
		t.Fatalf("expected connected and cfAuthorized=true with authUrl cleared, got %+v", st)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected tunnel_auth_url + tunnel_ready, got %d: %s", len(lines), out.String())
	}
	var ev0, ev1 nodeEvent
	_ = json.Unmarshal([]byte(lines[0]), &ev0)
	_ = json.Unmarshal([]byte(lines[1]), &ev1)
	if ev0.Event != "tunnel_auth_url" || !strings.HasPrefix(ev0.AuthURL, "https://dash.cloudflare.com/argotunnel") {
		t.Fatalf("unexpected auth event: %+v", ev0)
	}
	if ev1.Event != "tunnel_ready" || ev1.URL != "https://phone.example.com" {
		t.Fatalf("unexpected ready event: %+v", ev1)
	}
}

func TestExtractSSHTunnelURLSkipsBanners(t *testing.T) {
	cases := []struct {
		mode string
		line string
		want string
	}{
		{tunnelModeLocalhostRun, "Please visit https://admin.localhost.run/docs for info", ""},
		{tunnelModeLocalhostRun, "See https://www.localhost.run and https://docs.localhost.run", ""},
		{tunnelModeLocalhostRun, "tunneled with tls termination, https://abc123def.lhr.life", "https://abc123def.lhr.life"},
		{tunnelModeLocalhostRun, "banner https://admin.localhost.run actual https://my-node.localhost.run", "https://my-node.localhost.run"},
		{tunnelModeTunnlGG, "Visit https://tunnl.gg or https://proxy.tunnl.gg", ""},
		{tunnelModeTunnlGG, "Your tunnel is ready at https://free-pine-df1fcd35.tunnl.gg", "https://free-pine-df1fcd35.tunnl.gg"},
	}
	for _, tc := range cases {
		if got := extractSSHTunnelURL(tc.mode, tc.line); got != tc.want {
			t.Fatalf("extractSSHTunnelURL(%q, %q) = %q, want %q", tc.mode, tc.line, got, tc.want)
		}
	}
}

func TestAutoTunnelCandidatesPreferReliableSSHFirst(t *testing.T) {
	got := autoTunnelCandidates("")
	want := []string{tunnelModeTunnlGG, tunnelModeLocalhostRun, tunnelModeCFQuick}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("autoTunnelCandidates() = %v, want %v", got, want)
	}
	gotPref := autoTunnelCandidates(tunnelModeLocalhostRun)
	wantPref := []string{tunnelModeLocalhostRun, tunnelModeTunnlGG, tunnelModeCFQuick}
	if strings.Join(gotPref, ",") != strings.Join(wantPref, ",") {
		t.Fatalf("autoTunnelCandidates(localhost_run) = %v, want %v", gotPref, wantPref)
	}
}

func TestCFQuickWaitsForRegisteredLogBeforeReady(t *testing.T) {
	var out bytes.Buffer
	m := newTunnelManager(context.Background(), newEventEmitter(&out), 8790, t.TempDir(), "", "and_23456789abcd")
	m.mu.Lock()
	m.st = tunnelStatus{Mode: tunnelModeCFQuick, State: "starting"}
	m.mu.Unlock()

	m.scanOutput(tunnelModeCFQuick, strings.NewReader("Your quick Tunnel has been created! https://demo-test.trycloudflare.com\n"), true)
	if st := m.status(); st.State == "connected" || st.PublicURL != "" {
		t.Fatalf("cloudflare_quick must not mark connected before registration log: %+v", st)
	}

	hookCalled := false
	m.scanOutputWithHook(tunnelModeCFQuick, strings.NewReader("INF Registered tunnel connection connIndex=0\n"), true, func() {
		hookCalled = true
	})
	st := m.status()
	if st.State != "connected" || st.PublicURL != "https://demo-test.trycloudflare.com" || !hookCalled {
		t.Fatalf("expected connected with URL and hook after registration log, got st=%+v hook=%v", st, hookCalled)
	}
}

func TestNormalizePhoneToolArgsMapsAliasesAndRoundsInts(t *testing.T) {
	clickArgs := normalizePhoneToolArgs("phone_click", map[string]any{
		"id":           "com.android.settings:id/title",
		"content_desc": "Settings",
		"x":            float64(120.6),
		"y":            float64(340.2),
	})
	if clickArgs["res_id"] != "com.android.settings:id/title" || clickArgs["desc"] != "Settings" {
		t.Fatalf("alias mapping failed: %+v", clickArgs)
	}
	if _, hasOld := clickArgs["id"]; hasOld {
		t.Fatalf("legacy key id must be removed: %+v", clickArgs)
	}
	if clickArgs["x"] != int64(121) || clickArgs["y"] != int64(340) {
		t.Fatalf("float coordinates must round to int64: %+v", clickArgs)
	}

	scrollArgs := normalizePhoneToolArgs("phone_scroll", map[string]any{
		"x1": float64(500), "y1": float64(1200.4), "x2": float64(500), "y2": float64(400.7),
		"duration_ms": float64(320.1), "amount": float64(0.5),
	})
	if _, hasAmt := scrollArgs["amount"]; hasAmt {
		t.Fatalf("legacy amount key must be dropped for phone_scroll: %+v", scrollArgs)
	}
	if scrollArgs["y1"] != int64(1200) || scrollArgs["y2"] != int64(401) || scrollArgs["duration_ms"] != int64(320) {
		t.Fatalf("unexpected scroll int coercion: %+v", scrollArgs)
	}

	clipArgs := normalizePhoneToolArgs("phone_clipboard", map[string]any{"action": "get"})
	if clipArgs["action"] != "read" {
		t.Fatalf("expected clipboard get->read, got %+v", clipArgs)
	}
	replyArgs := normalizePhoneToolArgs("phone_reply_notification", map[string]any{"key": "rk1", "text": "hello"})
	if replyArgs["reply_key"] != "rk1" || replyArgs["message"] != "hello" {
		t.Fatalf("expected reply alias mapping, got %+v", replyArgs)
	}
	treeArgs := normalizePhoneToolArgs("phone_get_tree", map[string]any{"max_depth": 5, "only_visible": true, "only_interactive": true})
	if _, has := treeArgs["max_depth"]; has {
		t.Fatalf("legacy max_depth must be dropped: %+v", treeArgs)
	}
	if treeArgs["only_interactive"] != true {
		t.Fatalf("only_interactive must be preserved: %+v", treeArgs)
	}
}

func pkceS256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func TestSecretKeyQueryAuthAndNoLeakage(t *testing.T) {
	var evBuf bytes.Buffer
	secret := "super-secret-query-key-2026"
	srv := &nodeServer{
		deviceID:   "and_23456789abcd",
		deviceName: "Test Phone",
		secretKey:  secret,
		permission: "readonly",
		tunnels:    newTunnelManager(context.Background(), newEventEmitter(&evBuf), 0, t.TempDir(), "", "and_23456789abcd"),
	}
	h := srv.handler()

	// ?secret-key= succeeds on /mcp and /api/peer/status
	for _, target := range []string{"/mcp?secret-key=" + secret, "/mcp?secret_key=" + secret} {
		req := httptest.NewRequest(http.MethodPost, target, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for %s, got %d body=%s", target, rec.Code, rec.Body.String())
		}
	}

	reqStatus := httptest.NewRequest(http.MethodGet, "/api/peer/status?secret-key="+secret, nil)
	recStatus := httptest.NewRecorder()
	h.ServeHTTP(recStatus, reqStatus)
	if recStatus.Code != http.StatusOK {
		t.Fatalf("expected 200 for /api/peer/status?secret-key=..., got %d", recStatus.Code)
	}

	// Wrong secret-key returns 401 with WWW-Authenticate and never echoes secret values
	wrong := "wrong-secret-probe-999"
	reqBad := httptest.NewRequest(http.MethodPost, "/mcp?secret-key="+wrong, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	reqBad.Host = "phone.example.com"
	reqBad.Header.Set("X-Forwarded-Proto", "https")
	reqBad.Header.Set("Content-Type", "application/json")
	recBad := httptest.NewRecorder()
	h.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong secret-key, got %d", recBad.Code)
	}
	wwwAuth := recBad.Header().Get("WWW-Authenticate")
	wantWWW := `Bearer resource_metadata="https://phone.example.com/.well-known/oauth-protected-resource/mcp"`
	if wwwAuth != wantWWW {
		t.Fatalf("unexpected WWW-Authenticate header: got %q want %q", wwwAuth, wantWWW)
	}
	if strings.Contains(recBad.Body.String(), secret) || strings.Contains(recBad.Body.String(), wrong) {
		t.Fatalf("401 body must not echo secret values: %s", recBad.Body.String())
	}
	if strings.Contains(evBuf.String(), secret) || strings.Contains(evBuf.String(), wrong) {
		t.Fatalf("event log must not leak secret values: %s", evBuf.String())
	}
	// /health remains unauthenticated
	reqHealth := httptest.NewRequest(http.MethodGet, "/health", nil)
	recHealth := httptest.NewRecorder()
	h.ServeHTTP(recHealth, reqHealth)
	if recHealth.Code != http.StatusOK {
		t.Fatalf("expected /health 200 without auth, got %d", recHealth.Code)
	}
}

func TestOAuthDiscoveryDCRPKCEAndTokenRotation(t *testing.T) {
	secret := "node-oauth-secret-2026"
	srv := &nodeServer{
		deviceID:   "and_23456789abcd",
		deviceName: "Pocket Node",
		secretKey:  secret,
		permission: "readonly",
		tunnels:    newTunnelManager(context.Background(), newEventEmitter(&bytes.Buffer{}), 0, t.TempDir(), "", "and_23456789abcd"),
	}
	h := srv.handler()

	// 1. Discovery endpoints (including sanitized X-Forwarded-* vs injected headers)
	for _, path := range []string{"/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Host = "internal:8790"
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("X-Forwarded-Host", "node.example.com")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("discovery %s failed: %d", path, rec.Code)
		}
		var doc map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
			t.Fatal(err)
		}
		if doc["resource"] != "https://node.example.com/mcp" {
			t.Fatalf("unexpected resource in %s: %+v", path, doc)
		}
	}
	for _, path := range []string{"/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Host = "fallback.local:8790"
		req.Header.Set("X-Forwarded-Proto", "javascript")
		req.Header.Set("X-Forwarded-Host", "evil.com/steal")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("metadata %s failed: %d", path, rec.Code)
		}
		var doc map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
			t.Fatal(err)
		}
		if doc["issuer"] != "http://fallback.local:8790" {
			t.Fatalf("invalid forwarded headers must fall back cleanly, got issuer=%v", doc["issuer"])
		}
	}

	// 2. DCR rejects unsafe redirect URIs and accepts valid HTTPS / loopback URIs
	for _, badURI := range []string{
		"javascript:alert(1)",
		"http://evil.example/cb",
		"https://user:pass@example.com/cb",
		"https://example.com/cb#frag",
		"http://127.0.0.1.evil.com/cb",
	} {
		body, _ := json.Marshal(map[string]any{"client_name": "Bad", "redirect_uris": []string{badURI}})
		req := httptest.NewRequest(http.MethodPost, "/oauth/register", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for bad redirect_uri %q, got %d body=%s", badURI, rec.Code, rec.Body.String())
		}
	}

	redirectURI := "http://127.0.0.1:45678/callback"
	xssName := `<script>alert("xss")</script>`
	regBody, _ := json.Marshal(map[string]any{
		"client_name":   xssName,
		"redirect_uris": []string{redirectURI, "http://localhost:3000/cb", "http://[::1]:3000/cb", "https://claude.ai/api/mcp/auth_callback"},
	})
	regReq := httptest.NewRequest(http.MethodPost, "/oauth/register", bytes.NewReader(regBody))
	regReq.Header.Set("Content-Type", "application/json")
	regRec := httptest.NewRecorder()
	h.ServeHTTP(regRec, regReq)
	if regRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 from DCR, got %d body=%s", regRec.Code, regRec.Body.String())
	}
	var regDoc struct {
		ClientID string `json:"client_id"`
	}
	if err := json.Unmarshal(regRec.Body.Bytes(), &regDoc); err != nil {
		t.Fatal(err)
	}
	if regDoc.ClientID == "" {
		t.Fatal("missing client_id from DCR")
	}

	// 3. GET /oauth/authorize escapes dynamic HTML fields
	verifier := "abcdefghijklmnopqrstuvwxyz0123456789-._~ABCD"
	challenge := pkceS256(verifier)
	authQuery := url.Values{
		"client_id":             {regDoc.ClientID},
		"redirect_uri":          {redirectURI},
		"response_type":         {"code"},
		"state":                 {"st-123"},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"scope":                 {"local.read local.control"},
	}
	getAuthReq := httptest.NewRequest(http.MethodGet, "/oauth/authorize?"+authQuery.Encode(), nil)
	getAuthRec := httptest.NewRecorder()
	h.ServeHTTP(getAuthRec, getAuthReq)
	if getAuthRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET /oauth/authorize, got %d body=%s", getAuthRec.Code, getAuthRec.Body.String())
	}
	if strings.Contains(getAuthRec.Body.String(), xssName) || !strings.Contains(getAuthRec.Body.String(), "&lt;script&gt;") {
		t.Fatalf("GET /oauth/authorize must HTML-escape client_name")
	}

	// Wrong key rejected (403) without leaking secret
	badForm := url.Values{
		"client_id":             {regDoc.ClientID},
		"redirect_uri":          {redirectURI},
		"state":                 {"st-123"},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"secret_key":            {"nope-wrong"},
		"approve":               {"1"},
	}
	badAuthReq := httptest.NewRequest(http.MethodPost, "/oauth/authorize", strings.NewReader(badForm.Encode()))
	badAuthReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	badAuthReq.Header.Set("Accept", "application/json")
	badAuthRec := httptest.NewRecorder()
	h.ServeHTTP(badAuthRec, badAuthReq)
	if badAuthRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for wrong authorize key, got %d", badAuthRec.Code)
	}
	if strings.Contains(badAuthRec.Body.String(), secret) || strings.Contains(badAuthRec.Body.String(), "nope-wrong") {
		t.Fatalf("authorize error leaked secret: %s", badAuthRec.Body.String())
	}

	// Deny redirects with error=access_denied
	denyForm := url.Values{
		"client_id":             {regDoc.ClientID},
		"redirect_uri":          {redirectURI},
		"state":                 {"st-deny"},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"approve":               {"0"},
	}
	denyReq := httptest.NewRequest(http.MethodPost, "/oauth/authorize", strings.NewReader(denyForm.Encode()))
	denyReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	denyRec := httptest.NewRecorder()
	h.ServeHTTP(denyRec, denyReq)
	if denyRec.Code != http.StatusFound || !strings.Contains(denyRec.Header().Get("Location"), "error=access_denied") {
		t.Fatalf("expected 302 access_denied on deny, got %d loc=%q", denyRec.Code, denyRec.Header().Get("Location"))
	}

	// Approve issues one-time code
	okForm := url.Values{
		"client_id":             {regDoc.ClientID},
		"redirect_uri":          {redirectURI},
		"state":                 {"st-123"},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"secret_key":            {secret},
		"approve":               {"1"},
	}
	okAuthReq := httptest.NewRequest(http.MethodPost, "/oauth/authorize", strings.NewReader(okForm.Encode()))
	okAuthReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	okAuthRec := httptest.NewRecorder()
	h.ServeHTTP(okAuthRec, okAuthReq)
	if okAuthRec.Code != http.StatusFound {
		t.Fatalf("expected 302 on valid approve, got %d body=%s", okAuthRec.Code, okAuthRec.Body.String())
	}
	loc, err := url.Parse(okAuthRec.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	code := loc.Query().Get("code")
	if code == "" || loc.Query().Get("state") != "st-123" {
		t.Fatalf("unexpected authorize redirect: %s", loc.String())
	}

	// 4. Wrong PKCE verifier fails and consumes code (single-use)
	badTokForm := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"client_id":     {regDoc.ClientID},
		"redirect_uri":  {redirectURI},
		"code_verifier": {"wrong-verifier-0123456789abcdefghijklmnopqrstuvwxyz"},
	}
	badTokReq := httptest.NewRequest(http.MethodPost, "/oauth/token", strings.NewReader(badTokForm.Encode()))
	badTokReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	badTokRec := httptest.NewRecorder()
	h.ServeHTTP(badTokRec, badTokReq)
	if badTokRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for wrong PKCE verifier, got %d", badTokRec.Code)
	}
	replayForm := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"client_id":     {regDoc.ClientID},
		"redirect_uri":  {redirectURI},
		"code_verifier": {verifier},
	}
	replayReq := httptest.NewRequest(http.MethodPost, "/oauth/token", strings.NewReader(replayForm.Encode()))
	replayReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	replayRec := httptest.NewRecorder()
	h.ServeHTTP(replayRec, replayReq)
	if replayRec.Code != http.StatusBadRequest {
		t.Fatalf("consumed authorization code must not be reusable, got %d", replayRec.Code)
	}

	// Re-authorize and exchange with valid PKCE verifier
	okAuthReq2 := httptest.NewRequest(http.MethodPost, "/oauth/authorize", strings.NewReader(okForm.Encode()))
	okAuthReq2.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	okAuthRec2 := httptest.NewRecorder()
	h.ServeHTTP(okAuthRec2, okAuthReq2)
	loc2, _ := url.Parse(okAuthRec2.Header().Get("Location"))
	code2 := loc2.Query().Get("code")

	tokForm := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code2},
		"client_id":     {regDoc.ClientID},
		"redirect_uri":  {redirectURI},
		"code_verifier": {verifier},
	}
	tokReq := httptest.NewRequest(http.MethodPost, "/oauth/token", strings.NewReader(tokForm.Encode()))
	tokReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokRec := httptest.NewRecorder()
	h.ServeHTTP(tokRec, tokReq)
	if tokRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on token exchange, got %d body=%s", tokRec.Code, tokRec.Body.String())
	}
	var tokDoc struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		TokenType    string `json:"token_type"`
	}
	if err := json.Unmarshal(tokRec.Body.Bytes(), &tokDoc); err != nil {
		t.Fatal(err)
	}
	if tokDoc.AccessToken == "" || tokDoc.RefreshToken == "" || tokDoc.TokenType != "Bearer" {
		t.Fatalf("unexpected token response: %+v", tokDoc)
	}

	// 5. OAuth access token authorizes /mcp and /api/peer/status, NOT /api/node/tunnel
	mcpReq := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	mcpReq.Header.Set("Authorization", "Bearer "+tokDoc.AccessToken)
	mcpReq.Header.Set("Content-Type", "application/json")
	mcpRec := httptest.NewRecorder()
	h.ServeHTTP(mcpRec, mcpReq)
	if mcpRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /mcp with OAuth token, got %d", mcpRec.Code)
	}

	tunReq := httptest.NewRequest(http.MethodGet, "/api/node/tunnel", nil)
	tunReq.RemoteAddr = "127.0.0.1:50000"
	tunReq.Header.Set("Authorization", "Bearer "+tokDoc.AccessToken)
	tunRec := httptest.NewRecorder()
	h.ServeHTTP(tunRec, tunReq)
	if tunRec.Code != http.StatusForbidden {
		t.Fatalf("OAuth token must not control /api/node/tunnel, got %d", tunRec.Code)
	}

	// 6. refresh_token rotates tokens and revokes old pair
	refForm := url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {tokDoc.RefreshToken},
		"client_id":     {regDoc.ClientID},
	}
	refReq := httptest.NewRequest(http.MethodPost, "/oauth/token", strings.NewReader(refForm.Encode()))
	refReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	refRec := httptest.NewRecorder()
	h.ServeHTTP(refRec, refReq)
	if refRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on refresh_token rotation, got %d body=%s", refRec.Code, refRec.Body.String())
	}
	var refDoc struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.Unmarshal(refRec.Body.Bytes(), &refDoc); err != nil {
		t.Fatal(err)
	}
	if refDoc.AccessToken == tokDoc.AccessToken || refDoc.RefreshToken == tokDoc.RefreshToken {
		t.Fatal("refresh_token rotation must issue new token pair")
	}

	// Old access token and old refresh token are invalidated
	oldMcpReq := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	oldMcpReq.Header.Set("Authorization", "Bearer "+tokDoc.AccessToken)
	oldMcpRec := httptest.NewRecorder()
	h.ServeHTTP(oldMcpRec, oldMcpReq)
	if oldMcpRec.Code != http.StatusUnauthorized {
		t.Fatalf("rotated old access token must fail 401, got %d", oldMcpRec.Code)
	}
	oldRefReq := httptest.NewRequest(http.MethodPost, "/oauth/token", strings.NewReader(refForm.Encode()))
	oldRefReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	oldRefRec := httptest.NewRecorder()
	h.ServeHTTP(oldRefRec, oldRefReq)
	if oldRefRec.Code != http.StatusBadRequest {
		t.Fatalf("rotated old refresh token must fail 400, got %d", oldRefRec.Code)
	}

	// 7. Secret rotation invalidates all issued OAuth tokens
	srv.secretKey = "rotated-secret-2027"
	afterRotReq := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	afterRotReq.Header.Set("Authorization", "Bearer "+refDoc.AccessToken)
	afterRotRec := httptest.NewRecorder()
	h.ServeHTTP(afterRotRec, afterRotReq)
	if afterRotRec.Code != http.StatusUnauthorized {
		t.Fatalf("OAuth access token must fail 401 after secret rotation, got %d", afterRotRec.Code)
	}
	afterRotRefForm := url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {refDoc.RefreshToken},
		"client_id":     {regDoc.ClientID},
	}
	afterRotRefReq := httptest.NewRequest(http.MethodPost, "/oauth/token", strings.NewReader(afterRotRefForm.Encode()))
	afterRotRefReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	afterRotRefRec := httptest.NewRecorder()
	h.ServeHTTP(afterRotRefRec, afterRotRefReq)
	if afterRotRefRec.Code != http.StatusBadRequest {
		t.Fatalf("OAuth refresh token must fail 400 after secret rotation, got %d", afterRotRefRec.Code)
	}
}

func TestOAuthFailClosedWhenSecretEmpty(t *testing.T) {
	srv := &nodeServer{
		deviceID:   "and_23456789abcd",
		deviceName: "Loopback Node",
		secretKey:  "",
		permission: "readonly",
		tunnels:    newTunnelManager(context.Background(), newEventEmitter(&bytes.Buffer{}), 0, t.TempDir(), "", "and_23456789abcd"),
	}
	h := srv.handler()

	regBody := `{"client_name":"Cli","redirect_uris":["http://127.0.0.1:9999/cb"]}`
	regReq := httptest.NewRequest(http.MethodPost, "/oauth/register", strings.NewReader(regBody))
	regReq.Header.Set("Content-Type", "application/json")
	regRec := httptest.NewRecorder()
	h.ServeHTTP(regRec, regReq)
	var regDoc struct {
		ClientID string `json:"client_id"`
	}
	_ = json.Unmarshal(regRec.Body.Bytes(), &regDoc)

	challenge := pkceS256("abcdefghijklmnopqrstuvwxyz0123456789-._~ABCD")
	form := url.Values{
		"client_id":             {regDoc.ClientID},
		"redirect_uri":          {"http://127.0.0.1:9999/cb"},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"approve":               {"1"},
	}
	authReq := httptest.NewRequest(http.MethodPost, "/oauth/authorize", strings.NewReader(form.Encode()))
	authReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	authReq.Header.Set("Accept", "application/json")
	authRec := httptest.NewRecorder()
	h.ServeHTTP(authRec, authReq)
	if authRec.Code != http.StatusForbidden {
		t.Fatalf("expected fail-closed 403 when secretKey empty, got %d body=%s", authRec.Code, authRec.Body.String())
	}
}

func TestConvergedSixToolsAndLegacyDispatch(t *testing.T) {
	if len(phoneTools) != 6 {
		t.Fatalf("expected exactly 6 converged phone tools, got %d", len(phoneTools))
	}
	want := map[string]bool{
		"phone_act":           false,
		"phone_status":        false,
		"phone_inspect":       false,
		"phone_screenshot":    false,
		"phone_files":         false,
		"phone_notifications": false,
	}
	for _, spec := range phoneTools {
		if _, ok := want[spec.Name]; !ok {
			t.Fatalf("unexpected tool in converged phoneTools: %q", spec.Name)
		}
		want[spec.Name] = true
	}
	for name, seen := range want {
		if !seen {
			t.Fatalf("missing converged tool %q", name)
		}
	}

	// Verify /mcp tools/list returns 6 tools and /api/peer/status reports toolCount=6.
	var lastAction string
	var lastParams map[string]any
	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		lastAction, _ = req["action"].(string)
		lastParams, _ = req["params"].(map[string]any)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "action": lastAction})
	}))
	defer bridge.Close()

	srv := &nodeServer{
		deviceID:   "and_23456789abcd",
		deviceName: "Converged Phone",
		secretKey:  "top-secret",
		permission: "full",
		rpc:        newRPCClient(bridge.URL, "bridge-tok"),
		tunnels:    newTunnelManager(context.Background(), newEventEmitter(&bytes.Buffer{}), 0, t.TempDir(), "", "and_23456789abcd"),
	}
	ts := httptest.NewServer(srv.handler())
	defer ts.Close()

	reqList, _ := http.NewRequest(http.MethodPost, ts.URL+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	reqList.Header.Set("Content-Type", "application/json")
	reqList.Header.Set("Authorization", "Bearer top-secret")
	respList, err := http.DefaultClient.Do(reqList)
	if err != nil {
		t.Fatal(err)
	}
	defer respList.Body.Close()
	var listOut struct {
		Result struct {
			Tools []map[string]any `json:"tools"`
		} `json:"result"`
	}
	if err := json.NewDecoder(respList.Body).Decode(&listOut); err != nil {
		t.Fatal(err)
	}
	if len(listOut.Result.Tools) != 6 {
		t.Fatalf("tools/list expected 6 tools, got %d", len(listOut.Result.Tools))
	}

	reqStatus, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/peer/status", nil)
	reqStatus.Header.Set("Authorization", "Bearer top-secret")
	respStatus, err := http.DefaultClient.Do(reqStatus)
	if err != nil {
		t.Fatal(err)
	}
	defer respStatus.Body.Close()
	var stOut struct {
		ToolCount int `json:"toolCount"`
	}
	if err := json.NewDecoder(respStatus.Body).Decode(&stOut); err != nil {
		t.Fatal(err)
	}
	if stOut.ToolCount != 6 {
		t.Fatalf("/api/peer/status expected toolCount=6, got %d", stOut.ToolCount)
	}

	// Legacy tool names remain callable.
	for name := range legacyPhoneToolActions {
		res, err := resolvePhoneToolCall(name, map[string]any{"x": float64(10.2)})
		if err != nil {
			t.Fatalf("legacy tool %q failed to resolve: %v", name, err)
		}
		if res.RpcAction == "" {
			t.Fatalf("legacy tool %q resolved empty action", name)
		}
	}

	// Disambiguation of phone_act sub-actions.
	ga, err := resolvePhoneToolCall("phone_act", map[string]any{"action": "global_action", "global_action": "home"})
	if err != nil || ga.RpcAction != "global_action" || ga.Args["action"] != "home" {
		t.Fatalf("unexpected global_action resolve: %+v err=%v", ga, err)
	}
	la, err := resolvePhoneToolCall("phone_act", map[string]any{"action": "launch_app", "app": "Settings"})
	if err != nil || la.RpcAction != "open_app" || la.Args["app"] != "Settings" {
		t.Fatalf("unexpected launch_app resolve: %+v err=%v", la, err)
	}
	ca, err := resolvePhoneToolCall("phone_act", map[string]any{"action": "clipboard", "clipboard_action": "read"})
	if err != nil || ca.RpcAction != "clipboard" || ca.Args["action"] != "read" {
		t.Fatalf("unexpected clipboard resolve: %+v err=%v", ca, err)
	}

	// Implicit batch call forwards action=batch with disambiguated steps.
	reqCall, _ := http.NewRequest(http.MethodPost, ts.URL+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"phone_act","arguments":{"steps":[{"action":"click","x":12.6,"y":34.2},{"action":"clipboard","clipboard_action":"read"}]}}}`))
	reqCall.Header.Set("Content-Type", "application/json")
	reqCall.Header.Set("Authorization", "Bearer top-secret")
	respCall, err := http.DefaultClient.Do(reqCall)
	if err != nil {
		t.Fatal(err)
	}
	defer respCall.Body.Close()
	if lastAction != "batch" {
		t.Fatalf("expected bridge action=batch, got %q", lastAction)
	}
	steps, ok := lastParams["steps"].([]any)
	if !ok || len(steps) != 2 {
		t.Fatalf("expected 2 normalized steps, got %+v", lastParams)
	}
	s0 := steps[0].(map[string]any)
	if s0["x"] != float64(13) || s0["y"] != float64(34) {
		t.Fatalf("expected rounded coords in step 0, got %+v", s0)
	}
	s1 := steps[1].(map[string]any)
	if s1["action"] != "clipboard" || s1["clipboard_action"] != "read" {
		t.Fatalf("expected disambiguated clipboard step 1, got %+v", s1)
	}
}

func TestPhoneActBatchReadonlyAndTimeoutAndFileIntKeys(t *testing.T) {
	roBatch, err := resolvePhoneToolCall("phone_act", map[string]any{
		"steps": []any{
			map[string]any{"action": "status"},
			map[string]any{"action": "clipboard", "clipboard_action": "read"},
			map[string]any{"action": "files", "file_action": "stat", "path": "a.txt"},
		},
	})
	if err != nil || !isResolvedPhoneCallAllowedInReadonly(roBatch) {
		t.Fatalf("expected readonly batch allowed: %+v err=%v", roBatch, err)
	}

	mutBatch, err := resolvePhoneToolCall("phone_act", map[string]any{
		"actions": []any{
			map[string]any{"action": "status"},
			map[string]any{"action": "click", "x": 1, "y": 2},
		},
	})
	if err != nil || isResolvedPhoneCallAllowedInReadonly(mutBatch) {
		t.Fatalf("expected mutating batch blocked in readonly: %+v err=%v", mutBatch, err)
	}

	if _, err := resolvePhoneToolCall("phone_act", map[string]any{
		"steps":   []any{map[string]any{"action": "status"}},
		"actions": []any{map[string]any{"action": "status"}},
	}); err == nil {
		t.Fatal("expected conflicting steps and actions to fail")
	}

	if _, err := resolvePhoneToolCall("phone_act", map[string]any{
		"steps": []any{map[string]any{"action": "screenshot"}, map[string]any{"action": "status"}},
	}); err == nil {
		t.Fatal("expected non-final screenshot step to fail")
	}

	if _, err := resolvePhoneToolCall("phone_act", map[string]any{
		"steps": []any{map[string]any{"action": "status", "steps": []any{}}},
	}); err == nil {
		t.Fatal("expected nested steps to fail")
	}

	if got := computeRPCTimeout("batch", map[string]any{"steps": make([]any, 10)}); got != 90*time.Second {
		t.Fatalf("expected 90s batch timeout for 10 steps, got %v", got)
	}
	if got := computeRPCTimeout("batch", map[string]any{"steps": make([]any, 20)}); got != 120*time.Second {
		t.Fatalf("expected 120s clamped batch timeout for 20 steps, got %v", got)
	}
	if got := computeRPCTimeout("wait", map[string]any{"timeout_ms": float64(45000)}); got != 55*time.Second {
		t.Fatalf("expected 55s wait timeout, got %v", got)
	}

	fileArgs := normalizePhoneToolArgs("phone_files", map[string]any{
		"action":    "read",
		"offset":    float64(1024.4),
		"max_bytes": float64(4096.6),
	})
	if fileArgs["offset"] != int64(1024) || fileArgs["max_bytes"] != int64(4097) {
		t.Fatalf("expected offset/max_bytes coerced to int64, got %+v", fileArgs)
	}
}

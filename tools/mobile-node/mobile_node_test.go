package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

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

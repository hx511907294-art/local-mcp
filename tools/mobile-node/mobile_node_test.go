package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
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

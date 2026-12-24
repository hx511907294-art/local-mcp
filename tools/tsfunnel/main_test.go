package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
)

func TestNormalizeTargetURL(t *testing.T) {
	u, err := normalizeTargetURL("http://127.0.0.1:8787")
	if err != nil || u.String() != "http://127.0.0.1:8787" {
		t.Fatalf("unexpected result: %v, err=%v", u, err)
	}
	u2, err := normalizeTargetURL("127.0.0.1:9000")
	if err != nil || u2.String() != "http://127.0.0.1:9000" {
		t.Fatalf("expected http scheme added, got %v, err=%v", u2, err)
	}
	if _, err := normalizeTargetURL("ftp://127.0.0.1:21"); err == nil {
		t.Fatalf("expected non-http scheme error")
	}
	if _, err := normalizeTargetURL(""); err == nil {
		t.Fatalf("expected empty target error")
	}
}

func TestSanitizeHostname(t *testing.T) {
	if got := sanitizeHostname("LocalMCP_Win-01!"); got != "localmcp-win-01" {
		t.Fatalf("unexpected hostname: %q", got)
	}
	if got := sanitizeHostname("---"); got != "localmcp" {
		t.Fatalf("expected fallback hostname, got %q", got)
	}
	long := sanitizeHostname(strings.Repeat("a", 80))
	if len(long) != 63 {
		t.Fatalf("expected max 63 chars, got %d", len(long))
	}
}

func TestClassifyFunnelErrorAndPrereq(t *testing.T) {
	if got := classifyFunnelError(errors.New("Funnel not available; HTTPS must be enabled. See https://tailscale.com/s/https.")); got != "https_disabled" {
		t.Fatalf("expected https_disabled, got %q", got)
	}
	if got := classifyFunnelError(errors.New(`Funnel not available; "funnel" node attribute not set. See https://tailscale.com/s/no-funnel.`)); got != "funnel_disabled" {
		t.Fatalf("expected funnel_disabled, got %q", got)
	}
	if got := classifyFunnelError(errors.New("dial tcp timeout")); got != "other" {
		t.Fatalf("expected other, got %q", got)
	}

	noMagicDNS := &ipnstate.Status{
		CurrentTailnet: &ipnstate.TailnetStatus{MagicDNSEnabled: false},
	}
	if code, _ := classifyFunnelPrereq(noMagicDNS); code != "https_disabled" {
		t.Fatalf("expected https_disabled without MagicDNS, got %q", code)
	}

	httpsOff := &ipnstate.Status{
		CurrentTailnet: &ipnstate.TailnetStatus{MagicDNSEnabled: true},
		Self:           &ipnstate.PeerStatus{CapMap: tailcfg.NodeCapMap{}},
	}
	if code, _ := classifyFunnelPrereq(httpsOff); code != "https_disabled" {
		t.Fatalf("expected https_disabled without HTTPS cap, got %q", code)
	}

	funnelOff := &ipnstate.Status{
		CurrentTailnet: &ipnstate.TailnetStatus{MagicDNSEnabled: true},
		CertDomains:    []string{"node.tail.ts.net"},
		Self: &ipnstate.PeerStatus{
			CapMap: tailcfg.NodeCapMap{
				nodecap.HTTPS: nil,
			},
		},
	}
	if code, _ := classifyFunnelPrereq(funnelOff); code != "funnel_disabled" {
		t.Fatalf("expected funnel_disabled without Funnel cap, got %q", code)
	}

	allReady := &ipnstate.Status{
		CurrentTailnet: &ipnstate.TailnetStatus{MagicDNSEnabled: true},
		CertDomains:    []string{"node.tail.ts.net"},
		Self: &ipnstate.PeerStatus{
			CapMap: tailcfg.NodeCapMap{
				nodecap.HTTPS:       nil,
				nodecap.Funnel:      nil,
				nodecap.FunnelPorts + "?ports=443,8443,10000": nil,
			},
		},
	}
	if code, msg := classifyFunnelPrereq(allReady); code != "" {
		t.Fatalf("expected ready prereqs, got code=%q msg=%q", code, msg)
	}
}

func TestReverseProxyFlushAndForwardedHeaders(t *testing.T) {
	var gotProto, gotHost, gotXFF string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotProto = r.Header.Get("X-Forwarded-Proto")
		gotHost = r.Header.Get("X-Forwarded-Host")
		gotXFF = r.Header.Get("X-Forwarded-For")
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: ok\n\n")
	}))
	defer backend.Close()

	target, err := normalizeTargetURL(backend.URL)
	if err != nil {
		t.Fatal(err)
	}
	proxy := newReverseProxy(target)
	if proxy.FlushInterval != -1 {
		t.Fatalf("expected FlushInterval -1, got %v", proxy.FlushInterval)
	}

	req := httptest.NewRequest(http.MethodGet, "https://localmcp-test.tail.ts.net/mcp", nil)
	req.Host = "localmcp-test.tail.ts.net"
	req.RemoteAddr = "198.51.100.10:443"
	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if gotProto != "https" {
		t.Fatalf("expected X-Forwarded-Proto https, got %q", gotProto)
	}
	if gotHost != "localmcp-test.tail.ts.net" {
		t.Fatalf("expected X-Forwarded-Host localmcp-test.tail.ts.net, got %q", gotHost)
	}
	if gotXFF == "" {
		t.Fatalf("expected non-empty X-Forwarded-For")
	}
}

func TestEmitterDeduplicatesAuthURLAndWritesJSONLines(t *testing.T) {
	var buf bytes.Buffer
	em := newEventEmitter(&buf)
	em.emitAuthURL("https://login.tailscale.com/a/111")
	em.emitAuthURL("https://login.tailscale.com/a/111")
	em.emitConnected("box.tail.ts.net", []string{"100.64.0.1"})
	em.emitReady("https://box.tail.ts.net")

	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 deduplicated JSON lines, got %d: %s", len(lines), buf.String())
	}
	var first, last eventPayload
	if err := json.Unmarshal([]byte(lines[0]), &first); err != nil {
		t.Fatal(err)
	}
	if first.Event != "auth_url" || first.URL != "https://login.tailscale.com/a/111" {
		t.Fatalf("unexpected first event: %+v", first)
	}
	if err := json.Unmarshal([]byte(lines[2]), &last); err != nil {
		t.Fatal(err)
	}
	if last.Event != "ready" || last.URL != "https://box.tail.ts.net" || !last.Funnel {
		t.Fatalf("unexpected ready event: %+v", last)
	}
}

func TestSelectAndroidInterfacesAvoidsNetlinkAndHandlesHandoff(t *testing.T) {
	snapshot := `[
		{"name":"wlan0","index":12,"mtu":1500,"up":true,"broadcast":true,"multicast":true,"addrs":["192.168.18.55/24","fe80::1/64"]}
	]`
	// Matching live outbound IP keeps rich Java snapshot and guarantees non-nil AltAddrs.
	ifaces, inferred := selectAndroidInterfaces(snapshot, func(network, _ string) (netip.Addr, bool) {
		if network == "udp4" {
			return netip.MustParseAddr("192.168.18.55"), true
		}
		return netip.Addr{}, false
	})
	if inferred != "wlan0" {
		t.Fatalf("expected inferred wlan0, got %q", inferred)
	}
	if len(ifaces) < 2 {
		t.Fatalf("expected loopback + wlan0, got %d", len(ifaces))
	}
	for _, ifc := range ifaces {
		if ifc.Interface == nil || ifc.AltAddrs == nil {
			t.Fatalf("every interface must have non-nil Interface and AltAddrs: %+v", ifc)
		}
	}

	// Wi-Fi -> 5G handoff (live outbound IP differs from stale startup snapshot) switches to synthetic interface.
	handoffIfaces, handoffIf := selectAndroidInterfaces(snapshot, func(network, _ string) (netip.Addr, bool) {
		if network == "udp4" {
			return netip.MustParseAddr("10.12.34.56"), true
		}
		return netip.Addr{}, false
	})
	if handoffIf != "android" {
		t.Fatalf("expected android fallback on IP handoff, got %q", handoffIf)
	}
	found5G := false
	for _, ifc := range handoffIfaces {
		if ifc.Name == "android" && len(ifc.AltAddrs) == 1 && ifc.AltAddrs[0].String() == "10.12.34.56/32" {
			found5G = true
		}
	}
	if !found5G {
		t.Fatalf("expected live 5G address in synthetic interface, got %+v", handoffIfaces)
	}

	// Malformed JSON and offline probe gracefully fall back to loopback without error.
	offlineIfaces, offlineIf := selectAndroidInterfaces("{bad-json", func(string, string) (netip.Addr, bool) {
		return netip.Addr{}, false
	})
	if offlineIf != "" || len(offlineIfaces) != 1 || offlineIfaces[0].Name != "lo" {
		t.Fatalf("expected loopback-only offline fallback, got if=%q ifaces=%+v", offlineIf, offlineIfaces)
	}
}

func TestSanitizeDiagTextRedactsSecrets(t *testing.T) {
	raw := "failed\nwith tskey-auth-secret123 Bearer abc.def.ghi token=tok999 secret: \"s3cr3t\" eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345 -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"
	got := sanitizeDiagText(raw)
	for _, leaked := range []string{"tskey-auth-secret123", "abc.def.ghi", "tok999", "s3cr3t", "signature12345", "BEGIN PRIVATE KEY"} {
		if strings.Contains(got, leaked) {
			t.Fatalf("expected %q redacted, got %q", leaked, got)
		}
	}
	if !strings.Contains(got, "[REDACTED]") {
		t.Fatalf("expected [REDACTED] placeholder, got %q", got)
	}
	long := sanitizeDiagText(strings.Repeat("x", 400))
	if len([]rune(long)) != maxDiagTextRunes+3 || !strings.HasSuffix(long, "...") {
		t.Fatalf("expected truncated string length %d with ..., got len=%d", maxDiagTextRunes+3, len([]rune(long)))
	}
}

func TestProvisionCertWithRetrySucceedsAfterTransientFailure(t *testing.T) {
	var buf bytes.Buffer
	em := newEventEmitter(&buf)
	calls := 0
	var logs []string
	err := provisionCertWithRetry(
		context.Background(),
		"phone.tail.ts.net",
		func(_ context.Context, _ string) error {
			calls++
			if calls < 3 {
				return errors.New("temporary network reset")
			}
			return nil
		},
		em,
		func(format string, args ...any) {
			logs = append(logs, fmt.Sprintf(format, args...))
		},
		certRetryOptions{
			maxAttempts:       4,
			perAttemptTimeout: time.Second,
			backoffs:          []time.Duration{time.Millisecond, time.Millisecond},
		},
	)
	if err != nil {
		t.Fatalf("expected retry success, got %v", err)
	}
	if calls != 3 {
		t.Fatalf("expected 3 attempts, got %d", calls)
	}
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 1 {
		t.Fatalf("expected 1 emitted event, got %d: %s", len(lines), buf.String())
	}
	var ev eventPayload
	if err := json.Unmarshal([]byte(lines[0]), &ev); err != nil {
		t.Fatal(err)
	}
	if ev.Event != "cert_ready" || ev.FQDN != "phone.tail.ts.net" {
		t.Fatalf("unexpected event: %+v", ev)
	}
	if len(logs) != 3 {
		t.Fatalf("expected 2 failure logs + 1 ready log, got %v", logs)
	}
}

func TestProvisionCertWithRetryExhaustedEmitsSanitizedCertError(t *testing.T) {
	var buf bytes.Buffer
	em := newEventEmitter(&buf)
	calls := 0
	err := provisionCertWithRetry(
		context.Background(),
		"phone.tail.ts.net",
		func(_ context.Context, _ string) error {
			calls++
			return errors.New("ACME order failed tskey-auth-leak123 token=badtok")
		},
		em,
		nil,
		certRetryOptions{
			maxAttempts:       3,
			perAttemptTimeout: time.Second,
			backoffs:          []time.Duration{time.Millisecond},
		},
	)
	if err == nil {
		t.Fatalf("expected error after retries exhausted")
	}
	if calls != 3 {
		t.Fatalf("expected 3 attempts, got %d", calls)
	}
	var ev eventPayload
	if err := json.Unmarshal(bytes.TrimSpace(buf.Bytes()), &ev); err != nil {
		t.Fatal(err)
	}
	if ev.Event != "cert_error" || ev.Code != "cert_error" || ev.FQDN != "phone.tail.ts.net" {
		t.Fatalf("unexpected cert_error event: %+v", ev)
	}
	if strings.Contains(ev.Message, "tskey-auth-leak123") || strings.Contains(ev.Message, "badtok") {
		t.Fatalf("expected secrets redacted in cert_error message, got %q", ev.Message)
	}
}

func TestProvisionCertWithRetryStopsEarlyOnPermanentError(t *testing.T) {
	var buf bytes.Buffer
	em := newEventEmitter(&buf)
	calls := 0
	err := provisionCertWithRetry(
		context.Background(),
		"phone.tail.ts.net",
		func(_ context.Context, _ string) error {
			calls++
			return errors.New("429 Too Many Requests: rate limit exceeded")
		},
		em,
		nil,
		certRetryOptions{
			maxAttempts:       4,
			perAttemptTimeout: time.Second,
			backoffs:          []time.Duration{50 * time.Millisecond},
		},
	)
	if err == nil {
		t.Fatalf("expected permanent error returned")
	}
	if calls != 1 {
		t.Fatalf("expected immediate stop after 1 attempt, got %d", calls)
	}
	var ev eventPayload
	if err := json.Unmarshal(bytes.TrimSpace(buf.Bytes()), &ev); err != nil {
		t.Fatal(err)
	}
	if ev.Event != "cert_error" {
		t.Fatalf("expected cert_error event, got %+v", ev)
	}
}

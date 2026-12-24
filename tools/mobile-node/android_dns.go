// Android DNS discovery & DoH fallback adapted from x500x/local-mcp-go (Apache-2.0).
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var defaultAndroidFallbackDNS = []string{
	"223.5.5.5:53",
	"119.29.29.29:53",
	"1.1.1.1:53",
	"8.8.8.8:53",
}

// Minimal DNS query for root NS (ID=0x1234).
var dnsRootProbePacket = []byte{
	0x12, 0x34, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00,
	0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01,
}

func normalizeDNSAddr(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(s, "[") {
		if host, port, err := net.SplitHostPort(s); err == nil {
			if ip := net.ParseIP(host); ip != nil && port != "" {
				return net.JoinHostPort(ip.String(), port)
			}
		}
		trimmed := strings.Trim(s, "[]")
		if ip := net.ParseIP(trimmed); ip != nil {
			return net.JoinHostPort(ip.String(), "53")
		}
		return ""
	}
	if ip := net.ParseIP(s); ip != nil {
		return net.JoinHostPort(ip.String(), "53")
	}
	if host, port, err := net.SplitHostPort(s); err == nil {
		if ip := net.ParseIP(host); ip != nil && port != "" {
			return net.JoinHostPort(ip.String(), port)
		}
	}
	return ""
}

func parseResolvConfNameservers(path string) []string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var out []string
	for _, line := range strings.Split(string(raw), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, ";") {
			continue
		}
		fields := strings.Fields(trimmed)
		if len(fields) >= 2 && strings.EqualFold(fields[0], "nameserver") {
			if addr := normalizeDNSAddr(fields[1]); addr != "" {
				out = append(out, addr)
			}
		}
	}
	return out
}

func resolveAndroidDNSServers() []string {
	var servers []string
	seen := make(map[string]struct{})
	add := func(raw string) {
		addr := normalizeDNSAddr(raw)
		if addr == "" {
			return
		}
		if _, ok := seen[addr]; ok {
			return
		}
		seen[addr] = struct{}{}
		servers = append(servers, addr)
	}

	if envDNS := strings.TrimSpace(os.Getenv("LOCALMCP_DNS_SERVERS")); envDNS != "" {
		for _, part := range strings.FieldsFunc(envDNS, func(r rune) bool {
			return r == ',' || r == ';' || r == ' ' || r == '\t'
		}) {
			add(part)
		}
	}

	if prefix := strings.TrimSpace(os.Getenv("PREFIX")); prefix != "" {
		for _, s := range parseResolvConfNameservers(filepath.Join(prefix, "etc", "resolv.conf")) {
			add(s)
		}
	}
	for _, s := range parseResolvConfNameservers("/data/data/com.termux/files/usr/etc/resolv.conf") {
		add(s)
	}

	if getprop, err := exec.LookPath("getprop"); err == nil {
		for _, prop := range []string{"net.dns1", "net.dns2", "net.dns3", "net.dns4"} {
			ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
			out, err := exec.CommandContext(ctx, getprop, prop).Output()
			cancel()
			if err == nil {
				add(string(out))
			}
		}
	}

	if ipBin, err := exec.LookPath("ip"); err == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
		out, err := exec.CommandContext(ctx, ipBin, "route", "show", "table", "all").Output()
		cancel()
		if err == nil {
			for _, line := range strings.Split(string(out), "\n") {
				fields := strings.Fields(line)
				if len(fields) >= 3 && fields[0] == "default" && fields[1] == "via" {
					if ip := net.ParseIP(fields[2]); ip != nil && ip.To4() != nil {
						add(ip.String())
					}
				}
			}
		}
	}

	for _, fb := range defaultAndroidFallbackDNS {
		add(fb)
	}
	return servers
}

func probeWorkingDNS(ctx context.Context, servers []string) string {
	if len(servers) == 0 {
		return ""
	}
	probeCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()

	ch := make(chan string, len(servers))
	var wg sync.WaitGroup
	for _, srv := range servers {
		wg.Add(1)
		go func(addr string) {
			defer wg.Done()
			d := net.Dialer{Timeout: 1200 * time.Millisecond}
			conn, err := d.DialContext(probeCtx, "udp", addr)
			if err != nil {
				return
			}
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(1200 * time.Millisecond))
			if _, err := conn.Write(dnsRootProbePacket); err != nil {
				return
			}
			buf := make([]byte, 512)
			n, err := conn.Read(buf)
			if err == nil && n >= 12 && buf[0] == 0x12 && buf[1] == 0x34 {
				select {
				case ch <- addr:
				default:
				}
			}
		}(srv)
	}
	go func() {
		wg.Wait()
		close(ch)
	}()

	select {
	case winner, ok := <-ch:
		if ok && winner != "" {
			return winner
		}
	case <-probeCtx.Done():
	}
	return ""
}

// ConfigureAndroidDNS configures net.DefaultResolver when /etc/resolv.conf is absent
// so Go's pure resolver does not fall back to dead [::1]:53 on Android.
func ConfigureAndroidDNS() {
	if runtime.GOOS != "android" && runtime.GOOS != "linux" {
		return
	}
	explicit := strings.TrimSpace(os.Getenv("LOCALMCP_DNS_SERVERS")) != ""
	if !explicit && runtime.GOOS != "android" {
		if len(parseResolvConfNameservers("/etc/resolv.conf")) > 0 {
			return
		}
	}

	servers := resolveAndroidDNSServers()
	if len(servers) == 0 {
		return
	}

	var (
		mu          sync.Mutex
		cachedAddr  string
		cachedUntil time.Time
		rrCounter   atomic.Uint64
	)

	pickServer := func(ctx context.Context) string {
		now := time.Now()
		mu.Lock()
		if cachedAddr != "" && now.Before(cachedUntil) {
			addr := cachedAddr
			mu.Unlock()
			return addr
		}
		mu.Unlock()

		winner := probeWorkingDNS(ctx, servers)
		if winner != "" {
			mu.Lock()
			cachedAddr = winner
			cachedUntil = time.Now().Add(60 * time.Second)
			mu.Unlock()
			return winner
		}
		return servers[int(rrCounter.Add(1)-1)%len(servers)]
	}

	dialer := &net.Dialer{Timeout: 3 * time.Second}
	net.DefaultResolver = &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			srv := pickServer(ctx)
			return dialer.DialContext(ctx, network, srv)
		},
	}
}

func isPublicIPv4(raw string) bool {
	ip := net.ParseIP(strings.TrimSpace(raw))
	if ip == nil {
		return false
	}
	v4 := ip.To4()
	if v4 == nil {
		return false
	}
	if v4.IsLoopback() || v4.IsPrivate() || v4.IsLinkLocalUnicast() || v4.IsLinkLocalMulticast() || v4.IsUnspecified() {
		return false
	}
	// Exclude CGNAT 100.64.0.0/10 and FakeIP 198.18.0.0/15.
	if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
		return false
	}
	if v4[0] == 198 && (v4[1] == 18 || v4[1] == 19) {
		return false
	}
	return true
}

func resolvePublicIPv4ViaDoH(ctx context.Context, host string) ([]string, error) {
	endpoints := []string{
		"https://223.5.5.5/resolve?name=" + url.QueryEscape(host) + "&type=A",
		"https://1.1.1.1/dns-query?name=" + url.QueryEscape(host) + "&type=A",
	}
	raceCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	type dohResult struct {
		ips []string
		err error
	}
	ch := make(chan dohResult, len(endpoints))
	client := &http.Client{Timeout: 5 * time.Second}
	for _, ep := range endpoints {
		go func(endpoint string) {
			req, err := http.NewRequestWithContext(raceCtx, http.MethodGet, endpoint, nil)
			if err != nil {
				ch <- dohResult{err: err}
				return
			}
			req.Header.Set("Accept", "application/dns-json")
			resp, err := client.Do(req)
			if err != nil {
				ch <- dohResult{err: err}
				return
			}
			body, readErr := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
			resp.Body.Close()
			if readErr != nil || resp.StatusCode != http.StatusOK {
				ch <- dohResult{err: fmt.Errorf("DoH %s status %d", endpoint, resp.StatusCode)}
				return
			}
			var parsed struct {
				Answer []struct {
					Type int    `json:"type"`
					Data string `json:"data"`
				} `json:"Answer"`
			}
			if err := json.Unmarshal(body, &parsed); err != nil {
				ch <- dohResult{err: err}
				return
			}
			var ips []string
			for _, ans := range parsed.Answer {
				if ans.Type == 1 && isPublicIPv4(ans.Data) {
					ips = append(ips, strings.TrimSpace(ans.Data))
				}
			}
			if len(ips) > 0 {
				ch <- dohResult{ips: ips}
				return
			}
			ch <- dohResult{err: fmt.Errorf("no public IPv4 found via DoH %s for %s", endpoint, host)}
		}(ep)
	}

	var lastErr error
	for i := 0; i < len(endpoints); i++ {
		res := <-ch
		if len(res.ips) > 0 {
			cancel()
			return res.ips, nil
		}
		if res.err != nil {
			lastErr = res.err
		}
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("no public IPv4 found via DoH for %s", host)
	}
	return nil, lastErr
}

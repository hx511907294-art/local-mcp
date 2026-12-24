//go:build android || linux

// Android DNS bootstrap adapted from x500x/local-mcp-go (Apache-2.0).
package main

import (
	"context"
	"net"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"time"

	"tailscale.com/feature/androiddns"
	"tailscale.com/net/dnscache"
)

func installDNSResolver(dialFn func(ctx context.Context, network, address string) (net.Conn, error)) {
	// Mutate net.DefaultResolver and dnscache.Get().Forward IN PLACE because
	// tailscale.com packages (e.g. logpolicy.logDNSCache) copy the Forward
	// pointer at init time before main() runs.
	net.DefaultResolver.PreferGo = true
	net.DefaultResolver.Dial = dialFn
	if fwd := dnscache.Get().Forward; fwd != nil {
		fwd.PreferGo = true
		fwd.Dial = dialFn
	} else {
		dnscache.Get().Forward = net.DefaultResolver
	}
}

func dnsproxydAvailable() bool {
	c, err := net.DialTimeout("unix", "/dev/socket/dnsproxyd", 2*time.Second)
	if err != nil {
		return false
	}
	_ = c.Close()
	return true
}

var androidFallbackDNS = []string{"223.5.5.5:53", "119.29.29.29:53", "1.1.1.1:53", "8.8.8.8:53"}

func normalizeAddr(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if ip := net.ParseIP(strings.Trim(s, "[]")); ip != nil {
		return net.JoinHostPort(ip.String(), "53")
	}
	if host, port, err := net.SplitHostPort(s); err == nil && net.ParseIP(host) != nil && port != "" {
		return net.JoinHostPort(host, port)
	}
	return ""
}

func configureAndroidDNS() {
	if !onAndroidRuntime() {
		return
	}
	// Prefer Android's dnsproxyd unix socket (same path bionic getaddrinfo uses):
	// works under Android 15 SELinux/BPF rules that can return EPERM on raw UDP:53
	// and preserves Private DNS, carrier IPv6-only DNS, and local proxy/FakeIP DNS.
	if dnsproxydAvailable() {
		if r := androiddns.NewResolver(); r != nil && r.Dial != nil {
			installDNSResolver(r.Dial)
			return
		}
	}
	var (
		servers         []string
		explicitServers []string
	)
	seen := make(map[string]struct{})
	add := func(raw string, explicit bool) {
		a := normalizeAddr(raw)
		if a == "" {
			return
		}
		if _, ok := seen[a]; ok {
			return
		}
		seen[a] = struct{}{}
		servers = append(servers, a)
		if explicit {
			explicitServers = append(explicitServers, a)
		}
	}
	for _, p := range strings.FieldsFunc(os.Getenv("LOCALMCP_DNS_SERVERS"), func(r rune) bool {
		return r == ',' || r == ';' || r == ' ' || r == '\t'
	}) {
		add(p, true)
	}
	if getprop, err := exec.LookPath("getprop"); err == nil {
		for _, prop := range []string{"net.dns1", "net.dns2", "net.dns3", "net.dns4"} {
			ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
			out, err := exec.CommandContext(ctx, getprop, prop).Output()
			cancel()
			if err == nil {
				add(string(out), true)
			}
		}
	}
	for _, fb := range androidFallbackDNS {
		add(fb, false)
	}
	pool := servers
	if len(explicitServers) > 0 {
		// Prefer the active Android network's DNS servers so split-horizon LAN
		// and local proxy/FakeIP DNS (e.g. emulator 10.0.2.3) are never bypassed.
		pool = explicitServers
	}
	if len(pool) == 0 {
		return
	}
	var idx atomic.Uint64
	dialer := &net.Dialer{Timeout: 3 * time.Second}
	dialFn := func(ctx context.Context, network, _ string) (net.Conn, error) {
		srv := pool[int(idx.Add(1)-1)%len(pool)]
		return dialer.DialContext(ctx, network, srv)
	}
	installDNSResolver(dialFn)
}

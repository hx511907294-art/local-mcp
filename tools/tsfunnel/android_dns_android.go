//go:build android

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
)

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
	var servers []string
	seen := make(map[string]struct{})
	add := func(raw string) {
		a := normalizeAddr(raw)
		if a == "" {
			return
		}
		if _, ok := seen[a]; ok {
			return
		}
		seen[a] = struct{}{}
		servers = append(servers, a)
	}
	for _, p := range strings.FieldsFunc(os.Getenv("LOCALMCP_DNS_SERVERS"), func(r rune) bool {
		return r == ',' || r == ';' || r == ' ' || r == '\t'
	}) {
		add(p)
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
	for _, fb := range androidFallbackDNS {
		add(fb)
	}
	if len(servers) == 0 {
		return
	}
	var idx atomic.Uint64
	dialer := &net.Dialer{Timeout: 3 * time.Second}
	net.DefaultResolver = &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			srv := servers[int(idx.Add(1)-1)%len(servers)]
			return dialer.DialContext(ctx, network, srv)
		},
	}
}

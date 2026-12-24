package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

var (
	tunnlGgURLRe      = regexp.MustCompile(`https://[a-zA-Z0-9.-]+\.tunnl\.gg\b`)
	localhostRunURLRe = regexp.MustCompile(`https://[a-zA-Z0-9.-]+\.(?:lhr\.life|localhost\.run)\b`)
	sshKnownHostsMu   sync.Mutex
	sshReservedHosts  = map[string]struct{}{
		"tunnl.gg":            {},
		"www.tunnl.gg":        {},
		"docs.tunnl.gg":       {},
		"status.tunnl.gg":     {},
		"admin.tunnl.gg":      {},
		"proxy.tunnl.gg":      {},
		"api.tunnl.gg":        {},
		"localhost.run":       {},
		"admin.localhost.run": {},
		"www.localhost.run":   {},
		"docs.localhost.run":  {},
		"status.localhost.run": {},
		"twitter.localhost.run": {},
		"api.localhost.run":   {},
		"app.localhost.run":   {},
		"blog.localhost.run":  {},
	}
)

func extractSSHTunnelURL(mode, line string) string {
	spec, ok := getSSHTunnelSpec(mode)
	if !ok || line == "" {
		return ""
	}
	matches := spec.urlRe.FindAllString(line, -1)
	for _, m := range matches {
		lower := strings.ToLower(strings.TrimRight(m, "."))
		host := strings.TrimPrefix(lower, "https://")
		if host == "" || strings.Contains(host, "/") {
			continue
		}
		if _, reserved := sshReservedHosts[host]; reserved {
			continue
		}
		if mode == tunnelModeTunnlGG {
			if !strings.HasSuffix(host, ".tunnl.gg") || host == ".tunnl.gg" {
				continue
			}
		} else if mode == tunnelModeLocalhostRun {
			if !strings.HasSuffix(host, ".lhr.life") && !strings.HasSuffix(host, ".localhost.run") {
				continue
			}
			if host == ".lhr.life" || host == ".localhost.run" {
				continue
			}
		}
		return lower
	}
	return ""
}

type sshTunnelSpec struct {
	mode  string
	addr  string
	user  string
	urlRe *regexp.Regexp
}

func getSSHTunnelSpec(mode string) (sshTunnelSpec, bool) {
	switch mode {
	case tunnelModeTunnlGG:
		return sshTunnelSpec{
			mode:  tunnelModeTunnlGG,
			addr:  "proxy.tunnl.gg:22",
			user:  "tunnl",
			urlRe: tunnlGgURLRe,
		}, true
	case tunnelModeLocalhostRun:
		return sshTunnelSpec{
			mode:  tunnelModeLocalhostRun,
			addr:  "localhost.run:2222",
			user:  "nokey",
			urlRe: localhostRunURLRe,
		}, true
	default:
		return sshTunnelSpec{}, false
	}
}

// buildTOFUHostKeyCallback pins the remote SHA-256 host key fingerprint on first use
// inside <artifactDir>/ssh-known-hosts.json (mode 0600) and rejects any subsequent change.
func buildTOFUHostKeyCallback(artifactDir string) ssh.HostKeyCallback {
	knownPath := ""
	if artifactDir != "" {
		knownPath = filepath.Join(artifactDir, "ssh-known-hosts.json")
	}
	return func(hostname string, _ net.Addr, key ssh.PublicKey) error {
		fp := ssh.FingerprintSHA256(key)
		if knownPath == "" {
			return fmt.Errorf("ssh known hosts directory unavailable for %s", hostname)
		}
		sshKnownHostsMu.Lock()
		defer sshKnownHostsMu.Unlock()

		hosts := map[string]string{}
		if raw, err := os.ReadFile(knownPath); err == nil {
			_ = json.Unmarshal(raw, &hosts)
		}
		if pinned, ok := hosts[hostname]; ok && pinned != "" {
			if subtle.ConstantTimeCompare([]byte(pinned), []byte(fp)) != 1 {
				return fmt.Errorf("SSH host key mismatch for %s (pinned=%s, got=%s)", hostname, pinned, fp)
			}
			return nil
		}
		hosts[hostname] = fp
		if err := os.MkdirAll(artifactDir, 0o700); err != nil {
			return fmt.Errorf("create ssh known hosts dir failed: %w", err)
		}
		encoded, err := json.MarshalIndent(hosts, "", "  ")
		if err != nil {
			return err
		}
		tmp := knownPath + ".tmp"
		if err := os.WriteFile(tmp, encoded, 0o600); err != nil {
			return fmt.Errorf("persist ssh host key failed: %w", err)
		}
		if err := os.Rename(tmp, knownPath); err != nil {
			_ = os.Remove(tmp)
			return fmt.Errorf("commit ssh host key failed: %w", err)
		}
		return nil
	}
}

func runSSHTunnelOnce(ctx context.Context, artifactDir string, spec sshTunnelSpec, localPort int, onURL func(string), onLog func(string)) error {
	dialer := &net.Dialer{Timeout: 12 * time.Second, KeepAlive: 20 * time.Second}
	rawConn, err := dialer.DialContext(ctx, "tcp", spec.addr)
	if err != nil {
		return fmt.Errorf("ssh dial %s failed: %w", spec.addr, err)
	}
	defer rawConn.Close()

	cfg := &ssh.ClientConfig{
		User:            spec.user,
		Auth:            []ssh.AuthMethod{},
		HostKeyCallback: buildTOFUHostKeyCallback(artifactDir),
		Timeout:         15 * time.Second,
	}
	c, chans, reqs, err := ssh.NewClientConn(rawConn, spec.addr, cfg)
	if err != nil {
		return fmt.Errorf("ssh handshake %s failed: %w", spec.addr, err)
	}
	client := ssh.NewClient(c, chans, reqs)
	defer client.Close()

	tunnelCtx, cancelTunnel := context.WithCancel(ctx)
	defer cancelTunnel()

	go func() {
		<-tunnelCtx.Done()
		_ = client.Close()
	}()

	// Periodic SSH keepalive so mobile NAT / Wi-Fi power-save does not leave dead tunnels.
	go func() {
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		misses := 0
		for {
			select {
			case <-tunnelCtx.Done():
				return
			case <-ticker.C:
				if _, _, kaErr := client.SendRequest("keepalive@openssh.com", true, nil); kaErr != nil {
					misses++
					if misses >= 2 {
						_ = client.Close()
						return
					}
				} else {
					misses = 0
				}
			}
		}
	}()

	remoteLn, err := client.Listen("tcp", "0.0.0.0:80")
	if err != nil {
		remoteLn, err = client.Listen("tcp", "127.0.0.1:80")
		if err != nil {
			return fmt.Errorf("ssh remote forward failed: %w", err)
		}
	}
	defer remoteLn.Close()

	session, err := client.NewSession()
	if err != nil {
		return fmt.Errorf("ssh session failed: %w", err)
	}
	defer session.Close()

	stdout, _ := session.StdoutPipe()
	stderr, _ := session.StderrPipe()
	urlReady := make(chan struct{})
	var urlOnce sync.Once
	var urlMu sync.Mutex
	gotURL := false
	emitURL := func(u string) {
		urlMu.Lock()
		gotURL = true
		urlMu.Unlock()
		urlOnce.Do(func() { close(urlReady) })
		onURL(u)
	}

	var scanWG sync.WaitGroup
	scan := func(r io.Reader) {
		if r == nil {
			return
		}
		scanWG.Add(1)
		go func() {
			defer scanWG.Done()
			sc := bufio.NewScanner(r)
			sc.Buffer(make([]byte, 0, 16*1024), 128*1024)
			for sc.Scan() {
				line := sc.Text()
				if match := extractSSHTunnelURL(spec.mode, line); match != "" {
					emitURL(match)
				} else if onLog != nil && line != "" {
					onLog(line)
				}
			}
		}()
	}
	scan(stdout)
	scan(stderr)

	_ = session.Shell()

	timedOut := make(chan struct{}, 1)
	go func() {
		t := time.NewTimer(20 * time.Second)
		defer t.Stop()
		select {
		case <-urlReady:
			return
		case <-tunnelCtx.Done():
			return
		case <-t.C:
			select {
			case timedOut <- struct{}{}:
			default:
			}
			_ = client.Close()
		}
	}()

	for {
		remoteConn, err := remoteLn.Accept()
		if err != nil {
			cancelTunnel()
			scanWG.Wait()
			if ctx.Err() != nil {
				return nil
			}
			select {
			case <-timedOut:
				return fmt.Errorf("ssh tunnel %s timed out waiting for public URL", spec.mode)
			default:
			}
			urlMu.Lock()
			hasURL := gotURL
			urlMu.Unlock()
			if !hasURL {
				return fmt.Errorf("ssh tunnel %s closed before emitting public URL: %w", spec.mode, err)
			}
			return err
		}
		go proxyLoopback(remoteConn, localPort)
	}
}

func proxyLoopback(remote net.Conn, localPort int) {
	defer remote.Close()
	local, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", localPort), 5*time.Second)
	if err != nil {
		return
	}
	defer local.Close()

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(local, remote)
		if tc, ok := local.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(remote, local)
		if cw, ok := remote.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		}
	}()
	wg.Wait()
}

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
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

var (
	tunnlGgURLRe      = regexp.MustCompile(`https://[a-z0-9.-]+\.tunnl\.gg`)
	localhostRunURLRe = regexp.MustCompile(`https://[a-z0-9.-]+\.(?:lhr\.life|localhost\.run)`)
	sshKnownHostsMu   sync.Mutex
)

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

func runSSHTunnelOnce(ctx context.Context, artifactDir string, spec sshTunnelSpec, localPort int, onURL func(string)) error {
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

	go func() {
		<-ctx.Done()
		_ = client.Close()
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
				if match := spec.urlRe.FindString(sc.Text()); match != "" {
					onURL(match)
				}
			}
		}()
	}
	scan(stdout)
	scan(stderr)

	_ = session.Shell()

	for {
		remoteConn, err := remoteLn.Accept()
		if err != nil {
			scanWG.Wait()
			if ctx.Err() != nil {
				return nil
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
	go func() { defer wg.Done(); _, _ = io.Copy(local, remote) }()
	go func() { defer wg.Done(); _, _ = io.Copy(remote, local) }()
	wg.Wait()
}

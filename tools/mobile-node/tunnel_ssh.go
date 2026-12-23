package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"regexp"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

var (
	tunnlGgURLRe      = regexp.MustCompile(`https://[a-z0-9.-]+\.tunnl\.gg`)
	localhostRunURLRe = regexp.MustCompile(`https://[a-z0-9.-]+\.(?:lhr\.life|localhost\.run)`)
)

type sshTunnelSpec struct {
	mode    string
	addr    string
	user    string
	urlRe   *regexp.Regexp
	cmdArgs string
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

func runSSHTunnelOnce(ctx context.Context, spec sshTunnelSpec, localPort int, onURL func(string)) error {
	dialer := &net.Dialer{Timeout: 12 * time.Second, KeepAlive: 20 * time.Second}
	rawConn, err := dialer.DialContext(ctx, "tcp", spec.addr)
	if err != nil {
		return fmt.Errorf("ssh dial %s failed: %w", spec.addr, err)
	}
	defer rawConn.Close()

	// Ephemeral anonymous reverse-proxy tunnel services (tunnl.gg / localhost.run) do not publish pinned user keys.
	cfg := &ssh.ClientConfig{
		User:            spec.user,
		Auth:            []ssh.AuthMethod{},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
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

	// Accept forwarded HTTP connections and pipe directly to local loopback MCP server.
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

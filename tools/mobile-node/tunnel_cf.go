// Cloudflare Quick Tunnel Android DNS bypass adapted from x500x/local-mcp-go (Apache-2.0).
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

var (
	cfDashAuthURLRe   = regexp.MustCompile(`https://dash\.cloudflare\.com/[^\s"'<>]+`)
	cfCertBlockRe     = regexp.MustCompile(`-----BEGIN ARGO TUNNEL TOKEN-----([\s\S]+?)-----END ARGO TUNNEL TOKEN-----`)
	cfUUIDRe          = regexp.MustCompile(`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`)
	cfValidHostRe     = regexp.MustCompile(`^[a-z0-9.-]+$`)
	cfRegisteredLogRe = regexp.MustCompile(`(?i)registered tunnel connection`)
)

type quickTunnelCredentials struct {
	ID         string
	Hostname   string
	AccountTag string
	Secret     string
}

func provisionCloudflareQuickTunnel(ctx context.Context) (quickTunnelCredentials, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.trycloudflare.com/tunnel", bytes.NewReader([]byte("{}")))
	if err != nil {
		return quickTunnelCredentials{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "cloudflared/2026.11.2")

	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return quickTunnelCredentials{}, fmt.Errorf("request trycloudflare quick tunnel API failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if err != nil {
		return quickTunnelCredentials{}, fmt.Errorf("read trycloudflare response failed: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return quickTunnelCredentials{}, fmt.Errorf("trycloudflare API HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var payload struct {
		Success bool `json:"success"`
		Result  struct {
			ID         string `json:"id"`
			Hostname   string `json:"hostname"`
			AccountTag string `json:"account_tag"`
			Secret     string `json:"secret"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return quickTunnelCredentials{}, fmt.Errorf("parse trycloudflare response failed: %w", err)
	}
	if !payload.Success || payload.Result.ID == "" || payload.Result.Hostname == "" || payload.Result.AccountTag == "" || payload.Result.Secret == "" {
		return quickTunnelCredentials{}, fmt.Errorf("trycloudflare API returned incomplete credentials")
	}
	return quickTunnelCredentials{
		ID:         strings.TrimSpace(payload.Result.ID),
		Hostname:   strings.TrimSpace(payload.Result.Hostname),
		AccountTag: strings.TrimSpace(payload.Result.AccountTag),
		Secret:     strings.TrimSpace(payload.Result.Secret),
	}, nil
}

func resolveCloudflareEdgeAddrs(ctx context.Context) ([]string, error) {
	hosts := []string{"region1.v2.argotunnel.com", "region2.v2.argotunnel.com"}
	seen := make(map[string]struct{}, 8)
	out := make([]string, 0, 4)

	for _, host := range hosts {
		var regionIPs []string
		if addrs, err := net.DefaultResolver.LookupHost(ctx, host); err == nil {
			for _, a := range addrs {
				if isPublicIPv4(a) {
					regionIPs = append(regionIPs, strings.TrimSpace(a))
				}
			}
		}
		if len(regionIPs) == 0 {
			if dohIPs, err := resolvePublicIPv4ViaDoH(ctx, host); err == nil {
				regionIPs = append(regionIPs, dohIPs...)
			}
		}
		added := 0
		for _, ip := range regionIPs {
			addr := net.JoinHostPort(ip, "7844")
			if _, ok := seen[addr]; ok {
				continue
			}
			seen[addr] = struct{}{}
			out = append(out, addr)
			added++
			if added >= 2 {
				break
			}
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("failed to resolve Cloudflare argotunnel edge IPv4 addresses")
	}
	return out, nil
}

func writeCloudflareQuickFiles(artifactDir string, creds quickTunnelCredentials, localPort int) (string, error) {
	if err := os.MkdirAll(artifactDir, 0o700); err != nil {
		return "", err
	}
	credsPath := filepath.Join(artifactDir, "cf-quick-creds.json")
	cfgPath := filepath.Join(artifactDir, "cf-quick-config.yml")

	credsJSON, err := json.Marshal(map[string]string{
		"AccountTag":   creds.AccountTag,
		"TunnelID":     creds.ID,
		"TunnelSecret": creds.Secret,
	})
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(credsPath, credsJSON, 0o600); err != nil {
		return "", err
	}

	cfgYAML := fmt.Sprintf(
		"tunnel: %s\ncredentials-file: %s\nprotocol: http2\noriginRequest:\n  connectTimeout: 10s\n  tcpKeepAlive: 30s\n  keepAliveTimeout: 90s\n  keepAliveConnections: 100\ningress:\n  - hostname: %s\n    service: http://127.0.0.1:%d\n  - service: http_status:404\n",
		creds.ID,
		credsPath,
		creds.Hostname,
		localPort,
	)
	if err := os.WriteFile(cfgPath, []byte(cfgYAML), 0o600); err != nil {
		return "", err
	}
	return cfgPath, nil
}

func resolveAndroidCACertDir() string {
	for _, dir := range []string{"/system/etc/security/cacerts", "/apex/com.android.conscrypt/cacerts"} {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return dir
		}
	}
	return ""
}

func cloudflaredEnv(baseEnv []string, artifactDir, proxyURL string) []string {
	extras := []string{"HOME=" + artifactDir}
	if caDir := resolveAndroidCACertDir(); caDir != "" {
		extras = append(extras, "SSL_CERT_DIR="+caDir)
	}
	if strings.TrimSpace(proxyURL) != "" {
		extras = append(extras,
			"HTTPS_PROXY="+proxyURL,
			"HTTP_PROXY="+proxyURL,
			"NO_PROXY=127.0.0.1,localhost",
		)
	}
	return subprocessEnvForTunnel(baseEnv, extras...)
}

type localConnectProxy struct {
	ln       net.Listener
	pass     string
	authHdr  string
	proxyURL string
	srv      *http.Server
}

func startLocalConnectProxy(ctx context.Context) (*localConnectProxy, error) {
	passBytes := make([]byte, 18)
	if _, err := rand.Read(passBytes); err != nil {
		return nil, err
	}
	pass := hex.EncodeToString(passBytes)
	expectedAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("lmcp:"+pass))

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	p := &localConnectProxy{
		ln:       ln,
		pass:     pass,
		authHdr:  expectedAuth,
		proxyURL: fmt.Sprintf("http://lmcp:%s@%s", pass, ln.Addr().String()),
	}
	p.srv = &http.Server{
		ReadHeaderTimeout: 10 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got := r.Header.Get("Proxy-Authorization")
			if subtle.ConstantTimeCompare([]byte(got), []byte(p.authHdr)) != 1 {
				w.Header().Set("Proxy-Authenticate", `Basic realm="localmcp"`)
				http.Error(w, "proxy authentication required", http.StatusProxyAuthRequired)
				return
			}
			if r.Method != http.MethodConnect {
				http.Error(w, "CONNECT only", http.StatusMethodNotAllowed)
				return
			}
			hijacker, ok := w.(http.Hijacker)
			if !ok {
				http.Error(w, "hijack unsupported", http.StatusInternalServerError)
				return
			}
			targetConn, err := (&net.Dialer{Timeout: 15 * time.Second}).DialContext(ctx, "tcp", r.Host)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadGateway)
				return
			}
			clientConn, buf, err := hijacker.Hijack()
			if err != nil {
				_ = targetConn.Close()
				return
			}
			_, _ = io.WriteString(buf, "HTTP/1.1 200 Connection Established\r\n\r\n")
			_ = buf.Flush()
			go func() {
				defer targetConn.Close()
				defer clientConn.Close()
				var wg sync.WaitGroup
				wg.Add(2)
				go func() {
					defer wg.Done()
					_, _ = io.Copy(targetConn, clientConn)
					if tc, ok := targetConn.(*net.TCPConn); ok {
						_ = tc.CloseWrite()
					}
				}()
				go func() {
					defer wg.Done()
					_, _ = io.Copy(clientConn, targetConn)
					if tc, ok := clientConn.(*net.TCPConn); ok {
						_ = tc.CloseWrite()
					}
				}()
				wg.Wait()
			}()
		}),
	}
	go func() {
		_ = p.srv.Serve(ln)
	}()
	return p, nil
}

func (p *localConnectProxy) Close() {
	if p == nil {
		return
	}
	if p.srv != nil {
		_ = p.srv.Close()
	}
	if p.ln != nil {
		_ = p.ln.Close()
	}
}

type cloudflareCertMeta struct {
	ZoneID    string `json:"zoneID"`
	AccountID string `json:"accountID"`
	APIToken  string `json:"apiToken"`
}

func cfConfigDir(artifactDir string) string {
	return filepath.Join(artifactDir, ".cloudflared")
}

func cfCertPath(artifactDir string) string {
	return filepath.Join(cfConfigDir(artifactDir), "cert.pem")
}

func cfTunnelCachePath(artifactDir string) string {
	return filepath.Join(artifactDir, "cf-auth-tunnel.json")
}

func cfAuthConfigPath(artifactDir string) string {
	return filepath.Join(artifactDir, "cf-auth-config.yml")
}

func readCloudflareCertMeta(certPath string) (cloudflareCertMeta, error) {
	raw, err := os.ReadFile(certPath)
	if err != nil {
		return cloudflareCertMeta{}, err
	}
	m := cfCertBlockRe.FindSubmatch(raw)
	if len(m) < 2 {
		return cloudflareCertMeta{}, errors.New("invalid cloudflare cert.pem format")
	}
	b64 := strings.NewReplacer("\r", "", "\n", "", " ", "", "\t", "").Replace(string(m[1]))
	decoded, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return cloudflareCertMeta{}, err
	}
	var meta cloudflareCertMeta
	if err := json.Unmarshal(decoded, &meta); err != nil {
		return cloudflareCertMeta{}, err
	}
	meta.ZoneID = strings.TrimSpace(meta.ZoneID)
	meta.AccountID = strings.TrimSpace(meta.AccountID)
	meta.APIToken = strings.TrimSpace(meta.APIToken)
	if meta.AccountID == "" || meta.APIToken == "" {
		return cloudflareCertMeta{}, errors.New("cloudflare cert.pem missing accountID or apiToken")
	}
	return meta, nil
}

func hasCloudflareCert(artifactDir string) bool {
	if strings.TrimSpace(artifactDir) == "" {
		return false
	}
	_, err := readCloudflareCertMeta(cfCertPath(artifactDir))
	return err == nil
}

func normalizeCFHostname(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.TrimPrefix(s, "https://")
	s = strings.TrimPrefix(s, "http://")
	if idx := strings.IndexAny(s, "/?#"); idx >= 0 {
		s = s[:idx]
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	s = strings.Trim(s, ".")
	if s == "" || len(s) > 253 || strings.Contains(s, "..") || !cfValidHostRe.MatchString(s) {
		return ""
	}
	return s
}

func sanitizeCFTunnelName(raw string) string {
	lower := strings.ToLower(strings.TrimSpace(raw))
	var b strings.Builder
	lastDash := false
	for _, r := range lower {
		isAlnum := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
		if isAlnum {
			b.WriteRune(r)
			lastDash = false
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
		if b.Len() >= 63 {
			break
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "localmcp-mobile"
	}
	return out
}

func fetchCloudflareZoneName(ctx context.Context, zoneID, apiToken string) (string, error) {
	if strings.TrimSpace(zoneID) == "" || strings.TrimSpace(apiToken) == "" {
		return "", errors.New("missing Cloudflare zoneID or apiToken")
	}
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "https://api.cloudflare.com/client/v4/zones/"+zoneID, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+apiToken)
	req.Header.Set("Accept", "application/json")
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 128*1024))
	if err != nil {
		return "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("cloudflare zones API HTTP %d", resp.StatusCode)
	}
	var payload struct {
		Success bool `json:"success"`
		Result  struct {
			Name string `json:"name"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return "", err
	}
	name := normalizeCFHostname(payload.Result.Name)
	if name == "" {
		return "", errors.New("cloudflare zone name missing")
	}
	return name, nil
}

func resolveCFAuthHostname(
	ctx context.Context,
	configuredHost string,
	deviceID string,
	meta cloudflareCertMeta,
	fetchZone func(context.Context, string, string) (string, error),
) (string, error) {
	clean := normalizeCFHostname(configuredHost)
	if strings.Contains(clean, ".") {
		return clean, nil
	}
	if fetchZone == nil {
		fetchZone = fetchCloudflareZoneName
	}
	zoneName, err := fetchZone(ctx, meta.ZoneID, meta.APIToken)
	if err != nil {
		return "", fmt.Errorf("resolve Cloudflare zone domain failed: %w", err)
	}
	prefix := sanitizeCFTunnelName(clean)
	if clean == "" {
		prefix = sanitizeCFTunnelName("localmcp-" + deviceID)
	}
	return prefix + "." + zoneName, nil
}

func writeCloudflareAuthConfigFiles(artifactDir, tunnelID, credsPath, hostname string, localPort int) (string, error) {
	if err := os.MkdirAll(artifactDir, 0o700); err != nil {
		return "", err
	}
	cfgPath := cfAuthConfigPath(artifactDir)
	cfgYAML := fmt.Sprintf(
		"tunnel: %s\ncredentials-file: %s\nprotocol: http2\noriginRequest:\n  connectTimeout: 10s\n  tcpKeepAlive: 30s\n  keepAliveTimeout: 90s\n  keepAliveConnections: 100\ningress:\n  - hostname: %s\n    service: http://127.0.0.1:%d\n  - service: http_status:404\n",
		tunnelID,
		credsPath,
		hostname,
		localPort,
	)
	if err := os.WriteFile(cfgPath, []byte(cfgYAML), 0o600); err != nil {
		return "", err
	}
	return cfgPath, nil
}

func resetCloudflareAuthFiles(artifactDir string) {
	if strings.TrimSpace(artifactDir) == "" {
		return
	}
	_ = os.Remove(cfAuthConfigPath(artifactDir))
	_ = os.Remove(cfTunnelCachePath(artifactDir))
	cfDir := cfConfigDir(artifactDir)
	_ = os.Remove(filepath.Join(cfDir, "cert.pem"))
	if entries, err := os.ReadDir(cfDir); err == nil {
		for _, entry := range entries {
			if !entry.IsDir() && strings.HasSuffix(strings.ToLower(entry.Name()), ".json") {
				_ = os.Remove(filepath.Join(cfDir, entry.Name()))
			}
		}
	}
}

type cfTunnelListItem struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	DeletedAt string `json:"deleted_at"`
}

type cfTunnelCache struct {
	TunnelID        string `json:"tunnelId"`
	TunnelName      string `json:"tunnelName"`
	CredentialsFile string `json:"credentialsFile"`
	Hostname        string `json:"hostname"`
}

func readCFTunnelCache(artifactDir string) (cfTunnelCache, bool) {
	raw, err := os.ReadFile(cfTunnelCachePath(artifactDir))
	if err != nil {
		return cfTunnelCache{}, false
	}
	var cached cfTunnelCache
	if err := json.Unmarshal(raw, &cached); err != nil {
		return cfTunnelCache{}, false
	}
	if cached.TunnelID == "" || cached.CredentialsFile == "" {
		return cfTunnelCache{}, false
	}
	if info, err := os.Stat(cached.CredentialsFile); err != nil || info.IsDir() {
		return cfTunnelCache{}, false
	}
	return cached, true
}

func saveCFTunnelCache(artifactDir string, cached cfTunnelCache) {
	raw, err := json.MarshalIndent(cached, "", "  ")
	if err != nil {
		return
	}
	_ = os.WriteFile(cfTunnelCachePath(artifactDir), raw, 0o600)
}

func runCloudflaredCmdCapture(ctx context.Context, bin, dir string, env []string, args ...string) (string, string, error) {
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = dir
	cmd.Env = env
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.String(), stderr.String(), err
}

func parseCFTunnelListOutput(raw string) ([]cfTunnelListItem, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "null" || strings.HasSuffix(trimmed, "\nnull") {
		return []cfTunnelListItem{}, nil
	}
	start := strings.IndexByte(trimmed, '[')
	end := strings.LastIndexByte(trimmed, ']')
	if start >= 0 && end > start {
		trimmed = trimmed[start : end+1]
	}
	var items []cfTunnelListItem
	if err := json.Unmarshal([]byte(trimmed), &items); err != nil {
		return nil, err
	}
	out := make([]cfTunnelListItem, 0, len(items))
	for _, it := range items {
		if strings.TrimSpace(it.ID) == "" || strings.TrimSpace(it.DeletedAt) != "" {
			continue
		}
		out = append(out, it)
	}
	return out, nil
}

func runCloudflareAuthAttempt(ctx context.Context, m *tunnelManager) error {
	bin := resolveBundledBinary(m.nativeLibDir, "cloudflared")
	if bin == "" {
		return fmt.Errorf("cloudflared binary (libcloudflared.so) not bundled")
	}
	m.mu.Lock()
	token := strings.TrimSpace(m.cfToken)
	configuredHost := normalizeCFHostname(m.cfHostname)
	deviceID := m.deviceID
	artifactDir := m.artifactDir
	localPort := m.localPort
	m.mu.Unlock()

	if token != "" {
		edges, err := resolveCloudflareEdgeAddrs(ctx)
		if err != nil {
			return err
		}
		args := []string{"tunnel", "--no-autoupdate", "--protocol", "http2", "--edge-ip-version", "4"}
		for _, edge := range edges {
			args = append(args, "--edge", edge)
		}
		args = append(args, "run", "--token", token)
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Dir = artifactDir
		cmd.Env = cloudflaredEnv(os.Environ(), artifactDir, "")
		stdout, _ := cmd.StdoutPipe()
		stderr, _ := cmd.StderrPipe()
		if err := cmd.Start(); err != nil {
			return err
		}
		m.mu.Lock()
		m.cmd = cmd
		m.st.CFAuthorized = true
		m.st.AuthURL = ""
		if configuredHost != "" && strings.Contains(configuredHost, ".") {
			m.st.CFHostname = configuredHost
			m.st.PublicURL = "https://" + configuredHost
		}
		m.mu.Unlock()
		var wg sync.WaitGroup
		if stdout != nil {
			wg.Add(1)
			go func() { defer wg.Done(); m.scanOutput(tunnelModeCFAuth, stdout, false) }()
		}
		if stderr != nil {
			wg.Add(1)
			go func() { defer wg.Done(); m.scanOutput(tunnelModeCFAuth, stderr, true) }()
		}
		waitErr := cmd.Wait()
		wg.Wait()
		m.mu.Lock()
		if m.cmd == cmd {
			m.cmd = nil
		}
		m.mu.Unlock()
		return waitErr
	}

	cfDir := cfConfigDir(artifactDir)
	_ = os.MkdirAll(cfDir, 0o700)
	certPath := cfCertPath(artifactDir)

	proxy, err := startLocalConnectProxy(ctx)
	if err != nil {
		return fmt.Errorf("failed to start local proxy for Cloudflare auth: %w", err)
	}
	defer proxy.Close()
	proxyEnv := cloudflaredEnv(os.Environ(), artifactDir, proxy.proxyURL)

	if !hasCloudflareCert(artifactDir) {
		loginCtx, cancelLogin := context.WithTimeout(ctx, 5*time.Minute)
		cmd := exec.CommandContext(loginCtx, bin, "tunnel", "login")
		cmd.Dir = artifactDir
		cmd.Env = proxyEnv
		stdout, _ := cmd.StdoutPipe()
		stderr, _ := cmd.StderrPipe()
		if err := cmd.Start(); err != nil {
			cancelLogin()
			return err
		}
		m.mu.Lock()
		m.cmd = cmd
		m.st.CFAuthorized = false
		m.st.State = "starting"
		m.mu.Unlock()

		var wg sync.WaitGroup
		scanLogin := func(r io.Reader, isErr bool) {
			defer wg.Done()
			sc := bufio.NewScanner(r)
			sc.Buffer(make([]byte, 0, 16*1024), 128*1024)
			for sc.Scan() {
				line := strings.TrimSpace(sc.Text())
				if line == "" {
					continue
				}
				if match := cfDashAuthURLRe.FindString(line); match != "" {
					m.mu.Lock()
					changed := m.st.AuthURL != match
					m.st.AuthURL = match
					m.st.State = "needs_login"
					m.st.LastError = ""
					m.mu.Unlock()
					if changed {
						m.emitter.emit(nodeEvent{Event: "tunnel_auth_url", Mode: tunnelModeCFAuth, AuthURL: match})
					}
				}
				if isErr {
					m.appendStderrLine(tunnelModeCFAuth, line)
				}
			}
		}
		if stdout != nil {
			wg.Add(1)
			go scanLogin(stdout, false)
		}
		if stderr != nil {
			wg.Add(1)
			go scanLogin(stderr, true)
		}

		waitCh := make(chan error, 1)
		go func() {
			waitCh <- cmd.Wait()
		}()

		ticker := time.NewTicker(time.Second)
		certFound := false
		var loginWaitErr error
	loginLoop:
		for {
			select {
			case <-loginCtx.Done():
				cancelLogin()
				<-waitCh
				break loginLoop
			case loginWaitErr = <-waitCh:
				if hasCloudflareCert(artifactDir) {
					certFound = true
				}
				break loginLoop
			case <-ticker.C:
				if hasCloudflareCert(artifactDir) {
					certFound = true
					cancelLogin()
					<-waitCh
					break loginLoop
				}
			}
		}
		ticker.Stop()
		cancelLogin()
		wg.Wait()
		m.mu.Lock()
		if m.cmd == cmd {
			m.cmd = nil
		}
		m.mu.Unlock()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !certFound {
			if loginWaitErr != nil {
				return fmt.Errorf("Cloudflare login did not complete: %w", loginWaitErr)
			}
			return errors.New("Cloudflare login did not produce cert.pem")
		}
		m.mu.Lock()
		m.st.AuthURL = ""
		m.st.CFAuthorized = true
		m.st.State = "starting"
		m.st.LastError = ""
		m.mu.Unlock()
		m.emitter.emit(nodeEvent{Event: "cf_authorized", Mode: tunnelModeCFAuth})
	}

	meta, err := readCloudflareCertMeta(certPath)
	if err != nil {
		return fmt.Errorf("failed to read Cloudflare cert.pem: %w", err)
	}
	resolvedHost, err := resolveCFAuthHostname(ctx, configuredHost, deviceID, meta, fetchCloudflareZoneName)
	if err != nil {
		return err
	}
	m.mu.Lock()
	m.st.CFAuthorized = true
	m.st.CFHostname = resolvedHost
	m.mu.Unlock()
	m.emitter.emit(nodeEvent{Event: "cf_hostname", Mode: tunnelModeCFAuth, FQDN: resolvedHost})

	tunnelName := sanitizeCFTunnelName("localmcp-" + deviceID)
	listCtx, listCancel := context.WithTimeout(ctx, 15*time.Second)
	listOut, listErrOut, listErr := runCloudflaredCmdCapture(listCtx, bin, artifactDir, proxyEnv, "tunnel", "--origincert", certPath, "list", "--output", "json")
	listCancel()

	var activeTunnels []cfTunnelListItem
	if listErr == nil {
		activeTunnels, listErr = parseCFTunnelListOutput(listOut)
	}

	var tunnelID, credsPath string
	if listErr == nil {
		for _, t := range activeTunnels {
			if strings.EqualFold(t.Name, tunnelName) {
				candCred := filepath.Join(cfDir, t.ID+".json")
				if info, err := os.Stat(candCred); err == nil && !info.IsDir() {
					tunnelID = t.ID
					credsPath = candCred
					break
				}
			}
		}
		if tunnelID == "" {
			if cached, ok := readCFTunnelCache(artifactDir); ok {
				for _, t := range activeTunnels {
					if t.ID == cached.TunnelID {
						tunnelID = cached.TunnelID
						credsPath = cached.CredentialsFile
						break
					}
				}
			}
		}
	} else {
		if cached, ok := readCFTunnelCache(artifactDir); ok {
			tunnelID = cached.TunnelID
			credsPath = cached.CredentialsFile
		} else {
			m.appendStderrLine(tunnelModeCFAuth, listErrOut)
			return fmt.Errorf("cloudflare tunnel list failed: %w", listErr)
		}
	}

	if tunnelID == "" {
		createName := tunnelName
		nameTaken := false
		for _, t := range activeTunnels {
			if strings.EqualFold(t.Name, createName) {
				nameTaken = true
				break
			}
		}
		if nameTaken {
			b := make([]byte, 2)
			_, _ = rand.Read(b)
			createName = sanitizeCFTunnelName(tunnelName + "-" + hex.EncodeToString(b))
		}
		credsPath = filepath.Join(cfDir, createName+".json")
		createCtx, createCancel := context.WithTimeout(ctx, 20*time.Second)
		createOut, createErrOut, createErr := runCloudflaredCmdCapture(createCtx, bin, artifactDir, proxyEnv, "tunnel", "--origincert", certPath, "create", "--credentials-file", credsPath, createName)
		createCancel()
		if createErr != nil {
			m.appendStderrLine(tunnelModeCFAuth, createErrOut)
			return fmt.Errorf("cloudflare tunnel create failed: %w", createErr)
		}
		var credDoc struct {
			TunnelID string `json:"TunnelID"`
		}
		if rawCred, readErr := os.ReadFile(credsPath); readErr == nil {
			_ = json.Unmarshal(rawCred, &credDoc)
		}
		tunnelID = strings.TrimSpace(credDoc.TunnelID)
		if tunnelID == "" {
			tunnelID = cfUUIDRe.FindString(createOut + " " + createErrOut)
		}
		if tunnelID == "" {
			return errors.New("cloudflare tunnel create succeeded without tunnel ID")
		}
		tunnelName = createName
	}

	saveCFTunnelCache(artifactDir, cfTunnelCache{
		TunnelID:        tunnelID,
		TunnelName:      tunnelName,
		CredentialsFile: credsPath,
		Hostname:        resolvedHost,
	})

	routeCtx, routeCancel := context.WithTimeout(ctx, 15*time.Second)
	_, routeErrOut, routeErr := runCloudflaredCmdCapture(routeCtx, bin, artifactDir, proxyEnv, "tunnel", "--origincert", certPath, "route", "dns", "--overwrite-dns", tunnelID, resolvedHost)
	routeCancel()
	if routeErr != nil && !strings.Contains(strings.ToLower(routeErrOut), "already exists") {
		m.appendStderrLine(tunnelModeCFAuth, routeErrOut)
	}

	cfgPath, err := writeCloudflareAuthConfigFiles(artifactDir, tunnelID, credsPath, resolvedHost, localPort)
	if err != nil {
		return err
	}

	proxy.Close()

	edges, err := resolveCloudflareEdgeAddrs(ctx)
	if err != nil {
		return err
	}
	args := []string{"tunnel", "--config", cfgPath, "--protocol", "http2", "--edge-ip-version", "4", "--no-autoupdate"}
	for _, edge := range edges {
		args = append(args, "--edge", edge)
	}
	args = append(args, "run", tunnelID)
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = artifactDir
	cmd.Env = cloudflaredEnv(os.Environ(), artifactDir, "")
	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		return err
	}
	m.mu.Lock()
	m.cmd = cmd
	m.st.CFAuthorized = true
	m.st.CFHostname = resolvedHost
	m.st.PublicURL = "https://" + resolvedHost
	m.mu.Unlock()
	var wg sync.WaitGroup
	if stdout != nil {
		wg.Add(1)
		go func() { defer wg.Done(); m.scanOutput(tunnelModeCFAuth, stdout, false) }()
	}
	if stderr != nil {
		wg.Add(1)
		go func() { defer wg.Done(); m.scanOutput(tunnelModeCFAuth, stderr, true) }()
	}
	waitErr := cmd.Wait()
	wg.Wait()
	m.mu.Lock()
	if m.cmd == cmd {
		m.cmd = nil
	}
	m.mu.Unlock()
	return waitErr
}

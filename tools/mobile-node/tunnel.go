package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	tunnelModeNone         = "none"
	tunnelModeAuto         = "auto"
	tunnelModeCFQuick      = "cloudflare_quick"
	tunnelModeTunnlGG      = "tunnl_gg"
	tunnelModeLocalhostRun = "localhost_run"
	tunnelModeCFAuth       = "cloudflare_auth"
	tunnelModeTSFunnel     = "tailscale_funnel"
	tunnelModeFRPCustom    = "frp_custom"
)

var (
	tryCloudflareURLRe    = regexp.MustCompile(`https://[a-z0-9.-]+\.trycloudflare\.com`)
	tunnelTSKeyRe         = regexp.MustCompile(`tskey-[A-Za-z0-9_-]+`)
	tunnelBearerRe        = regexp.MustCompile(`(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]+`)
	tunnelKeyValRe        = regexp.MustCompile(`(?i)\b((?:token|secret|password|authkey|api[_-]?key|csrf|key)[=:]\s*["']?)[^\s"',;&]+`)
	tunnelJWTRe           = regexp.MustCompile(`eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`)
	tunnelPEMRe           = regexp.MustCompile(`-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----`)
	tunnelProxyCredRe     = regexp.MustCompile(`http://lmcp:[^\s@]+@127\.0\.0\.1`)
	tunnelControlSpaceRe  = regexp.MustCompile(`[\x00-\x1f\x7f]+|\s+`)
)

const (
	maxTunnelStderrLines   = 20
	maxTunnelStderrLineLen = 240
)

func sanitizeTunnelLogLine(raw string, extraSecrets ...string) string {
	if raw == "" {
		return ""
	}
	s := raw
	for _, sec := range extraSecrets {
		if trimmed := strings.TrimSpace(sec); trimmed != "" {
			s = strings.ReplaceAll(s, trimmed, "[REDACTED]")
		}
	}
	for _, envName := range []string{"LOCALMCP_SECRET_KEY", "LOCALMCP_BRIDGE_TOKEN", "TS_AUTHKEY", "LOCALMCP_CF_TOKEN", "LOCALMCP_CF_TUNNEL_TOKEN"} {
		if val := strings.TrimSpace(os.Getenv(envName)); val != "" {
			s = strings.ReplaceAll(s, val, "[REDACTED]")
		}
	}
	s = tunnelProxyCredRe.ReplaceAllString(s, "http://lmcp:[REDACTED]@127.0.0.1")
	s = tunnelPEMRe.ReplaceAllString(s, "[REDACTED]")
	s = tunnelTSKeyRe.ReplaceAllString(s, "[REDACTED]")
	s = tunnelJWTRe.ReplaceAllString(s, "[REDACTED]")
	s = tunnelBearerRe.ReplaceAllString(s, "${1}[REDACTED]")
	s = tunnelKeyValRe.ReplaceAllString(s, "${1}[REDACTED]")
	s = strings.TrimSpace(tunnelControlSpaceRe.ReplaceAllString(s, " "))
	runes := []rune(s)
	if len(runes) > maxTunnelStderrLineLen {
		return string(runes[:maxTunnelStderrLineLen]) + "..."
	}
	return s
}

func subprocessEnvForTunnel(baseEnv []string, extras ...string) []string {
	out := make([]string, 0, len(baseEnv)+len(extras))
	for _, entry := range baseEnv {
		key := entry
		if idx := strings.IndexByte(entry, '='); idx >= 0 {
			key = entry[:idx]
		}
		if strings.EqualFold(key, "GOMEMLIMIT") || strings.EqualFold(key, "GOGC") {
			continue
		}
		out = append(out, entry)
	}
	out = append(out, extras...)
	return out
}

type tunnelStatus struct {
	Mode         string   `json:"mode"`
	State        string   `json:"state"`
	PublicURL    string   `json:"publicUrl,omitempty"`
	AuthURL      string   `json:"authUrl,omitempty"`
	LastError    string   `json:"lastError,omitempty"`
	CertReady    bool     `json:"certReady"`
	CFAuthorized bool     `json:"cfAuthorized"`
	CFHostname   string   `json:"cfHostname,omitempty"`
	StderrTail   []string `json:"stderrTail,omitempty"`
}

type nodeEvent struct {
	Event     string `json:"event"`
	Mode      string `json:"mode,omitempty"`
	URL       string `json:"url,omitempty"`
	Port      int    `json:"port,omitempty"`
	DeviceID  string `json:"deviceId,omitempty"`
	AuthURL   string `json:"authUrl,omitempty"`
	FQDN      string `json:"fqdn,omitempty"`
	Code      string `json:"code,omitempty"`
	Message   string `json:"message,omitempty"`
}

type eventEmitter struct {
	mu  sync.Mutex
	enc *json.Encoder
}

func newEventEmitter(w io.Writer) *eventEmitter {
	return &eventEmitter{enc: json.NewEncoder(w)}
}

func (e *eventEmitter) emit(ev nodeEvent) {
	e.mu.Lock()
	defer e.mu.Unlock()
	_ = e.enc.Encode(ev)
}

func normalizeTunnelMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "none", "local", "off":
		return tunnelModeNone
	case "auto":
		return tunnelModeAuto
	case "cloudflare_quick", "cf_quick", "quick", "cloudflared":
		return tunnelModeCFQuick
	case "tunnl_gg", "tunnl", "tunnl.gg":
		return tunnelModeTunnlGG
	case "localhost_run", "localhost.run", "lhr":
		return tunnelModeLocalhostRun
	case "cloudflare_auth", "cloudflare_token", "cf_token", "cf_named":
		return tunnelModeCFAuth
	case "frp_custom", "frp", "frpc":
		return tunnelModeFRPCustom
	case "tailscale_funnel", "tsfunnel", "ts_funnel", "tailscale":
		return tunnelModeTSFunnel
	default:
		return tunnelModeNone
	}
}

func resolveBundledBinary(nativeLibDir, baseName string) string {
	if strings.TrimSpace(nativeLibDir) != "" {
		soPath := filepath.Join(nativeLibDir, "lib"+baseName+".so")
		if info, err := os.Stat(soPath); err == nil && !info.IsDir() {
			return soPath
		}
		rawPath := filepath.Join(nativeLibDir, baseName)
		if info, err := os.Stat(rawPath); err == nil && !info.IsDir() {
			return rawPath
		}
	}
	if found, err := exec.LookPath(baseName); err == nil {
		return found
	}
	return ""
}

// tunnelManager guarantees at most ONE tunnel subprocess is active at any time,
// so unused tunnel binaries consume zero RAM and zero CPU.
type tunnelManager struct {
	mu           sync.Mutex
	emitter      *eventEmitter
	localPort    int
	artifactDir  string
	nativeLibDir string
	deviceID     string
	frpConfig    string
	cfToken      string
	cfHostname   string
	tsHostname   string
	tsAuthKey    string

	parentCtx       context.Context
	cancelRun       context.CancelFunc
	cmd             *exec.Cmd
	st              tunnelStatus
	pendingQuickURL string
	lastGoodAuto    string
}

func newTunnelManager(ctx context.Context, emitter *eventEmitter, localPort int, artifactDir, nativeLibDir, deviceID string) *tunnelManager {
	return &tunnelManager{
		parentCtx:    ctx,
		emitter:      emitter,
		localPort:    localPort,
		artifactDir:  artifactDir,
		nativeLibDir: nativeLibDir,
		deviceID:     deviceID,
		st:           tunnelStatus{Mode: tunnelModeNone, State: "stopped"},
	}
}

func (m *tunnelManager) setFrpConfig(p string)  { m.mu.Lock(); m.frpConfig = strings.TrimSpace(p); m.mu.Unlock() }
func (m *tunnelManager) setCFToken(t string)    { m.mu.Lock(); m.cfToken = strings.TrimSpace(t); m.mu.Unlock() }
func (m *tunnelManager) setCFHostname(h string) { m.mu.Lock(); m.cfHostname = strings.TrimSpace(h); m.mu.Unlock() }
func (m *tunnelManager) setTSHostname(h string) { m.mu.Lock(); m.tsHostname = strings.TrimSpace(h); m.mu.Unlock() }
func (m *tunnelManager) setTSAuthKey(k string)  { m.mu.Lock(); m.tsAuthKey = strings.TrimSpace(k); m.mu.Unlock() }

func (m *tunnelManager) status() tunnelStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := m.st
	cp.CFAuthorized = cp.CFAuthorized || hasCloudflareCert(m.artifactDir) || strings.TrimSpace(m.cfToken) != ""
	if cp.CFHostname == "" && strings.TrimSpace(m.cfHostname) != "" {
		cp.CFHostname = normalizeCFHostname(m.cfHostname)
	}
	if len(m.st.StderrTail) > 0 {
		cp.StderrTail = make([]string, len(m.st.StderrTail))
		copy(cp.StderrTail, m.st.StderrTail)
	}
	return cp
}

func (m *tunnelManager) appendStderrLine(mode, raw string) {
	m.mu.Lock()
	authKey := m.tsAuthKey
	cfToken := m.cfToken
	clean := sanitizeTunnelLogLine(raw, authKey, cfToken)
	if clean == "" {
		m.mu.Unlock()
		return
	}
	m.st.StderrTail = append(m.st.StderrTail, clean)
	if len(m.st.StderrTail) > maxTunnelStderrLines {
		excess := len(m.st.StderrTail) - maxTunnelStderrLines
		trimmed := make([]string, maxTunnelStderrLines)
		copy(trimmed, m.st.StderrTail[excess:])
		m.st.StderrTail = trimmed
	}
	m.mu.Unlock()
	fmt.Fprintf(os.Stderr, "[mobile-node][%s] %s\n", mode, clean)
}

func (m *tunnelManager) stop() {
	m.mu.Lock()
	cancel := m.cancelRun
	cmd := m.cmd
	m.cancelRun = nil
	m.cmd = nil
	prevMode := m.st.Mode
	m.pendingQuickURL = ""
	m.st = tunnelStatus{Mode: tunnelModeNone, State: "stopped"}
	m.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	if prevMode != "" && prevMode != tunnelModeNone {
		m.emitter.emit(nodeEvent{Event: "tunnel_stopped", Mode: prevMode})
	}
}

func (m *tunnelManager) switchMode(mode string) error {
	normalized := normalizeTunnelMode(mode)
	m.stop()
	if normalized == tunnelModeNone {
		return nil
	}
	runCtx, cancel := context.WithCancel(m.parentCtx)
	m.mu.Lock()
	m.cancelRun = cancel
	m.st = tunnelStatus{Mode: normalized, State: "starting"}
	m.mu.Unlock()
	m.emitter.emit(nodeEvent{Event: "tunnel_starting", Mode: normalized})
	go m.runLoop(runCtx, normalized)
	return nil
}

func (m *tunnelManager) buildCommand(ctx context.Context, mode string) (*exec.Cmd, string, error) {
	switch mode {
	case tunnelModeCFQuick:
		bin := resolveBundledBinary(m.nativeLibDir, "cloudflared")
		if bin == "" {
			return nil, "", fmt.Errorf("cloudflared binary (libcloudflared.so) not bundled")
		}
		qt, err := provisionCloudflareQuickTunnel(ctx)
		if err != nil {
			return nil, "", err
		}
		cfgPath, err := writeCloudflareQuickFiles(m.artifactDir, qt, m.localPort)
		if err != nil {
			return nil, "", err
		}
		edges, err := resolveCloudflareEdgeAddrs(ctx)
		if err != nil {
			return nil, "", err
		}
		args := []string{"tunnel", "--config", cfgPath, "--protocol", "http2", "--edge-ip-version", "4", "--no-autoupdate"}
		for _, edge := range edges {
			args = append(args, "--edge", edge)
		}
		args = append(args, "run", qt.ID)
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Dir = m.artifactDir
		cmd.Env = cloudflaredEnv(os.Environ(), m.artifactDir, "")
		return cmd, "https://" + qt.Hostname, nil

	case tunnelModeCFAuth:
		bin := resolveBundledBinary(m.nativeLibDir, "cloudflared")
		if bin == "" {
			return nil, "", fmt.Errorf("cloudflared binary (libcloudflared.so) not bundled")
		}
		m.mu.Lock()
		token := m.cfToken
		m.mu.Unlock()
		if token == "" {
			return nil, "", fmt.Errorf("cloudflare tunnel token is empty")
		}
		edges, err := resolveCloudflareEdgeAddrs(ctx)
		if err != nil {
			return nil, "", err
		}
		args := []string{"tunnel", "--no-autoupdate", "--protocol", "http2", "--edge-ip-version", "4"}
		for _, edge := range edges {
			args = append(args, "--edge", edge)
		}
		args = append(args, "run", "--token", token)
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Dir = m.artifactDir
		cmd.Env = subprocessEnvForTunnel(os.Environ())
		return cmd, "", nil

	case tunnelModeFRPCustom:
		bin := resolveBundledBinary(m.nativeLibDir, "frpc")
		if bin == "" {
			return nil, "", fmt.Errorf("frpc binary (libfrpc.so) not bundled")
		}
		m.mu.Lock()
		cfg := m.frpConfig
		m.mu.Unlock()
		if cfg == "" {
			return nil, "", fmt.Errorf("frp config path is empty")
		}
		cmd := exec.CommandContext(ctx, bin, "-c", cfg)
		cmd.Dir = m.artifactDir
		cmd.Env = subprocessEnvForTunnel(os.Environ())
		return cmd, "", nil

	case tunnelModeTSFunnel:
		bin := resolveBundledBinary(m.nativeLibDir, "tsfunnel")
		if bin == "" {
			bin = resolveBundledBinary(m.nativeLibDir, "localmcp-tsfunnel")
		}
		if bin == "" {
			return nil, "", fmt.Errorf("tsfunnel binary (libtsfunnel.so) not bundled")
		}
		m.mu.Lock()
		host := m.tsHostname
		authKey := m.tsAuthKey
		m.mu.Unlock()
		if host == "" {
			host = "localmcp-" + strings.ReplaceAll(strings.ToLower(m.deviceID), "_", "-")
		}
		stateDir := filepath.Join(m.artifactDir, "tsfunnel-state")
		_ = os.MkdirAll(stateDir, 0o700)
		args := []string{
			"--hostname", host,
			"--state-dir", stateDir,
			"--target", fmt.Sprintf("http://127.0.0.1:%d", m.localPort),
			"--retry-interval", "3s",
		}
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Dir = m.artifactDir
		extras := []string{"HOME=" + m.artifactDir}
		if authKey != "" {
			extras = append(extras, "TS_AUTHKEY="+authKey)
		}
		cmd.Env = subprocessEnvForTunnel(os.Environ(), extras...)
		return cmd, "", nil

	default:
		return nil, "", fmt.Errorf("unsupported tunnel mode: %s", mode)
	}
}

func autoTunnelCandidates(lastGood string) []string {
	base := []string{tunnelModeTunnlGG, tunnelModeLocalhostRun, tunnelModeCFQuick}
	if lastGood == "" {
		return base
	}
	out := make([]string, 0, len(base))
	out = append(out, lastGood)
	for _, c := range base {
		if c != lastGood {
			out = append(out, c)
		}
	}
	return out
}

func (m *tunnelManager) runLoop(ctx context.Context, mode string) {
	if mode == tunnelModeAuto {
		round := 0
		for ctx.Err() == nil {
			round++
			m.mu.Lock()
			preferred := m.lastGoodAuto
			m.mu.Unlock()
			candidates := autoTunnelCandidates(preferred)
			var errs []string
			anySucceeded := false
			for i, cand := range candidates {
				if ctx.Err() != nil {
					return
				}
				attemptStart := time.Now()
				gotReady := false
				err := m.runSingleAttempt(ctx, mode, cand, func() {
					gotReady = true
					m.mu.Lock()
					m.lastGoodAuto = cand
					m.mu.Unlock()
				})
				if ctx.Err() != nil {
					return
				}
				if gotReady {
					anySucceeded = true
					if time.Since(attemptStart) > 10*time.Second {
						m.mu.Lock()
						m.lastGoodAuto = cand
						m.mu.Unlock()
					}
				}
				if err != nil {
					m.appendStderrLine(mode, fmt.Sprintf("candidate %s failed: %s", cand, err.Error()))
					errs = append(errs, fmt.Sprintf("%s: %s", cand, err.Error()))
				} else if gotReady {
					break
				}
				if i < len(candidates)-1 {
					select {
					case <-ctx.Done():
						return
					case <-time.After(500 * time.Millisecond):
					}
				}
			}
			if !anySucceeded && len(errs) > 0 && ctx.Err() == nil {
				m.setError(mode, strings.Join(errs, " | "))
			}
			wait := 3 * time.Second
			if anySucceeded {
				wait = 2 * time.Second
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
		}
		return
	}

	backoff := 2 * time.Second
	for ctx.Err() == nil {
		err := m.runSingleAttempt(ctx, mode, mode, nil)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			m.setError(mode, err.Error())
		} else {
			backoff = 2 * time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
			backoff *= 2
			if backoff > 30*time.Second {
				backoff = 30 * time.Second
			}
		}
	}
}

func (m *tunnelManager) runSingleAttempt(ctx context.Context, stateMode, provider string, onConnected func()) error {
	if provider == tunnelModeCFAuth {
		return runCloudflareAuthAttempt(ctx, m)
	}
	if spec, ok := getSSHTunnelSpec(provider); ok {
		return runSSHTunnelOnce(ctx, m.artifactDir, spec, m.localPort, func(u string) {
			m.mu.Lock()
			already := m.st.PublicURL == u && m.st.State == "connected"
			m.st.PublicURL = u
			m.st.State = "connected"
			m.st.LastError = ""
			m.mu.Unlock()
			if !already {
				if onConnected != nil {
					onConnected()
				}
				m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: provider, URL: u})
			}
		}, func(line string) {
			m.appendStderrLine(provider, line)
		})
	}
	cmd, presetURL, err := m.buildCommand(ctx, provider)
	if err != nil {
		return err
	}
	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()
	if startErr := cmd.Start(); startErr != nil {
		return startErr
	}
	registeredCh := make(chan struct{})
	var regOnce sync.Once
	markRegistered := func() {
		regOnce.Do(func() {
			close(registeredCh)
			if onConnected != nil {
				onConnected()
			}
		})
	}
	m.mu.Lock()
	m.cmd = cmd
	if provider == tunnelModeCFQuick && presetURL != "" {
		m.pendingQuickURL = presetURL
	} else if presetURL != "" {
		m.st.PublicURL = presetURL
		m.st.State = "connected"
		m.st.LastError = ""
		m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: provider, URL: presetURL})
		markRegistered()
	}
	m.mu.Unlock()

	var watchdogStop chan struct{}
	if provider == tunnelModeCFQuick {
		watchdogStop = make(chan struct{})
		go func() {
			t := time.NewTimer(25 * time.Second)
			defer t.Stop()
			select {
			case <-registeredCh:
				return
			case <-watchdogStop:
				return
			case <-ctx.Done():
				return
			case <-t.C:
				m.appendStderrLine(provider, "cloudflared registration timed out after 25s")
				if cmd.Process != nil {
					_ = cmd.Process.Kill()
				}
			}
		}()
	}

	var wg sync.WaitGroup
	if stdout != nil {
		wg.Add(1)
		go func() { defer wg.Done(); m.scanOutputWithHook(provider, stdout, false, markRegistered) }()
	}
	if stderr != nil {
		wg.Add(1)
		go func() { defer wg.Done(); m.scanOutputWithHook(provider, stderr, true, markRegistered) }()
	}
	waitErr := cmd.Wait()
	if watchdogStop != nil {
		close(watchdogStop)
	}
	wg.Wait()
	m.mu.Lock()
	if m.cmd == cmd {
		m.cmd = nil
	}
	if provider == tunnelModeCFQuick {
		m.pendingQuickURL = ""
	}
	m.mu.Unlock()
	_ = stateMode
	return waitErr
}

func (m *tunnelManager) setError(mode, msg string) {
	m.mu.Lock()
	clean := sanitizeTunnelLogLine(msg, m.tsAuthKey, m.cfToken)
	if m.st.Mode == mode {
		m.st.State = "error"
		m.st.CertReady = false
		m.st.LastError = clean
	}
	m.mu.Unlock()
	m.emitter.emit(nodeEvent{Event: "tunnel_error", Mode: mode, Message: clean})
}

func (m *tunnelManager) scanOutput(mode string, r io.Reader, isStderr bool) {
	m.scanOutputWithHook(mode, r, isStderr, nil)
}

func (m *tunnelManager) scanOutputWithHook(mode string, r io.Reader, isStderr bool, onConnected func()) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 256*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if isStderr {
			m.appendStderrLine(mode, line)
		}
		if !isStderr && mode == tunnelModeTSFunnel && strings.HasPrefix(line, "{") {
			var ev struct {
				Event   string `json:"event"`
				URL     string `json:"url"`
				FQDN    string `json:"fqdn"`
				Code    string `json:"code"`
				Message string `json:"message"`
			}
			if json.Unmarshal([]byte(line), &ev) == nil && ev.Event != "" {
				switch ev.Event {
				case "auth_url":
					m.mu.Lock()
					m.st.AuthURL = ev.URL
					m.st.State = "needs_login"
					m.st.CertReady = false
					m.st.LastError = ""
					m.mu.Unlock()
					m.emitter.emit(nodeEvent{Event: "tunnel_auth_url", Mode: mode, AuthURL: ev.URL})
				case "connected":
					m.mu.Lock()
					if ev.URL != "" {
						m.st.PublicURL = ev.URL
					}
					m.st.AuthURL = ""
					m.st.CertReady = false
					m.st.State = "starting"
					m.st.LastError = ""
					m.mu.Unlock()
				case "ready":
					m.mu.Lock()
					if ev.URL != "" {
						m.st.PublicURL = ev.URL
					}
					m.st.AuthURL = ""
					if !m.st.CertReady {
						m.st.State = "starting"
					}
					m.st.LastError = ""
					m.mu.Unlock()
				case "cert_ready":
					m.mu.Lock()
					readyURL := m.st.PublicURL
					if readyURL == "" && ev.FQDN != "" {
						readyURL = "https://" + strings.TrimSuffix(strings.TrimSpace(ev.FQDN), ".")
					}
					m.st.PublicURL = readyURL
					m.st.AuthURL = ""
					m.st.CertReady = true
					m.st.State = "connected"
					m.st.LastError = ""
					m.mu.Unlock()
					m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: mode, URL: readyURL, FQDN: ev.FQDN})
				case "cert_error":
					m.mu.Lock()
					msg := sanitizeTunnelLogLine(ev.Message, m.tsAuthKey, m.cfToken)
					if msg == "" {
						msg = "TLS certificate provisioning failed"
					}
					m.st.CertReady = false
					m.st.State = "error"
					m.st.LastError = msg
					m.mu.Unlock()
					m.emitter.emit(nodeEvent{Event: "tunnel_error", Mode: mode, Code: "cert_error", Message: msg})
				case "error":
					m.mu.Lock()
					msg := sanitizeTunnelLogLine(ev.Message, m.tsAuthKey, m.cfToken)
					if msg == "" {
						msg = "Tailscale Funnel error"
					}
					m.st.CertReady = false
					m.st.State = "error"
					m.st.LastError = msg
					m.mu.Unlock()
					m.emitter.emit(nodeEvent{Event: "tunnel_error", Mode: mode, Code: ev.Code, Message: msg})
				}
				continue
			}
		}
		if mode == tunnelModeCFAuth {
			if match := cfDashAuthURLRe.FindString(line); match != "" {
				m.mu.Lock()
				changed := m.st.AuthURL != match
				m.st.AuthURL = match
				m.st.State = "needs_login"
				m.st.LastError = ""
				m.mu.Unlock()
				if changed {
					m.emitter.emit(nodeEvent{Event: "tunnel_auth_url", Mode: mode, AuthURL: match})
				}
			}
			if cfRegisteredLogRe.MatchString(line) {
				m.mu.Lock()
				already := m.st.State == "connected"
				m.st.State = "connected"
				m.st.CFAuthorized = true
				m.st.AuthURL = ""
				m.st.LastError = ""
				readyURL := m.st.PublicURL
				readyHost := m.st.CFHostname
				m.mu.Unlock()
				if !already {
					m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: mode, URL: readyURL, FQDN: readyHost})
				}
			}
		}
		if mode == tunnelModeCFQuick {
			if match := tryCloudflareURLRe.FindString(line); match != "" {
				m.mu.Lock()
				m.pendingQuickURL = match
				m.mu.Unlock()
			}
			if cfRegisteredLogRe.MatchString(line) {
				m.mu.Lock()
				readyURL := m.pendingQuickURL
				if readyURL == "" {
					readyURL = m.st.PublicURL
				}
				already := readyURL != "" && m.st.PublicURL == readyURL && m.st.State == "connected"
				if readyURL != "" {
					m.st.PublicURL = readyURL
					m.st.State = "connected"
					m.st.LastError = ""
				}
				m.mu.Unlock()
				if readyURL != "" && !already {
					if onConnected != nil {
						onConnected()
					}
					m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: mode, URL: readyURL})
				}
			}
		}
	}
}

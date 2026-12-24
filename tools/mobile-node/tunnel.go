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

var tryCloudflareURLRe = regexp.MustCompile(`https://[a-z0-9.-]+\.trycloudflare\.com`)

type tunnelStatus struct {
	Mode      string `json:"mode"`
	State     string `json:"state"`
	PublicURL string `json:"publicUrl,omitempty"`
	AuthURL   string `json:"authUrl,omitempty"`
	LastError string `json:"lastError,omitempty"`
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
	tsHostname   string
	tsAuthKey    string

	parentCtx context.Context
	cancelRun context.CancelFunc
	cmd       *exec.Cmd
	st        tunnelStatus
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
func (m *tunnelManager) setTSHostname(h string) { m.mu.Lock(); m.tsHostname = strings.TrimSpace(h); m.mu.Unlock() }
func (m *tunnelManager) setTSAuthKey(k string)  { m.mu.Lock(); m.tsAuthKey = strings.TrimSpace(k); m.mu.Unlock() }

func (m *tunnelManager) status() tunnelStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.st
}

func (m *tunnelManager) stop() {
	m.mu.Lock()
	cancel := m.cancelRun
	cmd := m.cmd
	m.cancelRun = nil
	m.cmd = nil
	prevMode := m.st.Mode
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
		cmd.Env = append(os.Environ(), "HOME="+m.artifactDir)
		if authKey != "" {
			cmd.Env = append(cmd.Env, "TS_AUTHKEY="+authKey)
		}
		return cmd, "", nil

	default:
		return nil, "", fmt.Errorf("unsupported tunnel mode: %s", mode)
	}
}

func (m *tunnelManager) runLoop(ctx context.Context, mode string) {
	if mode == tunnelModeAuto {
		candidates := []string{tunnelModeCFQuick, tunnelModeTunnlGG, tunnelModeLocalhostRun}
		idx := 0
		for ctx.Err() == nil {
			cand := candidates[idx%len(candidates)]
			idx++
			if err := m.runSingleAttempt(ctx, mode, cand); err != nil && ctx.Err() == nil {
				m.setError(mode, fmt.Sprintf("%s: %s", cand, err.Error()))
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(3 * time.Second):
			}
		}
		return
	}

	backoff := 2 * time.Second
	for ctx.Err() == nil {
		err := m.runSingleAttempt(ctx, mode, mode)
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

func (m *tunnelManager) runSingleAttempt(ctx context.Context, stateMode, provider string) error {
	if spec, ok := getSSHTunnelSpec(provider); ok {
		return runSSHTunnelOnce(ctx, m.artifactDir, spec, m.localPort, func(u string) {
			m.mu.Lock()
			already := m.st.PublicURL == u && m.st.State == "connected"
			m.st.PublicURL = u
			m.st.State = "connected"
			m.st.LastError = ""
			m.mu.Unlock()
			if !already {
				m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: provider, URL: u})
			}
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
	m.mu.Lock()
	m.cmd = cmd
	if presetURL != "" {
		m.st.PublicURL = presetURL
		m.st.State = "connected"
		m.st.LastError = ""
	}
	m.mu.Unlock()
	if presetURL != "" {
		m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: provider, URL: presetURL})
	}
	var wg sync.WaitGroup
	if stdout != nil {
		wg.Add(1)
		go func() { defer wg.Done(); m.scanOutput(provider, stdout) }()
	}
	if stderr != nil {
		wg.Add(1)
		go func() { defer wg.Done(); m.scanOutput(provider, stderr) }()
	}
	waitErr := cmd.Wait()
	wg.Wait()
	m.mu.Lock()
	if m.cmd == cmd {
		m.cmd = nil
	}
	m.mu.Unlock()
	_ = stateMode
	return waitErr
}

func (m *tunnelManager) setError(mode, msg string) {
	m.mu.Lock()
	if m.st.Mode == mode {
		m.st.State = "error"
		m.st.LastError = msg
	}
	m.mu.Unlock()
	m.emitter.emit(nodeEvent{Event: "tunnel_error", Mode: mode, Message: msg})
}

func (m *tunnelManager) scanOutput(mode string, r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 256*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if mode == tunnelModeTSFunnel && strings.HasPrefix(line, "{") {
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
					m.st.LastError = ""
					m.mu.Unlock()
					m.emitter.emit(nodeEvent{Event: "tunnel_auth_url", Mode: mode, AuthURL: ev.URL})
				case "connected":
					m.mu.Lock()
					if ev.URL != "" {
						m.st.PublicURL = ev.URL
					}
					m.st.AuthURL = ""
					m.st.State = "connected"
					m.st.LastError = ""
					m.mu.Unlock()
					m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: mode, URL: ev.URL, FQDN: ev.FQDN})
				case "ready":
					m.mu.Lock()
					if ev.URL != "" {
						m.st.PublicURL = ev.URL
					}
					m.st.AuthURL = ""
					m.st.State = "connected"
					m.st.LastError = ""
					m.mu.Unlock()
					m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: mode, URL: ev.URL, FQDN: ev.FQDN})
				case "error":
					m.mu.Lock()
					m.st.LastError = ev.Message
					m.mu.Unlock()
					m.emitter.emit(nodeEvent{Event: "tunnel_error", Mode: mode, Code: ev.Code, Message: ev.Message})
				}
				continue
			}
		}
		if mode == tunnelModeCFQuick {
			if match := tryCloudflareURLRe.FindString(line); match != "" {
				m.mu.Lock()
				already := m.st.PublicURL == match && m.st.State == "connected"
				m.st.PublicURL = match
				m.st.State = "connected"
				m.st.LastError = ""
				m.mu.Unlock()
				if !already {
					m.emitter.emit(nodeEvent{Event: "tunnel_ready", Mode: mode, URL: match})
				}
			}
		}
	}
}

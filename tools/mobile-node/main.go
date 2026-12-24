package main

import (
	"context"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func main() {
	ConfigureAndroidDNS()

	portFlag := flag.Int("port", 8790, "Local HTTP port for the Android node MCP server")
	hostFlag := flag.String("host", "127.0.0.1", "Bind host (default loopback for tunnel-only exposure)")
	deviceIDFlag := flag.String("device-id", "", "Persistent and_<base32> device identifier")
	deviceNameFlag := flag.String("device-name", "LocalMCP (Android)", "Human-readable node name")
	bridgeURLFlag := flag.String("bridge-url", "", "Android PhoneLocalRpcServer base URL (http://127.0.0.1:<port>)")
	bridgeTokEnvFlag := flag.String("bridge-token-env", "LOCALMCP_BRIDGE_TOKEN", "Env var containing bridge auth token")
	secretEnvFlag := flag.String("secret-env", "LOCALMCP_SECRET_KEY", "Env var containing MCP secret key")
	artifactDirFlag := flag.String("artifact-dir", "", "Writable directory for node state & tunnel configs")
	nativeLibDirFlag := flag.String("native-lib-dir", "", "Android nativeLibraryDir containing lib*.so tunnel binaries")
	tunnelModeFlag := flag.String("tunnel-mode", "none", "Initial tunnel mode: none|cloudflare_quick|cloudflare_token|frp|tailscale_funnel")
	permissionFlag := flag.String("permission", "readonly", "Initial peer permission: readonly|readwrite")
	frpConfigFlag := flag.String("frp-config", "", "Path to frpc TOML/INI config file")
	cfTokenEnvFlag := flag.String("cf-token-env", "LOCALMCP_CF_TUNNEL_TOKEN", "Env var containing Cloudflare named tunnel token")
	cfHostnameFlag := flag.String("cf-hostname", "", "Optional Cloudflare fixed hostname or subdomain prefix")
	tsHostnameFlag := flag.String("ts-hostname", "", "Tailscale Funnel hostname")
	tsAuthKeyEnvFlag := flag.String("ts-authkey-env", "TS_AUTHKEY", "Env var containing optional Tailscale auth key")
	versionFlag := flag.Bool("version", false, "Print version and exit")
	flag.Parse()

	if *versionFlag {
		fmt.Printf("localmcp-mobile-node %s\n", nodeVersion)
		return
	}

	emitter := newEventEmitter(os.Stdout)
	nativeLibDir := strings.TrimSpace(*nativeLibDirFlag)
	if nativeLibDir == "" {
		nativeLibDir = strings.TrimSpace(os.Getenv("LOCALMCP_NATIVE_LIB_DIR"))
	}
	artifactDir := strings.TrimSpace(*artifactDirFlag)
	if artifactDir == "" {
		artifactDir = os.TempDir()
	}
	_ = os.MkdirAll(artifactDir, 0o700)

	bindHost := strings.TrimSpace(*hostFlag)
	secretKey := strings.TrimSpace(os.Getenv(strings.TrimSpace(*secretEnvFlag)))
	if bindHost == "" {
		bindHost = "127.0.0.1"
	}
	// Fail-closed: never expose a non-loopback listener without a configured secret key.
	if !isLoopbackHost(bindHost) && secretKey == "" {
		emitter.emit(nodeEvent{Event: "error", Code: "missing_secret", Message: "Refusing to bind non-loopback host without LOCALMCP_SECRET_KEY"})
		os.Exit(1)
	}

	addr := fmt.Sprintf("%s:%d", bindHost, *portFlag)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		emitter.emit(nodeEvent{Event: "error", Code: "listen_failed", Message: err.Error()})
		os.Exit(1)
	}
	actualPort := ln.Addr().(*net.TCPAddr).Port

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	tunnels := newTunnelManager(ctx, emitter, actualPort, artifactDir, nativeLibDir, strings.TrimSpace(*deviceIDFlag))
	tunnels.setFrpConfig(*frpConfigFlag)
	cfTokenVal := strings.TrimSpace(os.Getenv("LOCALMCP_CF_TOKEN"))
	if cfTokenVal == "" {
		cfTokenVal = strings.TrimSpace(os.Getenv(strings.TrimSpace(*cfTokenEnvFlag)))
	}
	tunnels.setCFToken(cfTokenVal)
	cfHostVal := strings.TrimSpace(*cfHostnameFlag)
	if cfHostVal == "" {
		cfHostVal = strings.TrimSpace(os.Getenv("LOCALMCP_CF_HOSTNAME"))
	}
	tunnels.setCFHostname(cfHostVal)
	tunnels.setTSHostname(*tsHostnameFlag)
	tunnels.setTSAuthKey(os.Getenv(strings.TrimSpace(*tsAuthKeyEnvFlag)))

	srv := &nodeServer{
		deviceID:   strings.TrimSpace(*deviceIDFlag),
		deviceName: strings.TrimSpace(*deviceNameFlag),
		secretKey:  secretKey,
		permission: normalizePermission(*permissionFlag),
		rpc:        newRPCClient(*bridgeURLFlag, os.Getenv(strings.TrimSpace(*bridgeTokEnvFlag))),
		tunnels:    tunnels,
		oauth:      newOAuthStore(),
	}

	httpSrv := &http.Server{
		Handler:           srv.handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		emitter.emit(nodeEvent{Event: "ready", Port: actualPort, DeviceID: srv.deviceID, Mode: normalizeTunnelMode(*tunnelModeFlag)})
		if mode := normalizeTunnelMode(*tunnelModeFlag); mode != tunnelModeNone {
			_ = tunnels.switchMode(mode)
		}
	}()

	errCh := make(chan error, 1)
	go func() {
		errCh <- httpSrv.Serve(ln)
	}()

	select {
	case <-ctx.Done():
	case serveErr := <-errCh:
		if serveErr != nil && serveErr != http.ErrServerClosed {
			emitter.emit(nodeEvent{Event: "error", Code: "serve_failed", Message: serveErr.Error()})
		}
	}

	tunnels.stop()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(shutdownCtx)
}

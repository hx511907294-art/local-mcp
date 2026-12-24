package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	mcpProtocolVersion = "2026-07-28"
	nodeVersion        = "0.1.0"
)

type phoneToolSpec struct {
	Name        string
	Action      string
	Description string
	ReadOnly    bool
	Properties  map[string]any
	Required    []string
}

var phoneTools = []phoneToolSpec{
	{Name: "phone_status", Action: "status", Description: "Read Android node accessibility, pause, and service status.", ReadOnly: true},
	{Name: "phone_get_tree", Action: "get_tree", Description: "Read the current Android screen accessibility node tree.", ReadOnly: true, Properties: map[string]any{"max_depth": map[string]any{"type": "integer"}, "only_visible": map[string]any{"type": "boolean"}}},
	{Name: "phone_find", Action: "find", Description: "Find accessibility nodes on the Android screen.", ReadOnly: true, Properties: map[string]any{"text": map[string]any{"type": "string"}, "id": map[string]any{"type": "string"}, "content_desc": map[string]any{"type": "string"}}},
	{Name: "phone_screenshot", Action: "screenshot", Description: "Capture a screenshot of the current Android screen.", ReadOnly: true, Properties: map[string]any{"max_width": map[string]any{"type": "integer"}, "quality": map[string]any{"type": "integer"}}},
	{Name: "phone_list_apps", Action: "list_apps", Description: "List launchable Android apps on this device.", ReadOnly: true, Properties: map[string]any{"query": map[string]any{"type": "string"}}},
	{Name: "phone_get_notifications", Action: "get_notifications", Description: "Read active Android notifications on this device.", ReadOnly: true, Properties: map[string]any{"package_filter": map[string]any{"type": "string"}, "limit": map[string]any{"type": "integer"}, "only_replyable": map[string]any{"type": "boolean"}}},
	{Name: "phone_wait", Action: "wait", Description: "Wait for a matching UI condition on the Android screen.", ReadOnly: true, Properties: map[string]any{"text": map[string]any{"type": "string"}, "timeout_ms": map[string]any{"type": "integer"}}},
	{Name: "phone_click", Action: "click", Description: "Click a screen node or coordinate on the Android device.", ReadOnly: false, Properties: map[string]any{"text": map[string]any{"type": "string"}, "id": map[string]any{"type": "string"}, "x": map[string]any{"type": "number"}, "y": map[string]any{"type": "number"}}},
	{Name: "phone_type", Action: "type", Description: "Type text into the focused Android input field.", ReadOnly: false, Properties: map[string]any{"text": map[string]any{"type": "string"}, "clear": map[string]any{"type": "boolean"}}, Required: []string{"text"}},
	{Name: "phone_scroll", Action: "scroll", Description: "Scroll on the Android screen in a direction.", ReadOnly: false, Properties: map[string]any{"direction": map[string]any{"type": "string"}, "amount": map[string]any{"type": "number"}}},
	{Name: "phone_drag", Action: "drag", Description: "Perform a drag gesture on the Android screen.", ReadOnly: false, Properties: map[string]any{"x1": map[string]any{"type": "number"}, "y1": map[string]any{"type": "number"}, "x2": map[string]any{"type": "number"}, "y2": map[string]any{"type": "number"}}},
	{Name: "phone_pinch", Action: "pinch", Description: "Perform a pinch gesture on the Android screen.", ReadOnly: false, Properties: map[string]any{"scale": map[string]any{"type": "number"}}},
	{Name: "phone_key", Action: "key", Description: "Send a keyboard or IME key event on Android.", ReadOnly: false, Properties: map[string]any{"key": map[string]any{"type": "string"}}, Required: []string{"key"}},
	{Name: "phone_global_action", Action: "global_action", Description: "Trigger a global Android action such as back, home, or wake.", ReadOnly: false, Properties: map[string]any{"action": map[string]any{"type": "string"}}, Required: []string{"action"}},
	{Name: "phone_open_app", Action: "open_app", Description: "Launch an installed Android app by package or name.", ReadOnly: false, Properties: map[string]any{"app": map[string]any{"type": "string"}, "timeout_ms": map[string]any{"type": "integer"}}, Required: []string{"app"}},
	{Name: "phone_open_url", Action: "open_url", Description: "Open an allowed URL on the Android device.", ReadOnly: false, Properties: map[string]any{"url": map[string]any{"type": "string"}}, Required: []string{"url"}},
	{Name: "phone_clipboard", Action: "clipboard", Description: "Read or write the Android clipboard.", ReadOnly: false, Properties: map[string]any{"action": map[string]any{"type": "string"}, "text": map[string]any{"type": "string"}}, Required: []string{"action"}},
	{Name: "phone_files", Action: "files", Description: "List, stat, read, write, mkdir, copy, or delete files in Android shared external storage (location='storage', requires All Files Access) or app-private inbox (location='inbox', default). Reads are capped at 2 MB.", ReadOnly: false, Properties: map[string]any{"action": map[string]any{"type": "string", "description": "Operation: list, get, read, stat, write, mkdir, delete, or copy."}, "location": map[string]any{"type": "string", "description": "Root location: 'inbox' (default app-private transfer inbox) or 'storage' (shared /sdcard storage, requires All Files Access)."}, "path": map[string]any{"type": "string", "description": "Relative path inside the selected root (forward slashes only, no '..')."}, "destination": map[string]any{"type": "string", "description": "Destination relative path for write, mkdir, or copy."}, "destination_location": map[string]any{"type": "string", "description": "Optional destination root for copy ('inbox' or 'storage')."}, "content": map[string]any{"type": "string", "description": "UTF-8 text or base64 payload for action=write."}, "encoding": map[string]any{"type": "string", "description": "Encoding for read/get/write: 'utf8' or 'base64'."}, "append": map[string]any{"type": "boolean", "description": "Append to existing file instead of overwriting on write."}, "overwrite": map[string]any{"type": "boolean", "description": "Whether write/copy may overwrite an existing file (default true)."}, "offset": map[string]any{"type": "integer", "description": "Byte offset for read/get (default 0)."}, "max_bytes": map[string]any{"type": "integer", "description": "Max bytes to read (capped at 2 MB)."}, "recursive": map[string]any{"type": "boolean", "description": "Recursive list or delete for directories."}, "limit": map[string]any{"type": "integer", "description": "Maximum directory entries returned by list (default 200, max 1000)."}, "file_id": map[string]any{"type": "string", "description": "Transient transfer file ID for inbox operations."}}, Required: []string{"action"}},
	{Name: "phone_reply_notification", Action: "reply_notification", Description: "Reply to a replyable Android notification.", ReadOnly: false, Properties: map[string]any{"key": map[string]any{"type": "string"}, "text": map[string]any{"type": "string"}}, Required: []string{"key", "text"}},
	{Name: "phone_read_list", Action: "read_list", Description: "Scroll and read items from an Android list view.", ReadOnly: false, Properties: map[string]any{"max_scrolls": map[string]any{"type": "integer"}}},
	{Name: "phone_release", Action: "release", Description: "Release active screen hold lease on the Android node.", ReadOnly: false},
}

func findPhoneTool(name string) (phoneToolSpec, bool) {
	clean := strings.TrimSpace(name)
	for _, spec := range phoneTools {
		if spec.Name == clean {
			return spec, true
		}
	}
	return phoneToolSpec{}, false
}

func isToolAllowedInReadonly(spec phoneToolSpec, args map[string]any) bool {
	if spec.ReadOnly {
		return true
	}
	op := strings.ToLower(strings.TrimSpace(fmt.Sprint(args["action"])))
	if spec.Name == "phone_clipboard" && op == "get" {
		return true
	}
	if spec.Name == "phone_files" && (op == "list" || op == "get" || op == "read" || op == "stat") {
		return true
	}
	return false
}

type nodeServer struct {
	deviceID   string
	deviceName string
	secretKey  string
	permission string
	rpc        *rpcClient
	tunnels    *tunnelManager
}

func (s *nodeServer) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/api/peer/status", s.handlePeerStatus)
	mux.HandleFunc("/api/node/tunnel", s.handleTunnelControl)
	mux.HandleFunc("/mcp", s.handleMCP)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, x-secret-key, x-peer-token, X-LocalMCP-Caller")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	buf, err := json.Marshal(v)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_, _ = w.Write(buf)
}

func (s *nodeServer) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	ts := s.tunnels.status()
	resp := map[string]any{
		"ok":         true,
		"deviceId":   s.deviceID,
		"deviceName": s.deviceName,
		"platform":   "android",
		"role":       "mobile-node",
		"version":    nodeVersion,
		"permission": s.permission,
		"tunnel":     ts,
	}
	if s.rpc != nil && s.rpc.baseURL != "" {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if bh, err := s.rpc.health(ctx); err == nil {
			resp["bridge"] = bh
		} else {
			resp["bridgeError"] = err.Error()
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *nodeServer) handlePeerStatus(w http.ResponseWriter, r *http.Request) {
	if !authorizeRequest(r, s.secretKey) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	ts := s.tunnels.status()
	publicEndpoints := []string{}
	if ts.PublicURL != "" {
		publicEndpoints = append(publicEndpoints, ts.PublicURL)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"deviceId":        s.deviceID,
		"serverName":      s.deviceName,
		"platform":        "android",
		"permission":      s.permission,
		"publicUrl":       ts.PublicURL,
		"publicEndpoints": publicEndpoints,
		"tunnelMode":      ts.Mode,
		"tunnelState":     ts.State,
		"toolCount":       len(phoneTools),
	})
}

func (s *nodeServer) handleTunnelControl(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRemote(r) || !authorizeRequest(r, s.secretKey) {
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "loopback control only"})
		return
	}
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "tunnel": s.tunnels.status()})
	case http.MethodPost:
		var req struct {
			Mode        string `json:"mode"`
			FrpConfig   string `json:"frpConfig"`
			TSHostname  string `json:"tsHostname"`
			CFHostname  string `json:"cfHostname"`
			CFToken     string `json:"cfToken"`
			ResetCFAuth bool   `json:"resetCfAuth"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 32*1024)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		mode := normalizeTunnelMode(req.Mode)
		if req.ResetCFAuth {
			resetCloudflareAuthFiles(s.tunnels.artifactDir)
			s.tunnels.setCFToken("")
		}
		if req.FrpConfig != "" {
			s.tunnels.setFrpConfig(req.FrpConfig)
		}
		if req.TSHostname != "" {
			s.tunnels.setTSHostname(req.TSHostname)
		}
		if req.CFHostname != "" {
			s.tunnels.setCFHostname(req.CFHostname)
		}
		if req.CFToken != "" {
			s.tunnels.setCFToken(req.CFToken)
		}
		if err := s.tunnels.switchMode(mode); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "tunnel": s.tunnels.status()})
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
	}
}

type jsonRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

func (s *nodeServer) handleMCP(w http.ResponseWriter, r *http.Request) {
	if !authorizeRequest(r, s.secretKey) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"jsonrpc": "2.0",
			"id":      nil,
			"error":   map[string]any{"code": -32001, "message": "Unauthorized"},
		})
		return
	}
	if r.Method == http.MethodGet {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 4*1024*1024))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"jsonrpc": "2.0", "id": nil, "error": map[string]any{"code": -32700, "message": "read error"}})
		return
	}
	var req jsonRPCRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"jsonrpc": "2.0", "id": nil, "error": map[string]any{"code": -32700, "message": "parse error"}})
		return
	}
	if req.Method == "notifications/initialized" {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	switch req.Method {
	case "initialize":
		writeJSON(w, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      req.ID,
			"result": map[string]any{
				"protocolVersion": mcpProtocolVersion,
				"capabilities":    map[string]any{"tools": map[string]any{"listChanged": true}},
				"serverInfo": map[string]any{
					"name":    s.deviceName,
					"version": nodeVersion,
				},
			},
		})
	case "ping":
		writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": map[string]any{}})
	case "tools/list":
		tools := make([]map[string]any, 0, len(phoneTools))
		for _, spec := range phoneTools {
			props := spec.Properties
			if props == nil {
				props = map[string]any{}
			}
			schema := map[string]any{
				"type":                 "object",
				"properties":           props,
				"additionalProperties": false,
			}
			if len(spec.Required) > 0 {
				schema["required"] = spec.Required
			}
			tools = append(tools, map[string]any{
				"name":        spec.Name,
				"description": spec.Description,
				"inputSchema": schema,
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      req.ID,
			"result":  map[string]any{"tools": tools, "ttlMs": 0, "cacheScope": "private"},
		})
	case "tools/call":
		var callParams struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &callParams); err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"error":   map[string]any{"code": -32602, "message": "invalid tools/call params"},
			})
			return
		}
		spec, ok := findPhoneTool(callParams.Name)
		if !ok {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  toolErrorResult(fmt.Sprintf("Unknown phone tool: %s", callParams.Name)),
			})
			return
		}
		if s.permission == "readonly" && !isToolAllowedInReadonly(spec, callParams.Arguments) {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  toolErrorResult(fmt.Sprintf("Tool '%s' is blocked in readonly mode on this Android node.", spec.Name)),
			})
			return
		}
		caller := strings.TrimSpace(r.Header.Get("X-LocalMCP-Caller"))
		if caller == "" {
			caller = "mcp-peer"
		}
		res, err := s.rpc.call(r.Context(), spec.Action, callParams.Arguments, caller)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  toolErrorResult(err.Error()),
			})
			return
		}
		encoded, _ := json.Marshal(res)
		writeJSON(w, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      req.ID,
			"result": map[string]any{
				"content":           []map[string]any{{"type": "text", "text": string(encoded)}},
				"structuredContent": res,
				"isError":           res["ok"] == false || res["error_code"] != nil,
			},
		})
	default:
		writeJSON(w, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      req.ID,
			"error":   map[string]any{"code": -32601, "message": fmt.Sprintf("Method not found: %s", req.Method)},
		})
	}
}

func toolErrorResult(msg string) map[string]any {
	return map[string]any{
		"content": []map[string]any{{"type": "text", "text": msg}},
		"isError": true,
	}
}

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"sync"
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
	{
		Name:        "phone_act",
		Action:      "",
		Description: "Run Android actions (click, type, scroll, drag, pinch, key, global_action, open_app, open_url, clipboard, read_list, release) or batch steps/actions (max 20, screenshot last).",
		ReadOnly:    false,
		Properties: map[string]any{
			"action":            map[string]any{"type": "string"},
			"steps":             map[string]any{"type": "array", "minItems": 1, "maxItems": 20, "items": map[string]any{"type": "object"}},
			"actions":           map[string]any{"type": "array", "minItems": 1, "maxItems": 20, "items": map[string]any{"type": "object"}},
			"node_id":           map[string]any{"type": "integer"},
			"target":            map[string]any{"type": "object"},
			"text":              map[string]any{"type": "string"},
			"desc":              map[string]any{"type": "string"},
			"hint":              map[string]any{"type": "string"},
			"text_regex":        map[string]any{"type": "string"},
			"res_id":            map[string]any{"type": "string"},
			"class":             map[string]any{"type": "string"},
			"editable":          map[string]any{"type": "boolean"},
			"clickable":         map[string]any{"type": "boolean"},
			"within":            map[string]any{"type": "object"},
			"index":             map[string]any{"type": "integer"},
			"x":                 map[string]any{"type": "integer"},
			"y":                 map[string]any{"type": "integer"},
			"x1":                map[string]any{"type": "integer"},
			"y1":                map[string]any{"type": "integer"},
			"x2":                map[string]any{"type": "integer"},
			"y2":                map[string]any{"type": "integer"},
			"from_node_id":      map[string]any{"type": "integer"},
			"to_node_id":        map[string]any{"type": "integer"},
			"from":              map[string]any{"type": "object"},
			"to":                map[string]any{"type": "object"},
			"center_x":          map[string]any{"type": "integer"},
			"center_y":          map[string]any{"type": "integer"},
			"scale":             map[string]any{"type": "number"},
			"direction":         map[string]any{"type": "string"},
			"until_text":        map[string]any{"type": "string"},
			"exact":             map[string]any{"type": "boolean"},
			"max_scrolls":       map[string]any{"type": "integer"},
			"max_items":         map[string]any{"type": "integer"},
			"item_res_id":       map[string]any{"type": "string"},
			"stop_on_text":      map[string]any{"type": "string"},
			"stop_regex":        map[string]any{"type": "string"},
			"group_selector":    map[string]any{"type": "object"},
			"key":               map[string]any{"type": "string"},
			"repeat":            map[string]any{"type": "integer"},
			"append":            map[string]any{"type": "boolean"},
			"ime_fallback":      map[string]any{"type": "boolean"},
			"submit":            map[string]any{"type": "boolean"},
			"long_click":        map[string]any{"type": "boolean"},
			"double_click":      map[string]any{"type": "boolean"},
			"global_action":     map[string]any{"type": "string"},
			"app":               map[string]any{"type": "string"},
			"url":               map[string]any{"type": "string"},
			"allow_deep_link":   map[string]any{"type": "boolean"},
			"wait_package":      map[string]any{"type": "string"},
			"clipboard_action":  map[string]any{"type": "string"},
			"reply_key":         map[string]any{"type": "string"},
			"message":           map[string]any{"type": "string"},
			"operation_id":      map[string]any{"type": "string"},
			"allow_duplicate":   map[string]any{"type": "boolean"},
			"coord_space":       map[string]any{"type": "string"},
			"screenshot_id":     map[string]any{"type": "string"},
			"hold_ms":           map[string]any{"type": "integer"},
			"duration_ms":       map[string]any{"type": "integer"},
			"timeout_ms":        map[string]any{"type": "integer"},
			"return_tree":       map[string]any{"type": "boolean"},
			"return_screenshot": map[string]any{"type": "boolean"},
			"settle":            map[string]any{"type": "string"},
		},
	},
	{Name: "phone_status", Action: "status", Description: "Read Android node accessibility, pause, and service status.", ReadOnly: true},
	{
		Name:        "phone_inspect",
		Action:      "get_tree",
		Description: "Inspect Android UI: get_tree (default), find nodes, list_apps, or wait for UI state.",
		ReadOnly:    true,
		Properties: map[string]any{
			"action":           map[string]any{"type": "string"},
			"format":           map[string]any{"type": "string"},
			"only_interactive": map[string]any{"type": "boolean"},
			"max_nodes":        map[string]any{"type": "integer"},
			"query":            map[string]any{"type": "string"},
			"text":             map[string]any{"type": "string"},
			"text_gone":        map[string]any{"type": "string"},
			"exact":            map[string]any{"type": "boolean"},
			"package":          map[string]any{"type": "string"},
			"desc":             map[string]any{"type": "string"},
			"hint":             map[string]any{"type": "string"},
			"text_regex":       map[string]any{"type": "string"},
			"res_id":           map[string]any{"type": "string"},
			"class":            map[string]any{"type": "string"},
			"editable":         map[string]any{"type": "boolean"},
			"clickable":        map[string]any{"type": "boolean"},
			"index":            map[string]any{"type": "integer"},
			"max":              map[string]any{"type": "integer"},
			"timeout_ms":       map[string]any{"type": "integer"},
			"return_tree":      map[string]any{"type": "boolean"},
			"settle":           map[string]any{"type": "string"},
		},
	},
	{Name: "phone_screenshot", Action: "screenshot", Description: "Capture a screenshot of the current Android screen.", ReadOnly: true, Properties: map[string]any{"max_width": map[string]any{"type": "integer"}, "quality": map[string]any{"type": "integer"}, "grid": map[string]any{"type": "boolean"}, "grid_step": map[string]any{"type": "integer"}, "center_x": map[string]any{"type": "integer"}, "center_y": map[string]any{"type": "integer"}, "zoom": map[string]any{"type": "number"}, "coord_space": map[string]any{"type": "string"}, "screenshot_id": map[string]any{"type": "string"}, "crop": map[string]any{"type": "object"}}},
	{Name: "phone_files", Action: "files", Description: "List, stat, read, write, mkdir, copy, or delete files in Android shared external storage (location='storage', requires All Files Access) or app-private inbox (location='inbox', default). Reads are capped at 2 MB.", ReadOnly: false, Properties: map[string]any{"action": map[string]any{"type": "string", "description": "Operation: list, get, read, stat, write, mkdir, delete, or copy."}, "location": map[string]any{"type": "string", "description": "Root location: 'inbox' (default app-private transfer inbox) or 'storage' (shared /sdcard storage, requires All Files Access)."}, "path": map[string]any{"type": "string", "description": "Relative path inside the selected root (forward slashes only, no '..')."}, "destination": map[string]any{"type": "string", "description": "Destination relative path for write, mkdir, or copy."}, "destination_location": map[string]any{"type": "string", "description": "Optional destination root for copy ('inbox' or 'storage')."}, "content": map[string]any{"type": "string", "description": "UTF-8 text or base64 payload for action=write."}, "encoding": map[string]any{"type": "string", "description": "Encoding for read/get/write: 'utf8' or 'base64'."}, "append": map[string]any{"type": "boolean", "description": "Append to existing file instead of overwriting on write."}, "overwrite": map[string]any{"type": "boolean", "description": "Whether write/copy may overwrite an existing file (default true)."}, "offset": map[string]any{"type": "integer", "description": "Byte offset for read/get (default 0)."}, "max_bytes": map[string]any{"type": "integer", "description": "Max bytes to read (capped at 2 MB)."}, "recursive": map[string]any{"type": "boolean", "description": "Recursive list or delete for directories."}, "limit": map[string]any{"type": "integer", "description": "Maximum directory entries returned by list (default 200, max 1000)."}, "file_id": map[string]any{"type": "string", "description": "Transient transfer file ID for inbox operations."}}, Required: []string{"action"}},
	{
		Name:        "phone_notifications",
		Action:      "get_notifications",
		Description: "Read active Android notifications (list) or reply to a notification (reply).",
		ReadOnly:    false,
		Properties: map[string]any{
			"action":          map[string]any{"type": "string"},
			"package_filter":  map[string]any{"type": "string"},
			"limit":           map[string]any{"type": "integer"},
			"only_replyable":  map[string]any{"type": "boolean"},
			"reply_key":       map[string]any{"type": "string"},
			"message":         map[string]any{"type": "string"},
			"operation_id":    map[string]any{"type": "string"},
			"allow_duplicate": map[string]any{"type": "boolean"},
		},
	},
}

var legacyPhoneToolActions = map[string]struct {
	action   string
	readOnly bool
}{
	"phone_get_tree":          {action: "get_tree", readOnly: true},
	"phone_find":              {action: "find", readOnly: true},
	"phone_list_apps":         {action: "list_apps", readOnly: true},
	"phone_get_notifications": {action: "get_notifications", readOnly: true},
	"phone_wait":              {action: "wait", readOnly: true},
	"phone_click":             {action: "click", readOnly: false},
	"phone_type":              {action: "type", readOnly: false},
	"phone_scroll":            {action: "scroll", readOnly: false},
	"phone_drag":              {action: "drag", readOnly: false},
	"phone_pinch":             {action: "pinch", readOnly: false},
	"phone_key":               {action: "key", readOnly: false},
	"phone_global_action":     {action: "global_action", readOnly: false},
	"phone_open_app":          {action: "open_app", readOnly: false},
	"phone_open_url":          {action: "open_url", readOnly: false},
	"phone_clipboard":         {action: "clipboard", readOnly: false},
	"phone_reply_notification": {action: "reply_notification", readOnly: false},
	"phone_read_list":         {action: "read_list", readOnly: false},
	"phone_release":           {action: "release", readOnly: false},
}

var phoneReadOnlyActions = map[string]bool{
	"status":            true,
	"get_tree":          true,
	"find":              true,
	"screenshot":        true,
	"list_apps":         true,
	"get_notifications": true,
	"wait":              true,
}

var phoneAllowedActActions = map[string]bool{
	"status":             true,
	"get_tree":           true,
	"find":               true,
	"screenshot":         true,
	"list_apps":          true,
	"get_notifications":  true,
	"wait":               true,
	"click":              true,
	"type":               true,
	"scroll":             true,
	"drag":               true,
	"pinch":              true,
	"key":                true,
	"global_action":      true,
	"open_app":           true,
	"open_url":           true,
	"clipboard":          true,
	"files":              true,
	"reply_notification": true,
	"read_list":          true,
	"release":            true,
}

var phoneBatchAllowedStepActions = map[string]bool{
	"status":             true,
	"get_tree":           true,
	"find":               true,
	"screenshot":         true,
	"list_apps":          true,
	"get_notifications":  true,
	"wait":               true,
	"click":              true,
	"type":               true,
	"scroll":             true,
	"drag":               true,
	"pinch":              true,
	"key":                true,
	"global_action":      true,
	"open_app":           true,
	"open_url":           true,
	"clipboard":          true,
	"files":              true,
	"reply_notification": true,
	"read_list":          true,
}

var phoneIntKeys = map[string]struct{}{
	"node_id": {}, "from_node_id": {}, "to_node_id": {}, "index": {},
	"x": {}, "y": {}, "x1": {}, "y1": {}, "x2": {}, "y2": {},
	"center_x": {}, "center_y": {}, "width": {}, "height": {},
	"max_nodes": {}, "max": {}, "limit": {}, "max_scrolls": {}, "max_items": {},
	"duration_ms": {}, "hold_ms": {}, "repeat": {}, "timeout_ms": {},
	"max_width": {}, "quality": {}, "grid_step": {},
	"offset": {}, "max_bytes": {},
}

func cloneArgMap(raw map[string]any) map[string]any {
	if raw == nil {
		return map[string]any{}
	}
	out := make(map[string]any, len(raw))
	for k, v := range raw {
		out[k] = v
	}
	return out
}

func canonicalPhoneActName(raw string) string {
	clean := strings.ToLower(strings.TrimSpace(raw))
	if clean == "launch_app" {
		return "open_app"
	}
	return clean
}

func normalizePhoneToolArgs(toolName string, raw map[string]any) map[string]any {
	out := cloneArgMap(raw)
	// Map legacy/friendly aliases so callers never trip Java's strict key validator.
	switch toolName {
	case "phone_get_tree":
		delete(out, "max_depth")
		delete(out, "only_visible")
	case "phone_find", "phone_click", "phone_wait":
		if id, ok := out["id"]; ok {
			if _, exists := out["res_id"]; !exists {
				out["res_id"] = id
			}
			delete(out, "id")
		}
		if cd, ok := out["content_desc"]; ok {
			if _, exists := out["desc"]; !exists {
				out["desc"] = cd
			}
			delete(out, "content_desc")
		}
	case "phone_scroll":
		delete(out, "amount")
	case "phone_type":
		if clr, ok := out["clear"]; ok {
			if b, isBool := clr.(bool); isBool && b {
				if _, exists := out["append"]; !exists {
					out["append"] = false
				}
			}
			delete(out, "clear")
		}
	case "phone_clipboard":
		if act, ok := out["action"].(string); ok {
			switch strings.ToLower(strings.TrimSpace(act)) {
			case "get":
				out["action"] = "read"
			case "set":
				out["action"] = "write"
			}
		}
	case "phone_reply_notification":
		if rk, ok := out["key"]; ok {
			if _, exists := out["reply_key"]; !exists {
				out["reply_key"] = rk
			}
			delete(out, "key")
		}
		if msg, ok := out["text"]; ok {
			if _, exists := out["message"]; !exists {
				out["message"] = msg
			}
			delete(out, "text")
		}
	}
	// Coerce numeric JSON floats into exact integer values for Java strictInt().
	for k, v := range out {
		if _, isIntKey := phoneIntKeys[k]; !isIntKey {
			continue
		}
		if f, ok := v.(float64); ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
			out[k] = int64(math.Round(f))
		}
	}
	return out
}

func disambiguatePhoneActionArgs(rpcAction string, args map[string]any) map[string]any {
	out := normalizePhoneToolArgs("phone_"+rpcAction, args)
	switch rpcAction {
	case "global_action":
		if ga, ok := out["global_action"]; ok {
			out["action"] = ga
			delete(out, "global_action")
		} else if nm, ok := out["name"]; ok {
			out["action"] = nm
			delete(out, "name")
		}
	case "clipboard":
		if ca, ok := out["clipboard_action"]; ok {
			out["action"] = ca
			delete(out, "clipboard_action")
		} else if op, ok := out["op"]; ok {
			out["action"] = op
			delete(out, "op")
		} else if g, ok := out["get"].(bool); ok && g {
			out["action"] = "read"
			delete(out, "get")
		} else if s, ok := out["set"].(string); ok {
			out["action"] = "write"
			if _, hasText := out["text"]; !hasText {
				out["text"] = s
			}
			delete(out, "set")
		}
		if act, ok := out["action"].(string); ok {
			switch strings.ToLower(strings.TrimSpace(act)) {
			case "get":
				out["action"] = "read"
			case "set":
				out["action"] = "write"
			}
		}
	case "files":
		if fa, ok := out["file_action"]; ok {
			out["action"] = fa
			delete(out, "file_action")
		} else if op, ok := out["op"]; ok {
			if _, hasAct := out["action"]; !hasAct {
				out["action"] = op
			}
			delete(out, "op")
		}
	}
	return out
}

type resolvedPhoneCall struct {
	RpcAction     string
	Args          map[string]any
	CanonicalTool string
	ReadOnly      bool
}

func normalizeBatchSteps(rawList []any) ([]any, error) {
	if len(rawList) == 0 {
		return nil, fmt.Errorf("batch requires a non-empty steps array")
	}
	if len(rawList) > 20 {
		return nil, fmt.Errorf("batch supports at most 20 steps")
	}
	out := make([]any, 0, len(rawList))
	for i, item := range rawList {
		stepMap, ok := item.(map[string]any)
		if !ok || stepMap == nil {
			return nil, fmt.Errorf("batch step %d must be an object", i)
		}
		if _, hasNested := stepMap["steps"]; hasNested {
			return nil, fmt.Errorf("batch step %d cannot nest steps", i)
		}
		if _, hasNested := stepMap["actions"]; hasNested {
			return nil, fmt.Errorf("batch step %d cannot nest actions", i)
		}
		rawAct, _ := stepMap["action"].(string)
		stepAct := canonicalPhoneActName(rawAct)
		if !phoneBatchAllowedStepActions[stepAct] {
			return nil, fmt.Errorf("unsupported batch step action at index %d: %s", i, stepAct)
		}
		if stepAct == "screenshot" && i != len(rawList)-1 {
			return nil, fmt.Errorf("screenshot is only allowed as the final batch step")
		}
		cloned := cloneArgMap(stepMap)
		delete(cloned, "action")
		normalized := disambiguatePhoneActionArgs(stepAct, cloned)
		// Preserve sub-operation under a disambiguated key so Java keeps outer action separate.
		if subAct, hasSub := normalized["action"]; hasSub {
			switch stepAct {
			case "clipboard":
				normalized["clipboard_action"] = subAct
			case "global_action":
				normalized["global_action"] = subAct
			case "files":
				normalized["file_action"] = subAct
			}
		}
		normalized["action"] = stepAct
		out = append(out, normalized)
	}
	return out, nil
}

func resolvePhoneToolCall(name string, raw map[string]any) (resolvedPhoneCall, error) {
	cleanName := strings.TrimSpace(name)
	args := cloneArgMap(raw)

	switch cleanName {
	case "phone_status":
		return resolvedPhoneCall{RpcAction: "status", Args: normalizePhoneToolArgs(cleanName, args), CanonicalTool: cleanName, ReadOnly: true}, nil
	case "phone_screenshot":
		return resolvedPhoneCall{RpcAction: "screenshot", Args: normalizePhoneToolArgs(cleanName, args), CanonicalTool: cleanName, ReadOnly: true}, nil
	case "phone_files":
		return resolvedPhoneCall{RpcAction: "files", Args: normalizePhoneToolArgs(cleanName, args), CanonicalTool: cleanName, ReadOnly: false}, nil
	case "phone_inspect":
		rawAct, _ := args["action"].(string)
		subAct := strings.ToLower(strings.TrimSpace(rawAct))
		delete(args, "action")
		switch subAct {
		case "", "tree", "get_tree":
			subAct = "get_tree"
		case "apps", "list_apps":
			subAct = "list_apps"
		case "find", "wait":
		default:
			return resolvedPhoneCall{}, fmt.Errorf("unsupported phone_inspect action: %s", subAct)
		}
		return resolvedPhoneCall{
			RpcAction:     subAct,
			Args:          normalizePhoneToolArgs("phone_"+subAct, args),
			CanonicalTool: cleanName,
			ReadOnly:      true,
		}, nil
	case "phone_notifications":
		rawAct, _ := args["action"].(string)
		subAct := strings.ToLower(strings.TrimSpace(rawAct))
		delete(args, "action")
		switch subAct {
		case "", "list", "get", "get_notifications":
			subAct = "get_notifications"
		case "reply", "reply_notification":
			subAct = "reply_notification"
		default:
			return resolvedPhoneCall{}, fmt.Errorf("unsupported phone_notifications action: %s", subAct)
		}
		return resolvedPhoneCall{
			RpcAction:     subAct,
			Args:          normalizePhoneToolArgs("phone_"+subAct, args),
			CanonicalTool: cleanName,
			ReadOnly:      subAct == "get_notifications",
		}, nil
	case "phone_act":
		rawAct, _ := args["action"].(string)
		subAct := canonicalPhoneActName(rawAct)
		rawSteps, hasSteps := args["steps"]
		rawActions, hasActions := args["actions"]
		if hasSteps && hasActions {
			return resolvedPhoneCall{}, fmt.Errorf("pass either steps or actions, not both")
		}
		if hasSteps || hasActions || subAct == "batch" {
			if subAct != "" && subAct != "batch" {
				return resolvedPhoneCall{}, fmt.Errorf("cannot combine non-batch action %q with steps or actions", subAct)
			}
			chosen := rawSteps
			if hasActions {
				chosen = rawActions
			}
			list, ok := chosen.([]any)
			if !ok {
				return resolvedPhoneCall{}, fmt.Errorf("batch requires a steps array")
			}
			normSteps, err := normalizeBatchSteps(list)
			if err != nil {
				return resolvedPhoneCall{}, err
			}
			batchArgs := cloneArgMap(args)
			delete(batchArgs, "action")
			delete(batchArgs, "actions")
			batchArgs["steps"] = normSteps
			return resolvedPhoneCall{
				RpcAction:     "batch",
				Args:          batchArgs,
				CanonicalTool: cleanName,
				ReadOnly:      false,
			}, nil
		}
		if !phoneAllowedActActions[subAct] {
			return resolvedPhoneCall{}, fmt.Errorf("unsupported phone_act action: %s", subAct)
		}
		delete(args, "action")
		normArgs := disambiguatePhoneActionArgs(subAct, args)
		return resolvedPhoneCall{
			RpcAction:     subAct,
			Args:          normArgs,
			CanonicalTool: cleanName,
			ReadOnly:      phoneReadOnlyActions[subAct],
		}, nil
	}

	if legacy, ok := legacyPhoneToolActions[cleanName]; ok {
		return resolvedPhoneCall{
			RpcAction:     legacy.action,
			Args:          normalizePhoneToolArgs(cleanName, args),
			CanonicalTool: cleanName,
			ReadOnly:      legacy.readOnly,
		}, nil
	}
	return resolvedPhoneCall{}, fmt.Errorf("Unknown phone tool: %s", cleanName)
}

func isPhoneFilesReadOnlyOp(op string) bool {
	return op == "list" || op == "get" || op == "read" || op == "stat"
}

func isPhoneClipboardReadOnlyOp(op string) bool {
	return op == "get" || op == "read"
}

func isResolvedPhoneActionAllowedInReadonly(rpcAction string, args map[string]any) bool {
	if phoneReadOnlyActions[rpcAction] {
		return true
	}
	if rpcAction == "clipboard" {
		op := strings.ToLower(strings.TrimSpace(fmt.Sprint(args["action"])))
		return isPhoneClipboardReadOnlyOp(op)
	}
	if rpcAction == "files" {
		op := strings.ToLower(strings.TrimSpace(fmt.Sprint(args["action"])))
		return isPhoneFilesReadOnlyOp(op)
	}
	return false
}

func isResolvedPhoneCallAllowedInReadonly(call resolvedPhoneCall) bool {
	if call.RpcAction == "batch" {
		rawSteps, ok := call.Args["steps"].([]any)
		if !ok || len(rawSteps) == 0 || len(rawSteps) > 20 {
			return false
		}
		for _, item := range rawSteps {
			stepMap, ok := item.(map[string]any)
			if !ok || stepMap == nil {
				return false
			}
			if _, nested := stepMap["steps"]; nested {
				return false
			}
			if _, nested := stepMap["actions"]; nested {
				return false
			}
			stepAct := canonicalPhoneActName(fmt.Sprint(stepMap["action"]))
			checkArgs := cloneArgMap(stepMap)
			if stepAct == "clipboard" {
				if sub, ok := stepMap["clipboard_action"]; ok {
					checkArgs["action"] = sub
				} else {
					checkArgs["action"] = ""
				}
			} else if stepAct == "files" {
				if sub, ok := stepMap["file_action"]; ok {
					checkArgs["action"] = sub
				} else {
					checkArgs["action"] = ""
				}
			}
			if !isResolvedPhoneActionAllowedInReadonly(stepAct, checkArgs) {
				return false
			}
		}
		return true
	}
	return call.ReadOnly || isResolvedPhoneActionAllowedInReadonly(call.RpcAction, call.Args)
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
	if spec.Name == "phone_act" || spec.Name == "phone_notifications" || spec.Name == "phone_inspect" {
		resolved, err := resolvePhoneToolCall(spec.Name, args)
		if err != nil {
			return false
		}
		return isResolvedPhoneCallAllowedInReadonly(resolved)
	}
	op := strings.ToLower(strings.TrimSpace(fmt.Sprint(args["action"])))
	if spec.Name == "phone_clipboard" && isPhoneClipboardReadOnlyOp(op) {
		return true
	}
	if spec.Name == "phone_files" && isPhoneFilesReadOnlyOp(op) {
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
	oauthMu    sync.Mutex
	oauth      *oauthStore
}

func (s *nodeServer) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/.well-known/oauth-protected-resource", s.handleOAuthProtectedResource)
	mux.HandleFunc("/.well-known/oauth-protected-resource/mcp", s.handleOAuthProtectedResource)
	mux.HandleFunc("/.well-known/oauth-authorization-server", s.handleOAuthMetadata)
	mux.HandleFunc("/.well-known/openid-configuration", s.handleOAuthMetadata)
	mux.HandleFunc("/oauth/register", s.handleOAuthRegister)
	mux.HandleFunc("/oauth/authorize", s.handleOAuthAuthorize)
	mux.HandleFunc("/oauth/token", s.handleOAuthToken)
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
	if !authorizeRequestWithOAuth(r, s.secretKey, s.ensureOAuth()) {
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
	if !authorizeRequestWithOAuth(r, s.secretKey, s.ensureOAuth()) {
		w.Header().Set("WWW-Authenticate", fmt.Sprintf(`Bearer resource_metadata="%s/.well-known/oauth-protected-resource/mcp"`, publicOrigin(r)))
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
		resolved, err := resolvePhoneToolCall(callParams.Name, callParams.Arguments)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  toolErrorResult(err.Error()),
			})
			return
		}
		if s.permission == "readonly" && !isResolvedPhoneCallAllowedInReadonly(resolved) {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  toolErrorResult(fmt.Sprintf("Tool '%s' is blocked in readonly mode on this Android node.", resolved.CanonicalTool)),
			})
			return
		}
		caller := strings.TrimSpace(r.Header.Get("X-LocalMCP-Caller"))
		if caller == "" {
			caller = "mcp-peer"
		}
		res, err := s.rpc.call(r.Context(), resolved.RpcAction, resolved.Args, caller)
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

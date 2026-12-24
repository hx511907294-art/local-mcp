package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type rpcClient struct {
	baseURL    string
	bridgeTok  string
	httpClient *http.Client
}

func newRPCClient(baseURL, bridgeTok string) *rpcClient {
	return &rpcClient{
		baseURL:   strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		bridgeTok: strings.TrimSpace(bridgeTok),
		httpClient: &http.Client{
			Timeout:   130 * time.Second,
			Transport: &http.Transport{DisableKeepAlives: true},
		},
	}
}

func computeRPCTimeout(action string, params map[string]any) time.Duration {
	const (
		defaultTimeout = 30 * time.Second
		maxBatch       = 120 * time.Second
		maxSingle      = 60 * time.Second
	)
	if action == "batch" {
		count := 0
		if raw, ok := params["steps"].([]any); ok {
			count = len(raw)
		} else if raw, ok := params["actions"].([]any); ok {
			count = len(raw)
		}
		d := time.Duration(count)*8*time.Second + 10*time.Second
		if d < defaultTimeout {
			return defaultTimeout
		}
		if d > maxBatch {
			return maxBatch
		}
		return d
	}
	if params != nil {
		if raw, ok := params["timeout_ms"]; ok {
			var ms int64
			switch v := raw.(type) {
			case int:
				ms = int64(v)
			case int64:
				ms = v
			case float64:
				ms = int64(v)
			}
			if ms > 0 {
				d := time.Duration(ms)*time.Millisecond + 10*time.Second
				if d < defaultTimeout {
					return defaultTimeout
				}
				if d > maxSingle {
					return maxSingle
				}
				return d
			}
		}
	}
	return defaultTimeout
}

func (c *rpcClient) health(ctx context.Context) (map[string]any, error) {
	if c == nil || c.baseURL == "" {
		return nil, fmt.Errorf("bridge URL is not configured")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/health", nil)
	if err != nil {
		return nil, err
	}
	if c.bridgeTok != "" {
		req.Header.Set("X-Bridge-Token", c.bridgeTok)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("bridge health HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *rpcClient) call(ctx context.Context, action string, params map[string]any, caller string) (map[string]any, error) {
	if c == nil || c.baseURL == "" {
		return nil, fmt.Errorf("bridge URL is not configured")
	}
	if params == nil {
		params = map[string]any{}
	}
	timeout := computeRPCTimeout(action, params)
	payload := map[string]any{
		"action":     action,
		"params":     params,
		"caller":     caller,
		"timeoutMs":  timeout.Milliseconds(),
		"deadlineMs": time.Now().Add(timeout).UnixMilli(),
		"leaseTtlMs": 10000,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/rpc", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.bridgeTok != "" {
		req.Header.Set("X-Bridge-Token", c.bridgeTok)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 16*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("bridge rpc HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("invalid bridge rpc JSON: %w", err)
	}
	return out, nil
}

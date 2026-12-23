import { skipOrFailPlaywright } from "./helpers/playwright-gate.js";
import { REPO_ROOT, resolvePythonPlaywrightBin, runPythonAsync } from "./helpers/multidevice-ui-helpers.mjs";
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("Desktop 01 Connect & Peer Collaboration modal Playwright gate (zh/en/ja, zero height jump, AirDrop lease/stop)", async (t) => {
  const pyBin = resolvePythonPlaywrightBin();
  if (!pyBin) {
    skipOrFailPlaywright(t, "Python playwright package is unavailable in this environment");
    return;
  }

  const distDir = path.join(REPO_ROOT, "desktop", "renderer-dist");
  assert.equal(existsSync(path.join(distDir, "index.html")), true, "desktop/renderer-dist/index.html must exist");

  const mimeMap = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".woff2": "font/woff2",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".png": "image/png",
  };
  const srv = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (u.pathname === "/favicon.ico") {
        res.writeHead(204).end();
        return;
      }
      const rel = u.pathname === "/" ? "index.html" : u.pathname.replace(/^\/+/, "");
      const full = path.resolve(distDir, rel);
      if (!full.startsWith(distDir) || !existsSync(full)) {
        res.writeHead(404).end("Not Found");
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { "content-type": mimeMap[ext] || "application/octet-stream" });
      res.end(await readFile(full));
    } catch (err) {
      res.writeHead(500).end(String(err?.message || err));
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(async () => {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
  });
  const origin = `http://127.0.0.1:${srv.address().port}`;

  const pyScript = `
import json
import sys
from playwright.sync_api import sync_playwright

origin = sys.argv[1]

with sync_playwright() as p:
    browser = None
    for ch in ("msedge", "chrome", None):
        try:
            browser = p.chromium.launch(channel=ch, headless=True) if ch else p.chromium.launch(headless=True)
            break
        except Exception:
            continue
    if browser is None:
        print("NO_BROWSER")
        sys.exit(0)

    expected_titles = {
        "zh": ("+ 添加设备", "2 台设备在线", "设备协同管理"),
        "en": ("+ Add Device", "2 Online", "Device Collaboration"),
        "ja": ("+ デバイス追加", "2 台オンライン", "デバイス連携管理"),
    }

    for lang_code, sys_locale in (("zh", "zh-CN"), ("en", "en-US"), ("ja", "ja-JP")):
        ctx = browser.new_context(viewport={"width": 1060, "height": 740})
        init_js = f"""
        (() => {{
            const stateListeners = new Set();
            const toastListeners = new Set();
            const peerListeners = new Set();
            const calls = {{
                lease: 0,
                stop: 0,
                invite: 0,
                join: [],
                lanRequest: [],
                lanApprove: [],
                update: [],
                remove: [],
                ping: [],
                permissions: [],
                scans: [],
            }};
            let mockState = {{
                phase: "standby",
                appVersion: "0.2.10",
                systemLocale: "{sys_locale}",
                platform: "win32",
                arch: "x64",
                isPackaged: true,
                onboardingDismissed: true,
                tunnelConflict: null,
                permissions: {{
                    ALLOW_READ: true,
                    ALLOW_WRITES: false,
                    ALLOW_SHELL: false,
                    ALLOW_SCREENSHOT: false,
                    ALLOW_GUI: false,
                    ALLOW_APPLESCRIPT: false,
                    ALLOW_OPEN: true,
                    ALLOW_AGENTS: true,
                }},
                allowedRoots: ["C:/repo"],
                detectedDrives: ["C:/"],
                updateState: "idle",
                updateInfo: {{}},
                settings: {{
                    connectionMode: "tunnel",
                    tunnelProvider: "cloudflare_quick",
                    language: "{lang_code}",
                    theme: "dark",
                    deviceName: "Office-Win",
                    deviceId: "win_office",
                    onboardingDismissed: true,
                    allowReads: true,
                    allowWrites: false,
                    allowShell: false,
                    allowGui: false,
                    allowAgents: true,
                    autoScanDrives: false,
                    manualAllowedRoots: ["C:/repo"],
                    allowedRoots: ["C:/repo"],
                    skillsDirectories: [],
                    skillExposure: {{ enabled: true, mode: "all" }},
                }},
                tsFunnelStatus: {{ installed: true, ready: true, loggedIn: true }},
                tailscaleStatus: {{ installed: true, ready: true, loggedIn: true }},
            }};
            let mockPeersState = {{
                ok: true,
                self: {{
                    deviceId: "win_office",
                    displayName: "Office-Win",
                    platform: "win32",
                    isTemporaryTunnel: true,
                    tunnelKind: "temporary",
                }},
                isTemporaryTunnel: true,
                tunnelKind: "temporary",
                peers: [],
                discovery: {{
                    active: false,
                    nearby: [],
                    pendingRequests: [],
                }},
            }};
            window.__peerCalls = calls;
            window.__getMockState = () => JSON.parse(JSON.stringify(mockState));
            window.__setMockPeersState = (next) => {{
                mockPeersState = JSON.parse(JSON.stringify(next));
                for (const cb of peerListeners) cb({{ type: "peer_updated" }});
            }};
            window.__emitPeerEvent = (ev) => {{
                for (const cb of peerListeners) cb(ev);
            }};
            try {{
                Object.defineProperty(navigator, "clipboard", {{
                    value: {{ writeText: async () => undefined }},
                    configurable: true,
                }});
            }} catch {{}}
            window.mcpDesktop = {{
                platform: "win32",
                arch: "x64",
                invoke: async (action, payload = {{}}) => {{
                    if (action === "getState") return JSON.parse(JSON.stringify(mockState));
                    if (action === "getPeersState") return JSON.parse(JSON.stringify(mockPeersState));
                    if (action === "leasePeerDiscovery") {{
                        calls.lease += 1;
                        mockPeersState.discovery = {{
                            active: true,
                            nearby: [
                                {{ deviceId: "mac_lan_1", displayName: "Studio-Mac", hostname: "studio-mac", platform: "darwin", paired: false, directLan: true }},
                            ],
                            pendingRequests: mockPeersState.discovery.pendingRequests || [],
                        }};
                        return {{ ok: true, ...mockPeersState.discovery }};
                    }}
                    if (action === "stopPeerDiscovery") {{
                        calls.stop += 1;
                        mockPeersState.discovery = {{
                            active: false,
                            nearby: [],
                            pendingRequests: mockPeersState.discovery.pendingRequests || [],
                        }};
                        return {{ ok: true, active: false, nearby: [], pendingRequests: mockPeersState.discovery.pendingRequests }};
                    }}
                    if (action === "createPeerInvite") {{
                        calls.invite += 1;
                        return {{ ok: true, uri: "localmcp://join?origin=https%3A%2F%2Ftemp.trycloudflare.com&deviceId=win_office&token=inv_tok_1", isTemporaryTunnel: true }};
                    }}
                    if (action === "joinPeerUri") {{
                        calls.join.push(payload.uri || "");
                        const newPeer = {{
                            deviceId: "peer_joined_1",
                            alias: "Joined-Mac",
                            hostname: "joined-mac",
                            platform: "darwin",
                            permission: "full",
                            online: true,
                            status: "online",
                            transportMode: "relay",
                        }};
                        mockPeersState.peers = [...mockPeersState.peers, newPeer];
                        return {{ ok: true, peer: newPeer }};
                    }}
                    if (action === "requestLanPair") {{
                        calls.lanRequest.push(payload.deviceId);
                        return {{ ok: true, requestId: "lan_req_1", targetDeviceId: payload.deviceId, status: "pending" }};
                    }}
                    if (action === "approveLanPair") {{
                        calls.lanApprove.push(payload);
                        mockPeersState.discovery.pendingRequests = (mockPeersState.discovery.pendingRequests || []).filter(
                            (r) => r.requestId !== payload.requestId
                        );
                        if (payload.approve) {{
                            const added = {{
                                deviceId: "mac_incoming_1",
                                alias: "Home-Mac",
                                hostname: "home-mac",
                                platform: "darwin",
                                permission: "full",
                                online: true,
                                status: "online",
                                transportMode: "direct",
                                directLan: true,
                            }};
                            mockPeersState.peers = [...mockPeersState.peers, added];
                            return {{ ok: true, approved: true, peer: added }};
                        }}
                        return {{ ok: true, approved: false }};
                    }}
                    if (action === "updatePeer") {{
                        calls.update.push(payload);
                        mockPeersState.peers = mockPeersState.peers.map((p) =>
                            p.deviceId === payload.deviceId ? {{ ...p, ...payload }} : p
                        );
                        return {{ ok: true, peer: mockPeersState.peers.find((p) => p.deviceId === payload.deviceId) }};
                    }}
                    if (action === "removePeer") {{
                        calls.remove.push(payload.deviceId);
                        mockPeersState.peers = mockPeersState.peers.filter((p) => p.deviceId !== payload.deviceId);
                        return {{ ok: true, deleted: true, deviceId: payload.deviceId }};
                    }}
                    if (action === "pingPeer") {{
                        calls.ping.push(payload.deviceId);
                        mockPeersState.peers = mockPeersState.peers.map((p) =>
                            p.deviceId === payload.deviceId ? {{ ...p, rttMs: 7, packetLossPct: 0 }} : p
                        );
                        return {{ ok: true, connected: true, rttMs: 7, peer: mockPeersState.peers.find((p) => p.deviceId === payload.deviceId) }};
                    }}
                    if (action === "updateSetting" || action === "updateDesktopSettings") {{
                        mockState.settings = {{ ...mockState.settings, ...payload }};
                        for (const cb of stateListeners) cb(JSON.parse(JSON.stringify(mockState)));
                        return JSON.parse(JSON.stringify(mockState));
                    }}
                    if (action === "updatePermissionsBatch") {{
                        calls.permissions.push(payload.permissions || {{}});
                        mockState.permissions = {{ ...mockState.permissions, ...(payload.permissions || {{}}) }};
                        return JSON.parse(JSON.stringify(mockState));
                    }}
                    if (action === "setAutoScanDrives") {{
                        calls.scans.push(payload);
                        mockState.settings.autoScanDrives = Boolean(payload.enabled);
                        return JSON.parse(JSON.stringify(mockState));
                    }}
                    if (action === "getLogs") return {{ records: [], totalCount: 0, truncated: false, omittedCount: 0 }};
                    if (action === "getAgents" || action === "refreshAgentDiscovery") return {{ agents: [], updatedAt: Date.now() }};
                    if (action === "getSkills" || action === "getPinnedSkills") return {{ skills: [], roots: [], dirs: [] }};
                    return {{ ok: true }};
                }},
                onState: (cb) => {{ stateListeners.add(cb); return () => stateListeners.delete(cb); }},
                onAuditEvent: () => () => {{}},
                onLogLine: () => () => {{}},
                onUsage: () => () => {{}},
                onWindowActivity: () => () => {{}},
                onToast: (cb) => {{ toastListeners.add(cb); return () => toastListeners.delete(cb); }},
                onPeerEvent: (cb) => {{ peerListeners.add(cb); return () => peerListeners.delete(cb); }},
            }};
        }})()
        """
        ctx.add_init_script(init_js)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda exc: errors.append(f"pageerror: {exc}"))
        page.on("console", lambda msg: errors.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)

        page.goto(origin, wait_until="domcontentloaded")
        page.wait_for_selector("[data-desktop-devices-panel='true']", timeout=10000)
        assert page.locator("[data-peer-manager-trigger='true']").count() == 0, f"[{lang_code}] redundant 01 Connect peer trigger must be removed"

        exp_add, exp_online, exp_modal_title = expected_titles[lang_code]
        trig_text = page.locator("[data-devices-panel-add='true']").inner_text().strip()
        assert exp_add.replace("+ ", "").strip() in trig_text, f"[{lang_code}] expected add button '{exp_add}', got '{trig_text}'"

        base_metrics = page.evaluate("""
        () => {
            const panel = document.querySelector('.hg-connect-panel');
            const devPanel = document.querySelector('.hg-devices-panel');
            const hatch = panel.querySelector('.hg-hatch');
            const devHatch = devPanel.querySelector('.hg-hatch');
            const trig = document.querySelector('[data-devices-panel-add="true"]');
            const groupTrig = document.querySelector('[data-group-mesh-trigger="true"]');
            const bar = document.querySelector('.win-dragbar');
            const pb = panel.getBoundingClientRect();
            const dpb = devPanel.getBoundingClientRect();
            const hb = hatch.getBoundingClientRect();
            const dhb = devHatch.getBoundingClientRect();
            const tb = trig.getBoundingClientRect();
            const gb = groupTrig ? groupTrig.getBoundingClientRect() : null;
            const bb = bar ? bar.getBoundingClientRect() : null;
            const trigSpan = trig.querySelector('span:last-child');
            return {
                panelH: pb.height,
                devPanelH: dpb.height,
                hatchH: hb.height,
                trigH: tb.height,
                trigRight: tb.right,
                trigTextClipped: Boolean(trigSpan && trigSpan.scrollWidth > trigSpan.clientWidth + 1),
                hatchRight: dhb.right,
                hatchOverflow: dhb.width > 0 ? devHatch.scrollWidth - devHatch.clientWidth : 0,
                hasGroupInBar: Boolean(gb && bb && gb.left >= bb.left && gb.right <= bb.right),
            };
        }
        """)
        assert abs(base_metrics["trigH"] - 32.0) <= 1.0, f"[{lang_code}] add button height expected ~32px, got {base_metrics}"
        assert abs(base_metrics["panelH"] - base_metrics["devPanelH"]) <= 1.0, f"[{lang_code}] connect & devices panels must share equal height: {base_metrics}"
        assert not base_metrics["trigTextClipped"], f"[{lang_code}] add button text clipped: {base_metrics}"
        assert base_metrics["trigRight"] <= base_metrics["hatchRight"] - 10.0, f"[{lang_code}] add button clipped at right edge: {base_metrics}"
        assert base_metrics["hatchOverflow"] <= 1.0, f"[{lang_code}] devices panel header overflowed horizontally: {base_metrics}"
        assert not base_metrics["hasGroupInBar"], f"[{lang_code}] duplicate group trigger must not clutter topbar: {base_metrics}"

        # Before opening modal, lease & stop must both be 0
        calls_before = page.evaluate("() => window.__peerCalls")
        assert calls_before["lease"] == 0 and calls_before["stop"] == 0, f"[{lang_code}] unexpected idle lease: {calls_before}"

        # Update to 2 online peers (with full live telemetry) -> assert ZERO panel & hatch height jump!
        page.evaluate("""
        () => window.__setMockPeersState({
            ok: true,
            self: { deviceId: "win_office", displayName: "Office-Win", platform: "win32", isTemporaryTunnel: true, tunnelKind: "temporary", endpoints: { lanAddresses: ["192.168.18.6:24892"] } },
            isTemporaryTunnel: true,
            tunnelKind: "temporary",
            peers: [
                { deviceId: "mac_1", alias: "Home-Mac", platform: "darwin", arch: "arm64", osLabel: "macOS (arm64)", version: "0.2.10", permission: "full", online: true, status: "online", transportMode: "direct", tier: "lan", directLan: true, rttMs: 11, remoteAddress: "192.168.18.3", localAddress: "192.168.18.6", connectedAt: Date.now() - 43000, packetLossPct: 0 },
                { deviceId: "lin_2", alias: "Lab-Linux", platform: "linux", arch: "x64", osLabel: "Linux (x64)", version: "0.2.10", permission: "readonly", online: true, status: "online", transportMode: "relay", tier: "relay", rttMs: 48, remoteAddress: "203.0.113.10", localAddress: "192.168.18.6", connectedAt: Date.now() - 120000, packetLossPct: 0.5 },
            ],
            discovery: { active: false, nearby: [], pendingRequests: [] },
        })
        """)
        page.wait_for_function("() => document.querySelector('[data-desktop-devices-panel]')?.innerText?.includes('3/3')", timeout=5000)
        os_groups = page.locator("[data-devices-panel-group]").evaluate_all("els => els.map(e => e.getAttribute('data-devices-panel-group'))")
        assert os_groups == ["windows", "macos", "linux"], f"[{lang_code}] expected OS groups windows/macos/linux, got {os_groups}"

        after_metrics = page.evaluate("""
        () => {
            const panel = document.querySelector('.hg-connect-panel');
            const devPanel = document.querySelector('.hg-devices-panel');
            const hatch = panel.querySelector('.hg-hatch');
            return { panelH: panel.getBoundingClientRect().height, devPanelH: devPanel.getBoundingClientRect().height, hatchH: hatch.getBoundingClientRect().height };
        }
        """)
        assert abs(after_metrics["panelH"] - base_metrics["panelH"]) <= 0.5, f"[{lang_code}] panel height jumped: {base_metrics} vs {after_metrics}"
        assert abs(after_metrics["devPanelH"] - base_metrics["devPanelH"]) <= 0.5, f"[{lang_code}] devices panel height jumped: {base_metrics} vs {after_metrics}"
        assert abs(after_metrics["hatchH"] - base_metrics["hatchH"]) <= 0.5, f"[{lang_code}] hatch height jumped: {base_metrics} vs {after_metrics}"

        # Hover remote device row inside 02 // Devices panel -> UU-Remote-style live telemetry popover appears cleanly inside viewport
        page.hover("[data-devices-panel-row='mac_1']")
        page.wait_for_selector("[data-peer-telemetry-popover='true']", timeout=5000)
        pop_gate = page.evaluate("""
        () => {
            const pop = document.querySelector('[data-peer-telemetry-popover="true"]');
            const rect = pop.getBoundingClientRect();
            const txt = pop.innerText || "";
            const badWords = ["STUN", "hole", "UDP", "打洞", "NAT"];
            const jargon = badWords.filter((w) => txt.toLowerCase().includes(w.toLowerCase()));
            const smallFonts = [];
            const bigRadii = [];
            for (const el of pop.querySelectorAll("*")) {
                const st = getComputedStyle(el);
                if (st.display === "none" || st.visibility === "hidden") continue;
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
                if (hasText && parseFloat(st.fontSize) < 12.9) {
                    smallFonts.push({ text: el.textContent.trim().slice(0, 30), fontSize: st.fontSize });
                }
                if (r.width > 12 && r.height > 12) {
                    for (const k of ["borderTopLeftRadius", "borderTopRightRadius"]) {
                        if (parseFloat(st[k]) > 3.2) bigRadii.push({ cls: String(el.className), radius: st[k] });
                    }
                }
            }
            return {
                inViewport: rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight,
                overflowX: pop.scrollWidth - pop.clientWidth,
                rtt: document.querySelector('[data-peer-telemetry-rtt="true"]')?.innerText?.trim() || "",
                uptime: document.querySelector('[data-peer-telemetry-uptime="true"]')?.innerText?.trim() || "",
                hasIps: txt.includes("192.168.18.3") && txt.includes("192.168.18.6"),
                hasVersion: txt.includes("v0.2.10"),
                hasOs: txt.includes("macOS (arm64)"),
                jargon,
                smallFonts,
                bigRadii,
            };
        }
        """)
        assert pop_gate["inViewport"], f"[{lang_code}] telemetry popover out of viewport: {pop_gate}"
        assert pop_gate["overflowX"] <= 1, f"[{lang_code}] telemetry popover overflowed: {pop_gate}"
        assert pop_gate["rtt"] == "11 ms", f"[{lang_code}] unexpected initial RTT: {pop_gate}"
        assert ":" in pop_gate["uptime"], f"[{lang_code}] missing uptime clock: {pop_gate}"
        assert pop_gate["hasIps"] and pop_gate["hasVersion"] and pop_gate["hasOs"], f"[{lang_code}] missing telemetry fields: {pop_gate}"
        assert pop_gate["jargon"] == [], f"[{lang_code}] telemetry jargon leaked: {pop_gate}"
        assert pop_gate["smallFonts"] == [], f"[{lang_code}] telemetry fonts < 13px: {pop_gate}"
        assert pop_gate["bigRadii"] == [], f"[{lang_code}] telemetry radii > 3px: {pop_gate}"

        # Click active latency test button inside popover -> updates RTT to 7 ms
        page.click("[data-peer-telemetry-ping='mac_1']")
        page.wait_for_function("() => document.querySelector('[data-peer-telemetry-rtt]')?.innerText?.trim() === '7 ms'", timeout=5000)
        # Switch peer tab inside popover -> shows second peer telemetry
        page.click("[data-peer-telemetry-tab='lin_2']")
        page.wait_for_function("() => document.querySelector('[data-peer-telemetry-rtt]')?.innerText?.trim() === '48 ms'", timeout=5000)

        # Test top-center incoming confirmation bar when modal closed
        page.evaluate("""
        () => {
            window.__setMockPeersState({
                ok: true,
                self: { deviceId: "win_office", displayName: "Office-Win", platform: "win32", isTemporaryTunnel: true },
                isTemporaryTunnel: true,
                peers: [
                    { deviceId: "mac_1", alias: "Home-Mac", platform: "darwin", permission: "full", online: true, status: "online", transportMode: "direct", directLan: true },
                    { deviceId: "lin_2", alias: "Lab-Linux", platform: "linux", permission: "readonly", online: true, status: "online", transportMode: "relay" },
                ],
                discovery: {
                    active: true,
                    nearby: [],
                    pendingRequests: [{ requestId: "req_top_1", displayName: "Nearby-Mac", platform: "darwin" }],
                },
            });
        }
        """)
        page.wait_for_selector("[data-peer-lan-confirm-bar='true']", timeout=5000)
        page.click("[data-peer-lan-allow='req_top_1']")
        page.wait_for_function("() => !document.querySelector('[data-peer-lan-confirm-bar]')", timeout=5000)

        # Open Device Collaboration modal -> immediately leases discovery
        page.click("[data-devices-panel-add='true']")
        page.wait_for_selector("[data-peer-manager-dialog='true']", timeout=5000)
        modal_title = page.locator("[data-peer-manager-dialog='true']").inner_text()
        assert exp_modal_title in modal_title, f"[{lang_code}] missing modal title '{exp_modal_title}'"
        page.wait_for_function("() => window.__peerCalls.lease >= 1", timeout=5000)
        assert page.locator("[data-peer-temp-domain-hint='true']").count() == 1, f"[{lang_code}] expected gentle temp domain hint"

        # Verify zero technical jargon & typography/radius gate inside modal
        modal_gate = page.evaluate("""
        () => {
            const dlg = document.querySelector('[data-peer-manager-dialog="true"]');
            const txt = dlg.innerText || "";
            const badWords = ["STUN", "hole", "UDP", "打洞", "NAT"];
            const jargon = badWords.filter((w) => txt.toLowerCase().includes(w.toLowerCase()));
            const smallFonts = [];
            const bigRadii = [];
            for (const el of dlg.querySelectorAll("*")) {
                const st = getComputedStyle(el);
                if (st.display === "none" || st.visibility === "hidden") continue;
                const rect = el.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) continue;
                const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
                if (hasText && parseFloat(st.fontSize) < 12.9) {
                    smallFonts.push({ text: el.textContent.trim().slice(0, 30), fontSize: st.fontSize });
                }
                if (rect.width > 12 && rect.height > 12) {
                    for (const k of ["borderTopLeftRadius", "borderTopRightRadius"]) {
                        if (parseFloat(st[k]) > 3.2) {
                            bigRadii.push({ cls: String(el.className), radius: st[k] });
                        }
                    }
                }
            }
            const hintStyle = getComputedStyle(dlg.querySelector('[data-peer-temp-domain-hint="true"]'));
            return {
                jargon,
                smallFonts,
                bigRadii,
                overflowX: dlg.scrollWidth - dlg.clientWidth,
                hintColor: hintStyle.color,
            };
        }
        """)
        assert modal_gate["jargon"] == [], f"[{lang_code}] jargon leaked: {modal_gate['jargon']}"
        assert modal_gate["smallFonts"] == [], f"[{lang_code}] fonts < 13px: {modal_gate['smallFonts']}"
        assert modal_gate["bigRadii"] == [], f"[{lang_code}] radii > 3px: {modal_gate['bigRadii']}"
        assert modal_gate["overflowX"] <= 1, f"[{lang_code}] modal horizontal overflow: {modal_gate['overflowX']}"

        # Copy invite, paste join URI, LAN pair, rename, permission toggle, remove, then close & verify stop
        page.click("[data-peer-copy-invite='true']")
        page.fill("[data-peer-join-input='true']", "localmcp://join?origin=https%3A%2F%2Fpeer.example&deviceId=peer_joined_1&token=abc")
        page.click("[data-peer-join-submit='true']")
        page.wait_for_selector("[data-peer-row='peer_joined_1']", timeout=5000)

        page.click("[data-peer-lan-pair='mac_lan_1']")
        page.click("[data-peer-rename='peer_joined_1']")
        page.fill("[data-peer-alias-input='peer_joined_1']", "Studio-Mac-Edited")
        page.click("[data-peer-alias-save='peer_joined_1']")
        page.wait_for_function("() => document.querySelector('[data-peer-row=peer_joined_1]')?.innerText?.includes('Studio-Mac-Edited')", timeout=5000)

        page.click("[data-peer-perm='peer_joined_1:readonly']")
        page.click("[data-peer-remove='peer_joined_1']")
        page.wait_for_function("() => !document.querySelector('[data-peer-row=peer_joined_1]')", timeout=5000)

        # Close modal -> stopPeerDiscovery must fire immediately
        page.click("[data-peer-modal-close='true']")
        page.wait_for_function("() => !document.querySelector('[data-peer-manager-dialog]') && window.__peerCalls.stop >= 1", timeout=5000)

        final_calls = page.evaluate("() => window.__peerCalls")
        assert final_calls["invite"] >= 1
        assert len(final_calls["join"]) == 1
        assert final_calls["lanRequest"] == ["mac_lan_1"]
        assert any(u.get("permission") == "readonly" for u in final_calls["update"])
        assert final_calls["remove"] == ["peer_joined_1"]
        assert "mac_1" in final_calls["ping"]
        page.click('[data-open-access-config="true"]')
        page.click('[data-settings-tab="perms"]')
        page.wait_for_selector('[data-perm-tier="readonly"]')
        custom_labels = {"zh": "自定义", "en": "Custom", "ja": "カスタム"}
        assert custom_labels[lang_code] in page.locator('[data-perm-tier="readonly"]').locator('xpath=ancestor::section[1]').inner_text(), f"[{lang_code}] custom permissions mislabeled"
        page.click('[data-perm-tier="readonly"]')
        page.wait_for_function("() => window.__peerCalls.permissions.length === 1")
        first = page.evaluate("window.__peerCalls.permissions[0]")
        assert first['ALLOW_AGENTS'] is False and first['ALLOW_WRITES'] is False and first['ALLOW_SHELL'] is False
        page.click('[data-perm-tier="full"]')
        page.wait_for_function("() => window.__peerCalls.permissions.length === 2")
        second = page.evaluate("window.__peerCalls.permissions[1]")
        assert second['ALLOW_AGENTS'] is True and second['ALLOW_WRITES'] is True and second['ALLOW_SHELL'] is True
        assert page.evaluate("window.__peerCalls.scans.length") == 0, 'permission toggle must not change auto scan'
        snap = page.evaluate("window.__getMockState()")
        assert snap['settings']['autoScanDrives'] is False and snap['settings']['manualAllowedRoots'] == ['C:/repo'] and snap['allowedRoots'] == ['C:/repo']
        assert errors == [], f"[{lang_code}] desktop runtime errors: {errors}"
        ctx.close()

    browser.close()
print("DESKTOP_OK")
`;

  const pyFile = path.join(os.tmpdir(), `lmcp-p5-desktop-${Date.now()}.py`);
  writeFileSync(pyFile, pyScript, "utf8");
  t.after(() => rmSync(pyFile, { force: true }));
  const res = await runPythonAsync(pyBin, [pyFile, origin]);
  assert.equal(res.status, 0, `Desktop Playwright failed: ${res.stderr}\n${res.stdout}`);
  if (String(res.stdout).includes("NO_BROWSER")) {
    skipOrFailPlaywright(t, "No Chromium/Edge/Chrome browser available for Playwright");
    return;
  }
  assert.match(res.stdout, /DESKTOP_OK/);
});

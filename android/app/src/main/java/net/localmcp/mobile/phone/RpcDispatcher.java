// Ported from HyunSeob/droidpod@d96b593 (MIT License, Copyright (c) 2026 HyunSeob)
package net.localmcp.mobile.phone;

import android.Manifest;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;
import org.json.JSONArray;
import org.json.JSONObject;

/** Runs the actions tsfunnel asks for over the local RPC link, one input at a time. */
final class RpcDispatcher {
    private static final String TAG = "LocalMCPPhone";
    private final Context ctx;

    RpcDispatcher(Context ctx) {
        this.ctx = ctx;
    }

    /** Where the RPC handler puts the calling client's id among an action's parameters. */
    static final String PARAM_CALLER_ID = "_caller_id";
    private static final Set<String> MUTATING = new HashSet<>(Arrays.asList(
            "click", "type", "clipboard", "files", "scroll", "drag", "pinch", "key", "global_action", "open_app",
            "open_url", "reply_notification", "read_list", "update", "batch"));
    private static final Set<String> OVERLAY_ACTIONS = new HashSet<>(Arrays.asList(
            "get_tree", "screenshot", "wait", "click", "type", "clipboard", "scroll", "drag", "pinch", "key", "global_action",
            "open_app", "open_url", "read_list", "update", "batch"));
    static final int BATCH_MAX_STEPS = 20;
    private static final Set<String> BATCH_KEYS = new HashSet<>(Arrays.asList(
            "steps", "actions", "return_tree", "return_screenshot", "settle"));
    private static final Set<String> BATCH_ALLOWED_STEP_ACTIONS = new HashSet<>(Arrays.asList(
            "status", "get_tree", "find", "screenshot", "list_apps", "get_notifications", "wait",
            "click", "type", "scroll", "drag", "pinch", "key", "global_action",
            "open_app", "open_url", "clipboard", "files", "reply_notification", "read_list"));
    private static final Set<String> BATCH_READONLY_STEP_ACTIONS = new HashSet<>(Arrays.asList(
            "status", "get_tree", "find", "screenshot", "list_apps", "get_notifications", "wait"));
    private static final Set<String> STEP_SUPPORTS_TREE_SETTLE = new HashSet<>(Arrays.asList(
            "click", "type", "scroll", "drag", "pinch", "key", "global_action",
            "open_app", "open_url", "read_list", "wait"));
    private static final Set<String> STEP_SUPPORTS_SCREENSHOT = new HashSet<>(Arrays.asList(
            "click", "drag", "pinch"));

    /** Actions that capture or touch whatever is on screen right now. */
    private static final Set<String> SCREEN_INPUTS = new HashSet<>(Arrays.asList(
            "screenshot", "click", "type", "clipboard", "scroll", "drag", "pinch", "key", "read_list"));
    // The condition can clear before the input returns; the original refusal still ends the hold.
    private static final Set<String> HOLD_CANCELLATIONS = new HashSet<>(Arrays.asList(
            "paused", "screen_off", "device_locked", "blocked_app", "protected_ui", "blocked_notification"));
    private static final Set<String> BLOCKED_SCHEMES = new HashSet<>(Arrays.asList(
            "intent", "android-app", "file", "content", "javascript", "data", "about", "blob"));
    private static final Set<String> CLIPBOARD_KEYS = new HashSet<>(Arrays.asList("action", "text"));
    private static final Set<String> NO_KEYS = java.util.Collections.emptySet();
    private static final Set<String> LIST_APPS_KEYS = new HashSet<>(Arrays.asList("query"));
    private static final Set<String> OPEN_APP_KEYS = new HashSet<>(Arrays.asList(
            "app", "timeout_ms", "return_tree", "settle"));
    private static final Set<String> OPEN_URL_KEYS = new HashSet<>(Arrays.asList(
            "url", "allow_deep_link", "wait_package", "timeout_ms", "return_tree", "settle"));
    private static final Set<String> RELEASE_KEYS = java.util.Collections.emptySet();
    /**
     * How long open_app and open_url wait for an app to come up. A cold start
     * or a link that passes through a browser takes more than 5 s on a slow
     * phone. The wait ends as soon as the app is there.
     */
    private static final long OPEN_WAIT_MS = 8000;
    private static final int OPEN_WAIT_MAX_MS = 10000;
    private static final Set<String> NOTIFICATIONS_KEYS = new HashSet<>(Arrays.asList(
            "package_filter", "limit", "only_replyable"));
    private static final int JOURNAL_SIZE = 5;

    /**
     * One input at a time. A second caller is turned away at once instead of
     * queueing, because two agents driving the same screen would each act on a
     * tree the other has already changed.
     */
    private static final ReentrantLock inputLock = new ReentrantLock();
    private static volatile String busyWith = "";
    /** The client whose call last used the screen; the display hold and the indicator are that one's. */
    private static volatile String screenCaller = "";

    private static final class JournalEntry {
        String tool;
        long ts;
        String outcome = "in_flight";
        String summary;
        String errorCode;
        long tookMs = -1;
    }

    /** The last few inputs, so a client that got "unknown" can see what really happened. */
    private static final ArrayDeque<JournalEntry> journal = new ArrayDeque<>();

    private static boolean isReadOnlyFilesCall(String action, JSONObject p) {
        if (!"files".equals(action) || p == null) return false;
        return FileRules.isReadOnlyOp(p.optString("action", ""));
    }

    /**
     * Runs one RPC and always answers with a result object: failures are
     * structured (outcome / error_code) rather than thrown, so the MCP client
     * can tell "nothing happened" from "something may have happened".
     */
    JSONObject dispatch(String action, JSONObject p, long deadline, String callerName, long leaseTtlMs) {
        if (InputPauseGuard.attached() || !MUTATING.contains(action)) {
            return dispatchOnce(action, p, deadline, callerName, leaseTtlMs);
        }
        InputPauseGuard.begin(ctx);
        try {
            return dispatchOnce(action, p, deadline, callerName, leaseTtlMs);
        } finally {
            InputPauseGuard.end();
        }
    }

    private JSONObject dispatchOnce(String action, JSONObject p, long deadline, String callerName, long leaseTtlMs) {
        boolean mutating = MUTATING.contains(action);
        // phone_files list/get stay behind phone:control (MUTATING contract), but read
        // files without touching the screen so they never block screen inputs or evict
        // the 5-entry input journal.
        boolean serializeInput = mutating && !isReadOnlyFilesCall(action, p);
        boolean showOverlay = OVERLAY_ACTIONS.contains(action);
        PhoneAccessibilityService ax = showOverlay ? PhoneAccessibilityService.instance : null;
        // A read can carry the previous control's full TTL. Never renew from the read path.
        ControlScreenHold hold = ax == null || !serializeInput || leaseTtlMs <= 0
                || ("global_action".equals(action) && "wake".equalsIgnoreCase(p.optString("action")))
                ? null : ax.screenHold;
        // Capture before checking pause so a quick pause/resume also invalidates this request.
        long ticket = hold == null ? 0 : hold.generation();
        // tsfunnel already refuses everything while paused; this holds even if
        // the two ever disagree. Only the consent page's code lookup passes,
        // and tsfunnel does not approve anything while paused either.
        if (InputPauseGuard.blocked(ctx) && !"pairing_code".equals(action) && !"status".equals(action)) {
            PhoneAccessibilityService.clearScreenshotsNow();
            FileTransferStore.shared().clear();
            return BridgeException.guarded("paused", "LocalMCP is paused on the phone.").toJson(true);
        }
        if (!serializeInput) {
            if (showOverlay) screenCaller = p.optString(PARAM_CALLER_ID, "");
            boolean overlayStarted = startOverlay(ax, callerName, action);
            JSONObject result;
            try {
                result = dispatchInner(action, p, deadline);
            } catch (BridgeException e) {
                result = failure(e, p, mutating);
            } catch (Throwable t) {
                Log.e(TAG, "RPC " + action + " failed", t);
                result = BridgeException.failed("internal_error", String.valueOf(t)).toJson(mutating);
            }
            if (overlayStarted) finishOverlay(ax, result, leaseTtlMs);
            return result;
        }

        if (!inputLock.tryLock()) {
            return BridgeException.notSent("busy",
                    "Another input (phone_" + busyWith + ") is still running on the phone.").toJson(true);
        }
        if (Updater.installing()) {
            inputLock.unlock();
            return BridgeException.notSent(UpdateRules.RUNNING,
                    "LocalMCP is installing an update and is about to restart.").toJson(true);
        }
        JournalEntry entry = journalBegin(action, p);
        JSONObject result = null;
        boolean overlayStarted = false;
        boolean provisional = false;
        try {
            busyWith = action;
            if (showOverlay) screenCaller = p.optString(PARAM_CALLER_ID, "");
            // Node ids from before this input are no longer added to by a find.
            PhoneAccessibilityService service = PhoneAccessibilityService.instance;
            if (service != null) service.noteInput();
            overlayStarted = startOverlay(ax, callerName, action);
            if (hold != null && overlayStarted) provisional = hold.begin(ticket, leaseTtlMs);
            try {
                result = dispatchInner(action, p, deadline);
            } catch (BridgeException e) {
                result = failure(e, p, true);
            } catch (Throwable t) {
                // An unexpected failure mid-action says nothing about delivery.
                Log.e(TAG, "RPC " + action + " failed", t);
                result = BridgeException.unknown("internal_error", String.valueOf(t)).toJson(true);
            }
        } finally {
            if (hold != null && overlayStarted) {
                if (result != null && BridgeException.SENT.equals(result.optString("outcome"))) {
                    hold.sent(ticket, leaseTtlMs);
                } else if (provisional || result == null || HOLD_CANCELLATIONS.contains(result.optString("error_code"))) {
                    hold.cancel();
                } else {
                    // Keep only the previous timeout, and only while the display is still eligible.
                    hold.checkWindow(null);
                }
            }
            busyWith = "";
            inputLock.unlock();
        }
        if (overlayStarted) finishOverlay(ax, result, leaseTtlMs);
        journalEnd(entry, result);
        return result;
    }

    /**
     * Shows the control indicator for an action, unless a protected app is on
     * screen. In that case an indicator still up from an earlier action comes
     * down at once rather than lingering over the protected app until its
     * lease runs out.
     */
    private static boolean startOverlay(PhoneAccessibilityService ax, String callerName, String action) {
        if (ax == null) return false;
        if (LegacyScreenCapture.consentPending() || ax.sensitiveOnScreen() != null) {
            ax.screenHold.cancel();
            ax.hideOverlay();
            return false;
        }
        ax.overlayActionStart(callerName, action);
        return true;
    }

    private void finishOverlay(PhoneAccessibilityService ax, JSONObject result, long leaseTtlMs) {
        String code = result != null ? result.optString("error_code", "") : "";
        if ("paused".equals(code) || LegacyScreenCapture.consentPending() || ax.sensitiveOnScreen() != null) {
            ax.screenHold.cancel();
            ax.hideOverlay();
            return;
        }
        // A refused target (e.g. open_app) may never have appeared on screen.
        // Cancelling its indicator must not uncover the owner's current app.
        if ("blocked_app".equals(code) || "protected_ui".equals(code)) {
            ax.screenHold.cancel();
            ax.hideIndicator();
            return;
        }
        ax.overlayActionEnd(leaseTtlMs);
    }

    private JSONObject failure(BridgeException e, JSONObject p, boolean mutating) {
        JSONObject out = e.toJson(mutating);
        PhoneAccessibilityService ax = PhoneAccessibilityService.instance;
        if (!p.optBoolean("return_tree", true)) {
            out.remove("screen");
        } else if (e.attachScreen && ax != null && !out.has("screen")) {
            try {
                out.put("screen", ax.captureAfterFailure(p));
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    /**
     * Runs r while no input does. The updater marks the start of an install
     * this way: the input before it can finish and report what it did, and
     * the ones after it are turned away.
     */
    static void betweenInputs(Runnable r) {
        inputLock.lock();
        try {
            r.run();
        } finally {
            inputLock.unlock();
        }
    }

    private static JournalEntry journalBegin(String action, JSONObject p) {
        JournalEntry e = new JournalEntry();
        e.tool = "phone_" + action;
        e.ts = System.currentTimeMillis();
        e.summary = summarize(action, p);
        synchronized (journal) {
            journal.addLast(e);
            while (journal.size() > JOURNAL_SIZE) journal.removeFirst();
        }
        return e;
    }

    private static void journalEnd(JournalEntry e, JSONObject result) {
        synchronized (journal) {
            e.outcome = result.optString("outcome", BridgeException.UNKNOWN);
            e.errorCode = result.has("error_code") ? result.optString("error_code") : null;
            e.tookMs = System.currentTimeMillis() - e.ts;
            String pkg = result.optString("package", "");
            if (!pkg.isEmpty() && !e.summary.contains(pkg)) e.summary += " -> " + pkg;
        }
    }

    private static JSONArray journalJson() throws Exception {
        JSONArray arr = new JSONArray();
        synchronized (journal) {
            for (JournalEntry e : journal) {
                JSONObject o = new JSONObject();
                o.put("tool", e.tool);
                o.put("ts", e.ts);
                o.put("outcome", e.outcome);
                o.put("summary", e.summary);
                if (e.errorCode != null) o.put("error_code", e.errorCode);
                if (e.tookMs >= 0) o.put("took_ms", e.tookMs);
                arr.put(o);
            }
        }
        return arr;
    }

    private static String shorten(String s) {
        return s.length() > 40 ? s.substring(0, 40) + "…" : s;
    }

    /** What the input was, without its payload: typed text and reply bodies stay out of the journal. */
    private static String summarize(String action, JSONObject p) {
        switch (action) {
            case "clipboard":
                if ("read".equals(p.opt("action"))) return "clipboard read";
                if ("write".equals(p.opt("action"))) return "clipboard write";
                return "clipboard";
            case "files": {
                // file_id, filename and payload stay out of the journal.
                String op = FileRules.normalizeOp(p.optString("action", ""));
                String loc = shorten(p.optString("location", FileRules.LOC_INBOX));
                if ("write".equals(op)) return "write " + loc;
                if ("mkdir".equals(op)) return "mkdir " + loc;
                if ("delete".equals(op)) return "delete " + loc;
                if ("list".equals(op)) return "list " + loc;
                if ("stat".equals(op)) return "stat " + loc;
                if ("read".equals(op) || "get".equals(op)) return op + " " + loc;
                return "copy -> " + shorten(p.optString("destination", ""));
            }
            case "click": {
                String how;
                if (p.has("node_id")) {
                    how = "node_id=" + p.optInt("node_id");
                } else if (p.has("x") || p.has("y")) {
                    how = "(" + p.optInt("x") + "," + p.optInt("y") + ")"
                            + ("screenshot".equals(p.optString("coord_space")) ? " screenshot px" : " screen px");
                } else {
                    JSONObject sp = p;
                    Object t = p.opt("target");
                    if (t instanceof JSONObject) {
                        sp = (JSONObject) t;
                        how = "";
                    } else if (t instanceof String) {
                        how = "text=\"" + shorten((String) t) + "\"";
                        sp = null;
                    } else {
                        how = "";
                    }
                    if (sp != null) {
                        if (sp.has("text")) how = "text=\"" + shorten(sp.optString("text")) + "\"";
                        else if (sp.has("res_id")) how = "res_id=" + sp.optString("res_id");
                        else if (sp.has("desc")) how = "desc=\"" + shorten(sp.optString("desc")) + "\"";
                        else if (sp.has("hint")) how = "hint=\"" + shorten(sp.optString("hint")) + "\"";
                        else if (sp.has("text_regex")) how = "text_regex";
                        else if (sp.has("class")) how = "class=" + shorten(sp.optString("class"));
                        else if (sp.has("editable")) how = "editable=" + sp.optBoolean("editable");
                        else if (sp.has("clickable")) how = "clickable=" + sp.optBoolean("clickable");
                        else if (p.has("target")) how = "target";
                        else how = "(" + p.optInt("x") + "," + p.optInt("y") + ")"
                                + ("screenshot".equals(p.optString("coord_space")) ? " screenshot px" : " screen px");
                        if (sp.has("text") && sp.has("res_id")) how += " res_id=" + sp.optString("res_id");
                        if (sp.has("within")) how += " within";
                        if (sp.has("index")) how += " index=" + sp.optInt("index");
                    }
                }
                return (p.optBoolean("double_click") ? "double-click "
                        : p.optBoolean("long_click") ? "long-click " : "click ") + how;
            }
            case "drag": {
                String from = p.has("from_node_id") ? "node_id=" + p.optInt("from_node_id")
                        : p.has("from") ? "from"
                        : "(" + p.optInt("x1") + "," + p.optInt("y1") + ")";
                String to = p.has("to_node_id") ? "node_id=" + p.optInt("to_node_id")
                        : p.has("to") ? "to"
                        : "(" + p.optInt("x2") + "," + p.optInt("y2") + ")";
                return "drag " + from + "->" + to
                        + ("screenshot".equals(p.optString("coord_space")) ? " screenshot px" : "");
            }
            case "pinch": {
                double sc = p.optDouble("scale", Double.NaN);
                String s = Double.isNaN(sc) ? "pinch" : "pinch scale=" + sc;
                if (p.has("node_id")) s += " node_id=" + p.optInt("node_id");
                else if (p.has("center_x")) s += " (" + p.optInt("center_x") + "," + p.optInt("center_y") + ")";
                return s;
            }
            case "key": {
                int rep = p.optInt("repeat", 1);
                return "key " + p.optString("key") + (rep > 1 ? " x" + rep : "");
            }
            case "type": {
                String s = p.has("text") && !p.isNull("text")
                        ? (p.optBoolean("append") ? "append " : "set ") + p.optString("text").length() + " chars"
                        : "no text";
                if (p.has("node_id")) s += " node_id=" + p.optInt("node_id");
                else if (p.has("target")) s += " target";
                if (p.optBoolean("submit")) s += " +submit";
                return s;
            }
            case "scroll":
                if (p.has("x1")) {
                    return "swipe (" + p.optInt("x1") + "," + p.optInt("y1") + ")->("
                            + p.optInt("x2") + "," + p.optInt("y2") + ")"
                            + ("screenshot".equals(p.optString("coord_space")) ? " screenshot px" : " screen px");
                }
                return p.optString("direction", "down")
                        + (p.has("until_text") ? " until \"" + shorten(p.optString("until_text")) + "\"" : "");
            case "read_list":
                return p.optString("direction", "down")
                        + " max_scrolls=" + p.optInt("max_scrolls", 10)
                        + (p.has("item_res_id") ? " item_res_id=" + shorten(p.optString("item_res_id")) : "");
            case "global_action":
                return p.optString("action");
            case "open_app":
                return p.optString("app");
            case "open_url": {
                Uri u = Uri.parse(p.optString("url"));
                return String.valueOf(u.getScheme()) + "://" + (u.getHost() == null ? "" : u.getHost());
            }
            case "reply_notification":
                return p.optString("message").length() + " chars"
                        + (p.has("operation_id") ? " op=" + shorten(p.optString("operation_id")) : "");
            case "batch": {
                JSONArray steps = p.optJSONArray("steps");
                if (steps == null) steps = p.optJSONArray("actions");
                return "batch x" + (steps == null ? 0 : steps.length());
            }
            default:
                return action;
        }
    }

    static boolean isAllowedBatchStepAction(String stepAction) {
        return stepAction != null && BATCH_ALLOWED_STEP_ACTIONS.contains(stepAction);
    }

    static JSONObject prepareBatchStepParams(
            String stepAction,
            JSONObject rawStep,
            boolean isLast,
            boolean parentReturnTree,
            boolean parentReturnScreenshot,
            String parentSettle,
            String callerId) throws Exception {
        if (rawStep.has("steps") || rawStep.has("actions")) {
            throw BridgeException.notSent("invalid_args", "Nested steps or actions are not allowed inside batch.");
        }
        JSONObject out = new JSONObject();
        java.util.Iterator<String> keys = rawStep.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            if ("action".equals(k)) {
                continue;
            }
            out.put(k, rawStep.get(k));
        }
        if ("clipboard".equals(stepAction) && rawStep.has("clipboard_action")) {
            out.put("action", rawStep.get("clipboard_action"));
            out.remove("clipboard_action");
        } else if ("global_action".equals(stepAction) && rawStep.has("global_action")) {
            out.put("action", rawStep.get("global_action"));
            out.remove("global_action");
        } else if ("files".equals(stepAction) && rawStep.has("file_action")) {
            out.put("action", rawStep.get("file_action"));
            out.remove("file_action");
        }
        if (callerId != null && !callerId.isEmpty()) {
            out.put(PARAM_CALLER_ID, callerId);
        }
        if (STEP_SUPPORTS_TREE_SETTLE.contains(stepAction)) {
            if (!isLast) {
                if (!out.has("return_tree")) out.put("return_tree", false);
                if (!out.has("settle")) out.put("settle", "fast");
            } else {
                if (!out.has("return_tree")) out.put("return_tree", parentReturnTree);
                if (!out.has("settle") && parentSettle != null && !parentSettle.isEmpty()) {
                    out.put("settle", parentSettle);
                }
            }
        }
        if (STEP_SUPPORTS_SCREENSHOT.contains(stepAction)) {
            if (!isLast) {
                if (!out.has("return_screenshot")) out.put("return_screenshot", false);
            } else if (!out.has("return_screenshot") && parentReturnScreenshot) {
                out.put("return_screenshot", true);
            }
        }
        return out;
    }

    static String aggregateBatchFailureOutcome(int executedBeforeFailure, String stepOutcome) {
        String normalized = (stepOutcome == null || stepOutcome.isEmpty()) ? BridgeException.UNKNOWN : stepOutcome;
        if (executedBeforeFailure <= 0) {
            return normalized;
        }
        if (BridgeException.UNKNOWN.equals(normalized)) {
            return BridgeException.UNKNOWN;
        }
        return BridgeException.SENT;
    }

    private JSONObject dispatchInner(String action, JSONObject p, long deadline) throws Exception {
        // Only tsfunnel's consent handler asks for this; it is not an MCP tool.
        if ("pairing_code".equals(action)) {
            return new JSONObject().put("code", Prefs.getPairingCode(ctx));
        }

        PhoneAccessibilityService ax = PhoneAccessibilityService.instance;

        if ("status".equals(action)) {
            PhoneAccessibilityService.validateOptions(p, NO_KEYS, false, "phone_status", null);
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            BridgeService.refreshPowerAndDataState(ctx);
            boolean accessibilityEnabled = ax != null;
            Boolean accessibilityConfigured = accessibilityEnabled ? Boolean.TRUE : AccessibilityMonitor.configured(ctx);
            boolean notifListenerEnabled = NotificationBridgeService.instance != null;
            boolean notifListenerGranted = NotificationBridgeService.isGranted(ctx);
            boolean batteryOptIgnored = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
            boolean postNotifsGranted = postNotificationsGranted();

            BridgeState st = BridgeState.get();
            JSONObject out = new JSONObject();
            out.put("standalone_on_phone", true);
            out.put("paused", Prefs.isPaused(ctx));
            out.put("funnel_ready", st.funnelReady);
            out.put("tailscale_online", st.tsOnline);
            out.put("tailscale_key_expired", st.tsKeyExpired);
            if (st.tsKeyExpiryAt > 0L) out.put("tailscale_key_expiry_at", st.tsKeyExpiryAt);
            if (st.tsKeyExpiringSoon) out.put("tailscale_key_expiring_soon", true);
            out.put("network_mode", Prefs.networkMode(ctx));
            out.put("mcp_url", st.mcpUrl);
            out.put("accessibility_enabled", accessibilityEnabled);
            if (!accessibilityEnabled && accessibilityConfigured != null) {
                out.put("accessibility_configured", accessibilityConfigured);
            }
            out.put("notification_listener_enabled", notifListenerEnabled);
            // Only in the granted-but-not-connected state, so the normal
            // response is unchanged; enabled keeps meaning "tools work".
            if (notifListenerGranted && !notifListenerEnabled) {
                out.put("notification_listener_granted", true);
            }
            out.put("battery_optimization_ignored", batteryOptIgnored);
            out.put("power_save_mode", st.powerSaveMode);
            out.put("background_data_restricted", st.backgroundDataRestricted);
            out.put("post_notifications_granted", postNotifsGranted);
            out.put("screen_on", pm != null && pm.isInteractive());
            LockScreen.describe(ctx, out);
            if (ax != null) {
                ax.fillStatus(out);
            } else {
                out.put("foreground_package", PhoneAccessibilityService.lastPackage);
            }
            boolean guard = Prefs.sensitiveGuardEnabled(ctx);
            out.put("sensitive_guard", guard);
            // Says only that a protected app is up, never what it shows.
            out.put("sensitive_app_active", ax != null
                    ? ax.sensitiveOnScreen() != null
                    : guard && Prefs.sensitiveApps(ctx).covers(PhoneAccessibilityService.lastPackage));
            if (inputLock.isLocked()) out.put("busy_with", "phone_" + busyWith);

            JSONArray issues = collectStatusIssues(accessibilityEnabled, accessibilityConfigured,
                    notifListenerEnabled,
                    notifListenerGranted, batteryOptIgnored, postNotifsGranted);
            if (issues.length() > 0) out.put("issues", issues);

            out.put("update", Updater.statusJson(ctx));
            out.put("last_actions", journalJson());
            out.put("model", Build.MODEL);
            out.put("android", Build.VERSION.RELEASE);
            out.put("sdk", Build.VERSION.SDK_INT);
            if (LegacyScreenCapture.isLegacy()) {
                out.put("screenshot_consent", LegacyScreenCapture.ready() ? "granted" : "not_granted");
            }
            return out;
        }

        // While the legacy consent dialog is up, the screen is LocalMCP's own
        // permission flow: nothing remote may read or drive it, including
        // open_app/open_url which would dismiss or cover the dialog.
        if (LegacyScreenCapture.consentPending()
                && !"status".equals(action) && !"pairing_code".equals(action)) {
            throw BridgeException.guarded("protected_ui",
                    "LocalMCP is asking for screenshot permission on the phone.");
        }

        // Android 10 and older has no accessibility screenshot; the
        // MediaProjection fallback lives in its own method so the modern
        // path stays untouched. Same guards as the screenshot case below.
        if ("screenshot".equals(action) && LegacyScreenCapture.isLegacy()) {
            if (ax == null) {
                throw AccessibilityMonitor.disconnected(ctx);
            }
            ax.guardScreen(true);
            ax.guardPixels();
            return ax.takeLegacyScreenshotBase64(p);
        }

        if ("list_apps".equals(action)) {
            PhoneAccessibilityService.validateOptions(p, LIST_APPS_KEYS, false, "phone_list_apps", null);
            return listApps(p.optString("query", ""));
        }

        if ("open_app".equals(action)) {
            PhoneAccessibilityService.validateOptions(p, OPEN_APP_KEYS, true, "phone_open_app", null);
            return openApp(p, deadline);
        }

        if ("open_url".equals(action)) {
            PhoneAccessibilityService.validateOptions(p, OPEN_URL_KEYS, true, "phone_open_url", null);
            return openUrl(p, deadline);
        }

        if ("release".equals(action)) {
            // The client gave the screen up (phone_release); tsfunnel holds the lease itself.
            PhoneAccessibilityService.validateOptions(p, RELEASE_KEYS, false, "phone_release", null);
            // An input goes on when the client that sent it hangs up, and the
            // screen is not free before it has ended.
            if (!inputLock.tryLock()) {
                throw BridgeException.failed("busy",
                        "An input (phone_" + busyWith + ") is still running on the phone.");
            }
            try {
                // This can arrive late, when another client is using the screen already.
                if (ax != null && screenCaller.equals(p.optString(PARAM_CALLER_ID, ""))) ax.endControl();
            } finally {
                inputLock.unlock();
            }
            return new JSONObject().put("released", true);
        }

        if ("update".equals(action)) {
            PhoneAccessibilityService.validateOptions(p, NO_KEYS, true, "phone_update", null);
            // Leaves a second to answer in after a check that took all it could.
            return Updater.fromAgent(ctx, p.optString(PARAM_CALLER_ID, ""),
                    Math.max(1000L, deadline - SystemClock.uptimeMillis() - 1000L));
        }

        if ("get_notifications".equals(action) || "reply_notification".equals(action)) {
            boolean reply = "reply_notification".equals(action);
            NotificationBridgeService ns = NotificationBridgeService.instance;
            if (ns == null) {
                if (NotificationBridgeService.isGranted(ctx)) {
                    String msg = "Notification access is granted for LocalMCP, but Android has not "
                            + "connected the listener. Right after an update this can take a moment. "
                            + "If it stays, turn Notification access for LocalMCP off and on again "
                            + "on the phone.";
                    throw reply ? BridgeException.notSent("notification_listener_unbound", msg)
                            : BridgeException.failed("notification_listener_unbound", msg);
                }
                String msg = "Notification access is not enabled for LocalMCP on the phone.";
                throw reply ? BridgeException.notSent("notification_listener_disabled", msg)
                        : BridgeException.failed("notification_listener_disabled", msg);
            }
            if (reply) return ns.reply(p, p.optString(PARAM_CALLER_ID, ""));
            PhoneAccessibilityService.validateOptions(p, NOTIFICATIONS_KEYS, false, "phone_notifications", null);
            return ns.getNotifications(
                    p.optString("package_filter", ""),
                    PhoneAccessibilityService.boundedInt(p, "limit", 30, 1, 100, false),
                    p.optBoolean("only_replyable", false));
        }

        if ("files".equals(action)) {
            return PhoneFiles.dispatch(ctx, ax, p);
        }

        if ("batch".equals(action)) {
            return executeBatch(p, deadline);
        }

        if (ax == null) {
            throw AccessibilityMonitor.disconnected(ctx);
        }

        // Reading the tree of DroidPod's own screen is allowed (the pairing code
        // is redacted); capturing its pixels or operating it is not.
        boolean readsTree = "get_tree".equals(action) || "wait".equals(action) || "find".equals(action);
        if (readsTree || SCREEN_INPUTS.contains(action)) {
            ax.guardScreen(!readsTree);
        }

        if ("get_tree".equals(action)) {
            return ax.getTree(p);
        }
        if ("find".equals(action)) {
            return ax.find(p);
        }
        if ("screenshot".equals(action)) {
            ax.guardPixels();
            return ax.takeScreenshotBase64(p);
        }
        if ("wait".equals(action)) {
            return ax.waitFor(p, deadline);
        }
        if ("click".equals(action)) {
            return ax.click(p);
        }
        if ("clipboard".equals(action)) {
            PhoneAccessibilityService.validateOptions(p, CLIPBOARD_KEYS, true, "phone_clipboard", null);
            ax.guardInput(false);
            if ("read".equals(p.opt("action")) && !p.has("text")) {
                return ClipboardActivity.read(ax, deadline);
            }
            if ("write".equals(p.opt("action")) && p.opt("text") instanceof String) {
                return ClipboardActivity.write(ax, p.getString("text"));
            }
            throw BridgeException.notSent("invalid_args", "Use read without text or write with text.");
        }
        if ("type".equals(action)) {
            return ax.typeText(p, deadline);
        }
        if ("scroll".equals(action)) {
            return ax.scroll(p, deadline);
        }
        if ("drag".equals(action)) {
            return ax.drag(p, deadline);
        }
        if ("pinch".equals(action)) {
            return ax.pinch(p);
        }
        if ("key".equals(action)) {
            return ax.pressKey(p, deadline);
        }
        if ("global_action".equals(action)) {
            return ax.performGlobal(p);
        }
        if ("read_list".equals(action)) {
            return ax.readList(p, deadline);
        }

        throw BridgeException.notSent("unknown_action", "Unknown action: " + action);
    }

    private JSONObject executeBatch(JSONObject p, long deadline) throws Exception {
        PhoneAccessibilityService.validateOptions(p, BATCH_KEYS, true, "phone_batch", null);
        boolean hasSteps = p.has("steps") && !p.isNull("steps");
        boolean hasActions = p.has("actions") && !p.isNull("actions");
        if (hasSteps && hasActions) {
            throw BridgeException.notSent("invalid_args", "Pass either steps or actions, not both.");
        }
        JSONArray steps = hasSteps ? p.optJSONArray("steps") : p.optJSONArray("actions");
        if (steps == null || steps.length() == 0) {
            throw BridgeException.notSent("invalid_args", "batch requires a non-empty steps array.");
        }
        if (steps.length() > BATCH_MAX_STEPS) {
            throw BridgeException.notSent("invalid_args", "batch supports at most " + BATCH_MAX_STEPS + " steps.");
        }
        for (int i = 0; i < steps.length(); i++) {
            JSONObject step = steps.optJSONObject(i);
            if (step == null) {
                throw BridgeException.notSent("invalid_args", "Batch step " + i + " must be an object.");
            }
            if (step.has("steps") || step.has("actions")) {
                throw BridgeException.notSent("invalid_args", "Batch step " + i + " cannot nest steps or actions.");
            }
            String stepAction = step.optString("action", "").trim();
            if (!isAllowedBatchStepAction(stepAction)) {
                throw BridgeException.notSent("invalid_args", "Invalid batch step action at index " + i + ": " + stepAction);
            }
            if ("screenshot".equals(stepAction) && i != steps.length() - 1) {
                throw BridgeException.notSent("invalid_args", "screenshot is only allowed as the final batch step.");
            }
        }

        boolean parentReturnTree = p.optBoolean("return_tree", true);
        boolean parentReturnScreenshot = p.optBoolean("return_screenshot", false);
        String parentSettle = p.has("settle") && !p.isNull("settle") ? p.optString("settle", "") : "";
        String callerId = p.optString(PARAM_CALLER_ID, "");

        long batchStart = SystemClock.uptimeMillis();
        JSONArray results = new JSONArray();
        JSONObject hoistedScreen = null;
        int executed = 0;

        for (int i = 0; i < steps.length(); i++) {
            JSONObject rawStep = steps.getJSONObject(i);
            String stepAction = rawStep.optString("action", "").trim();
            boolean isLast = i == steps.length() - 1;
            if (InputPauseGuard.blocked(ctx) && !"status".equals(stepAction)) {
                return buildBatchFailure(i, stepAction, executed, BridgeException.NOT_SENT,
                        "paused", "LocalMCP is paused on the phone.", results, hoistedScreen, batchStart);
            }
            if (SystemClock.uptimeMillis() >= deadline) {
                return buildBatchFailure(i, stepAction, executed, BridgeException.NOT_SENT,
                        "deadline_exceeded", "Batch deadline expired before step " + i + ".", results, hoistedScreen, batchStart);
            }
            JSONObject stepParams = prepareBatchStepParams(
                    stepAction, rawStep, isLast, parentReturnTree, parentReturnScreenshot, parentSettle, callerId);
            // Invalidate cached generation mark before mutating steps, matching single-step dispatchOnce.
            if (!BATCH_READONLY_STEP_ACTIONS.contains(stepAction) && !isReadOnlyFilesCall(stepAction, stepParams)) {
                PhoneAccessibilityService ax = PhoneAccessibilityService.instance;
                if (ax != null) ax.noteInput();
            }
            JSONObject stepResult;
            try {
                stepResult = dispatchInner(stepAction, stepParams, deadline);
            } catch (BridgeException e) {
                stepResult = failure(e, stepParams, MUTATING.contains(stepAction));
            } catch (Throwable t) {
                Log.e(TAG, "Batch step " + i + " (" + stepAction + ") failed", t);
                stepResult = BridgeException.unknown("internal_error", String.valueOf(t)).toJson(true);
            }
            if (stepResult.has("screen")) {
                hoistedScreen = stepResult.optJSONObject("screen");
            }
            JSONObject entry = new JSONObject();
            entry.put("index", i);
            entry.put("action", stepAction);
            entry.put("result", stepResult);
            results.put(entry);

            boolean failed = Boolean.FALSE.equals(stepResult.opt("ok")) || stepResult.has("error_code");
            if (failed) {
                String stepOutcome = stepResult.optString("outcome", BridgeException.UNKNOWN);
                String errCode = stepResult.optString("error_code", "step_failed");
                String errMsg = stepResult.optString("error", "Batch step " + i + " failed.");
                return buildBatchFailure(i, stepAction, executed, stepOutcome, errCode, errMsg,
                        results, hoistedScreen, batchStart);
            }
            executed++;
        }

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("outcome", BridgeException.SENT);
        out.put("executed", executed);
        out.put("took_ms", Math.max(0L, SystemClock.uptimeMillis() - batchStart));
        out.put("results", results);
        if (hoistedScreen != null) {
            out.put("screen", hoistedScreen);
        }
        return out;
    }

    private static JSONObject buildBatchFailure(
            int failedStep,
            String failedAction,
            int executedBeforeFailure,
            String stepOutcome,
            String errorCode,
            String errorMessage,
            JSONArray results,
            JSONObject hoistedScreen,
            long batchStart) throws Exception {
        JSONObject out = new JSONObject();
        out.put("ok", false);
        out.put("outcome", aggregateBatchFailureOutcome(executedBeforeFailure, stepOutcome));
        out.put("failed_step", failedStep);
        out.put("failed_action", failedAction);
        out.put("executed", executedBeforeFailure);
        out.put("error_code", errorCode);
        out.put("error", errorMessage);
        out.put("took_ms", Math.max(0L, SystemClock.uptimeMillis() - batchStart));
        out.put("results", results);
        if (hoistedScreen != null) {
            out.put("screen", hoistedScreen);
        }
        return out;
    }

    private JSONObject listApps(String query) throws Exception {
        PackageManager pm = ctx.getPackageManager();
        Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
        mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> apps = pm.queryIntentActivities(mainIntent, 0);
        String q = query == null ? "" : query.trim().toLowerCase();
        JSONArray arr = new JSONArray();
        for (ResolveInfo ri : apps) {
            String label = ri.loadLabel(pm).toString();
            String pkg = ri.activityInfo.packageName;
            if (!q.isEmpty() && !label.toLowerCase().contains(q) && !pkg.toLowerCase().contains(q)) {
                continue;
            }
            JSONObject item = new JSONObject();
            item.put("name", label);
            item.put("package", pkg);
            arr.put(item);
        }
        JSONObject out = new JSONObject();
        out.put("count", arr.length());
        out.put("apps", arr);
        return out;
    }

    /** Launching into a dark or locked screen does nothing an agent could use. Opens what opens without a PIN. */
    private void requireUsableScreen() throws BridgeException {
        if (!PhoneAccessibilityService.wakeScreen(ctx)) {
            throw BridgeException.notSent("wake_failed",
                    "The screen is off and this device does not let a background service wake it.");
        }
        PhoneAccessibilityService ax = PhoneAccessibilityService.instance;
        boolean open = ax != null ? ax.openLockScreen() : LockScreen.dismiss(ctx);
        // That can take seconds, and the owner may have paused LocalMCP meanwhile.
        if (Prefs.isPaused(ctx)) throw BridgeException.guarded("paused", "LocalMCP is paused on the phone.");
        if (!open) throw LockScreen.refusal(ctx);
    }

    /** Resolves a package name or display name to one launchable package, never guessing between several. */
    private String resolveApp(String appQuery) throws Exception {
        PackageManager pm = ctx.getPackageManager();
        String query = appQuery.trim();
        if (pm.getLaunchIntentForPackage(query) != null) return query;

        Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
        mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
        String q = query.toLowerCase();
        Map<String, String> exact = new LinkedHashMap<>();
        Map<String, String> partial = new LinkedHashMap<>();
        for (ResolveInfo ri : pm.queryIntentActivities(mainIntent, 0)) {
            String label = ri.loadLabel(pm).toString();
            String pkg = ri.activityInfo.packageName;
            String l = label.toLowerCase();
            String k = pkg.toLowerCase();
            if (l.equals(q) || k.equals(q)) exact.put(pkg, label);
            else if (l.contains(q) || k.contains(q)) partial.put(pkg, label);
        }
        Map<String, String> pool = !exact.isEmpty() ? exact : partial;
        if (pool.isEmpty()) {
            throw BridgeException.notSent("app_not_found", "No launchable app matches \"" + appQuery + "\".");
        }
        if (pool.size() > 1) {
            JSONArray candidates = new JSONArray();
            for (Map.Entry<String, String> e : pool.entrySet()) {
                if (candidates.length() >= 8) break;
                candidates.put(new JSONObject().put("name", e.getValue()).put("package", e.getKey()));
            }
            throw BridgeException.notSent("ambiguous_app", pool.size() + " apps match \"" + appQuery + "\".")
                    .put("candidates", candidates);
        }
        return pool.keySet().iterator().next();
    }

    /**
     * When to stop waiting for an app to come up, as an uptime. Leaves time to
     * settle on the new screen and read it before the RPC deadline. Near the
     * end of a script there is less than that: the wait then gets half of it,
     * since both normally take a fraction of their limit.
     */
    private static long openWaitEnd(JSONObject p, Integer timeoutMs, long deadline) throws BridgeException {
        long timeout = timeoutMs == null ? OPEN_WAIT_MS : timeoutMs;
        long now = SystemClock.uptimeMillis();
        long left = Math.max(0, deadline - now);
        return now + Math.min(timeout, Math.max(left - PhoneAccessibilityService.finishReserveMs(p), left / 2));
    }

    private static long until(long end) {
        return Math.max(0, end - SystemClock.uptimeMillis());
    }

    private JSONObject openApp(JSONObject p, long deadline) throws Exception {
        PhoneAccessibilityService.parseSettle(p, true);
        Integer timeoutMs = p.has("timeout_ms")
                ? PhoneAccessibilityService.boundedInt(p, "timeout_ms", 0, 0, OPEN_WAIT_MAX_MS, true) : null;
        String appQuery = p.optString("app", "");
        if (Selector.blank(appQuery)) throw BridgeException.notSent("invalid_args", "app is required.");
        boolean guard = Prefs.sensitiveGuardEnabled(ctx);
        // Checked on the request as well, so a protected package is refused
        // the same way whether or not it is installed.
        if (guard && Prefs.sensitiveApps(ctx).covers(appQuery.trim())) {
            throw BridgeException.blockedApp(appQuery.trim());
        }
        String targetPkg = resolveApp(appQuery);
        if (guard && Prefs.sensitiveApps(ctx).covers(targetPkg)) {
            throw BridgeException.blockedApp(targetPkg);
        }
        Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(targetPkg);
        if (launch == null) {
            throw BridgeException.notSent("app_not_found", "No launchable app matches \"" + appQuery + "\".");
        }
        requireUsableScreen();

        PhoneAccessibilityService ax = PhoneAccessibilityService.instance;
        PhoneAccessibilityService.Snapshot before = ax != null ? ax.snapshot() : null;
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        try {
            InputPauseGuard.beforeInput(ctx);
            ctx.startActivity(launch);
        } catch (RuntimeException e) {
            throw BridgeException.notSent("launch_failed", String.valueOf(e.getMessage()));
        }

        JSONObject out = new JSONObject();
        out.put("outcome", BridgeException.SENT);
        out.put("package", targetPkg);
        if (ax != null) {
            // startActivity only queues the launch; say whether the app really came up.
            out.put("launched", ax.waitForForeground(targetPkg, until(openWaitEnd(p, timeoutMs, deadline))));
            ax.finishAction(out, before, SystemClock.uptimeMillis(), p);
        }
        return out;
    }

    private JSONObject openUrl(JSONObject p, long deadline) throws Exception {
        PhoneAccessibilityService.SettleMode settleMode = PhoneAccessibilityService.parseSettle(p, true);
        Integer timeoutMs = p.has("timeout_ms")
                ? PhoneAccessibilityService.boundedInt(p, "timeout_ms", 0, 0, OPEN_WAIT_MAX_MS, true) : null;
        String url = p.optString("url", "").trim();
        if (url.isEmpty()) throw BridgeException.notSent("invalid_args", "url is required.");
        String waitPkg = p.isNull("wait_package") ? null : p.optString("wait_package").trim();
        if (waitPkg != null && waitPkg.isEmpty()) {
            throw BridgeException.notSent("invalid_args", "wait_package is blank.");
        }
        if (timeoutMs != null && waitPkg == null) {
            throw BridgeException.notSent("invalid_args", "timeout_ms needs wait_package.");
        }
        // Uri.parse, never Intent.parseUri: an intent: URL could name any
        // component and carry arbitrary extras.
        Uri uri = Uri.parse(url).normalizeScheme();
        String scheme = uri.getScheme();
        if (scheme == null || scheme.isEmpty()) {
            throw BridgeException.notSent("invalid_url", "The URL needs a scheme, such as https://.");
        }
        if (BLOCKED_SCHEMES.contains(scheme)) {
            throw BridgeException.notSent("blocked_scheme", "The " + scheme + ": scheme is never opened.");
        }
        boolean web = "http".equals(scheme) || "https".equals(scheme);
        if (web && (uri.getHost() == null || uri.getHost().isEmpty())) {
            throw BridgeException.notSent("invalid_url", "The URL has no host.");
        }
        if (!web && !p.optBoolean("allow_deep_link", false)) {
            throw BridgeException.notSent("deep_link_not_allowed",
                    "Only http and https open by default; " + scheme + ": needs allow_deep_link.");
        }
        // LocalMCP's own pages act for the phone's owner; an agent never opens
        // them on the phone itself (see SafeUrls.isOwnHost). tsfunnel refuses
        // these too; this is the second layer.
        String ownUrl = BridgeState.get().mcpUrl;
        if (SafeUrls.isOwnHost(url, ownUrl)
                || (uri.getHost() != null && SafeUrls.isOwnHost("https://" + uri.getHost(), ownUrl))) {
            throw BridgeException.guarded("protected_ui",
                    "LocalMCP's own pages cannot be opened on the phone by an agent.");
        }
        Intent view = new Intent(Intent.ACTION_VIEW, uri);
        view.addCategory(Intent.CATEGORY_BROWSABLE);
        view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ResolveInfo handler = ctx.getPackageManager().resolveActivity(view, PackageManager.MATCH_DEFAULT_ONLY);
        String handlerPkg = handler != null && handler.activityInfo != null ? handler.activityInfo.packageName : null;
        // A link can be a side door into a protected app.
        if (handlerPkg != null && Prefs.sensitiveGuardEnabled(ctx) && Prefs.sensitiveApps(ctx).covers(handlerPkg)) {
            throw BridgeException.blockedApp(handlerPkg);
        }
        if (waitPkg != null) {
            // Refused like open_app refuses it, so the wait never tells when a protected app is up.
            if (Prefs.sensitiveGuardEnabled(ctx) && Prefs.sensitiveApps(ctx).covers(waitPkg)) {
                throw BridgeException.blockedApp(waitPkg);
            }
            // Launchable apps only, as phone_list_apps lists them: whether any
            // other package is installed is nothing a client can ask.
            if (ctx.getPackageManager().getLaunchIntentForPackage(waitPkg) == null) {
                throw BridgeException.notSent("app_not_found",
                        "wait_package " + waitPkg + " is not a launchable app on this phone.");
            }
        }
        requireUsableScreen();

        PhoneAccessibilityService ax = PhoneAccessibilityService.instance;
        PhoneAccessibilityService.Snapshot before = ax != null ? ax.snapshot() : null;
        try {
            InputPauseGuard.beforeInput(ctx);
            ctx.startActivity(view);
        } catch (ActivityNotFoundException e) {
            throw BridgeException.notSent("no_handler", "No app on the phone opens " + scheme + ": links.");
        } catch (RuntimeException e) {
            throw BridgeException.notSent("launch_failed", String.valueOf(e.getMessage()));
        }

        JSONObject out = new JSONObject();
        out.put("outcome", BridgeException.SENT);
        if (ax != null) {
            boolean wantTree = p.optBoolean("return_tree", true);
            boolean waitChange = (wantTree || PhoneAccessibilityService.hasExplicitSettle(p))
                    && settleMode != PhoneAccessibilityService.SettleMode.NONE;
            if (waitPkg != null) {
                ax.finishLink(out, before, p, waitPkg, waitPkg.equals(handlerPkg),
                        openWaitEnd(p, timeoutMs, deadline));
            } else {
                if (waitChange) ax.waitForChange(before, PhoneAccessibilityService.changeWaitMs(settleMode));
                ax.finishAction(out, before, SystemClock.uptimeMillis(), p);
            }
        }
        return out;
    }

    private boolean postNotificationsGranted() {
        if (Build.VERSION.SDK_INT >= 33
                && ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        return nm == null || nm.areNotificationsEnabled();
    }

    private static JSONArray collectStatusIssues(
            boolean accessibilityEnabled,
            Boolean accessibilityConfigured,
            boolean notifListenerEnabled,
            boolean notifListenerGranted,
            boolean batteryOptIgnored,
            boolean postNotifsGranted) throws Exception {
        JSONArray issues = new JSONArray();
        for (StatusIssues.Issue issue : StatusIssues.collect(BridgeState.get(), accessibilityEnabled, accessibilityConfigured,
                notifListenerEnabled, notifListenerGranted, batteryOptIgnored, postNotifsGranted,
                System.currentTimeMillis() / 1000L)) {
            issues.put(new JSONObject().put("code", issue.code).put("user_action", issue.userAction));
        }
        return issues;
    }
}

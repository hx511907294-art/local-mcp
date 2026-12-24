package net.localmcp.mobile.phone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import org.json.JSONObject;
import org.junit.Test;

public class PhoneCoreSafetyTest {
    @Test
    public void defaultSensitiveAppsPreSeedsBankingPaymentAndPasswordManagers() {
        SensitiveApps apps = SensitiveApps.of(Prefs.DEFAULT_SENSITIVE_APPS);
        assertTrue(apps.covers("com.eg.android.AlipayGphone"));
        assertTrue(apps.covers("com.unionpay"));
        assertTrue(apps.covers("com.icbc"));
        assertTrue(apps.covers("com.chinamworld.main"));
        assertTrue(apps.covers("cmb.pb"));
        assertTrue(apps.covers("com.vivo.wallet"));
        assertTrue(apps.covers("com.google.android.apps.walletnfcrel"));
        assertTrue(apps.covers("com.onepassword.android"));
        assertTrue(apps.covers("com.x8bit.bitwarden"));
        assertTrue(apps.covers("com.google.android.apps.authenticator2"));
        assertFalse(apps.covers("com.android.settings"));
        assertFalse(apps.covers("com.android.deskclock"));
    }

    @Test
    public void sensitiveAppsSupportsUserOptOutAndExactMatching() {
        SensitiveApps base = SensitiveApps.of("com.venmo, com.example.pay.*");
        assertTrue(base.covers("com.venmo"));
        assertFalse(base.covers("com.venmoney"));
        assertTrue(base.covers("com.example.pay.wallet"));

        SensitiveApps edited = base.unprotect("com.venmo").unprotect("com.example.pay.wallet");
        assertFalse(edited.covers("com.venmo"));
        assertFalse(edited.covers("com.example.pay.wallet"));
        assertTrue(edited.covers("com.example.pay.bank"));
    }

    @Test
    public void volumePauseDetectsDoublePressAndRejectsHeldRepeat() {
        VolumePause vp = new VolumePause();
        assertFalse(vp.press(1, true, 100L, false));
        assertFalse(vp.press(1, false, 150L, false));
        assertTrue(vp.press(1, true, 300L, false));

        assertFalse(vp.press(1, true, 1000L, false));
        assertFalse(vp.press(1, true, 1100L, true));
        assertFalse(vp.press(1, true, 1200L, false));
    }

    @Test
    public void bridgeExceptionProducesStructuredOutcomes() {
        BridgeException notSent = BridgeException.notSent("busy", "Still running.");
        assertEquals("not_sent", notSent.outcome);
        assertEquals("busy", notSent.code);

        BridgeException unknown = BridgeException.unknown("internal_error", "Uncertain.");
        assertEquals("unknown", unknown.outcome);

        BridgeException guarded = BridgeException.blockedApp("com.eg.android.AlipayGphone");
        assertEquals("not_sent", guarded.outcome);
        assertEquals("blocked_app", guarded.code);
    }

    @Test
    public void safeUrlsValidatesTailscaleAndOwnHost() {
        assertTrue(SafeUrls.isTailscale("https://login.tailscale.com/a/b"));
        assertFalse(SafeUrls.isTailscale("http://login.tailscale.com/a/b"));
        assertFalse(SafeUrls.isTailscale("javascript:alert(1)"));
        assertTrue(SafeUrls.isOwnHost("https://PHONE.example.ts.net/consent", "https://phone.example.ts.net"));
        assertFalse(SafeUrls.isOwnHost("https://evil.example/consent", "https://phone.example.ts.net"));
    }

    @Test
    public void rpcDeadlineConvertsEpochToUptimeDomainAndClamps() {
        long nowEpoch = 1_798_000_000_000L;
        long nowUptime = 500_000L;
        // Legacy epoch deadline 15s ahead anchors onto uptimeMillis.
        assertEquals(nowUptime + 15_000L,
                PhoneLocalRpcServer.toUptimeDeadlineMs(nowEpoch + 15_000L, 0L, nowEpoch, nowUptime, 30_000L, 125_000L));
        // Explicit timeoutMs wins and clamps to maxTtlMs.
        assertEquals(nowUptime + 125_000L,
                PhoneLocalRpcServer.toUptimeDeadlineMs(nowEpoch + 5_000L, 200_000L, nowEpoch, nowUptime, 30_000L, 125_000L));
        // Missing fields fall back to defaultTtlMs.
        assertEquals(nowUptime + 30_000L,
                PhoneLocalRpcServer.toUptimeDeadlineMs(0L, 0L, nowEpoch, nowUptime, 30_000L, 125_000L));
        // Expired epoch deadline clamps to nowUptime.
        assertEquals(nowUptime,
                PhoneLocalRpcServer.toUptimeDeadlineMs(nowEpoch - 5_000L, 0L, nowEpoch, nowUptime, 30_000L, 125_000L));
    }

    @Test
    public void scrollMoveDetectorIgnoresSingleClockTickAndDetectsRealChange() {
        assertFalse(PhoneAccessibilityService.hasScrollMoved(
                100, 200, Arrays.asList("12:04", "Settings", "Camera"),
                100, 200, Arrays.asList("12:04", "Settings", "Camera")));
        assertTrue(PhoneAccessibilityService.looksLikeClockTick("12:04", "12:05"));
        assertFalse(PhoneAccessibilityService.looksLikeClockTick("Settings", "Gallery"));
        // Single clock tick with identical bounds is treated as unchanged (triggers fallback swipe).
        assertFalse(PhoneAccessibilityService.hasScrollMoved(
                100, 200, Arrays.asList("12:04", "Settings", "Camera"),
                101, 200, Arrays.asList("12:05", "Settings", "Camera")));
        // Bounds change or label change counts as real scroll movement.
        assertTrue(PhoneAccessibilityService.hasScrollMoved(
                100, 200, Arrays.asList("12:04", "Settings"),
                101, 201, Arrays.asList("12:04", "Settings")));
        assertTrue(PhoneAccessibilityService.hasScrollMoved(
                100, 200, Arrays.asList("Settings", "Camera"),
                101, 200, Arrays.asList("Gallery", "Camera")));
    }

    @Test
    public void batchHelpersValidateDefaultsAndOutcomeAggregation() throws Exception {
        assertTrue(RpcDispatcher.isAllowedBatchStepAction("click"));
        assertTrue(RpcDispatcher.isAllowedBatchStepAction("status"));
        assertFalse(RpcDispatcher.isAllowedBatchStepAction("batch"));
        assertFalse(RpcDispatcher.isAllowedBatchStepAction("update"));

        JSONObject mid = RpcDispatcher.prepareBatchStepParams(
                "click",
                new JSONObject().put("action", "click").put("x", 10).put("y", 20),
                false, true, true, "normal", "caller-1");
        assertFalse(mid.getBoolean("return_tree"));
        assertEquals("fast", mid.getString("settle"));
        assertFalse(mid.getBoolean("return_screenshot"));
        assertEquals("caller-1", mid.getString(RpcDispatcher.PARAM_CALLER_ID));

        JSONObject last = RpcDispatcher.prepareBatchStepParams(
                "click",
                new JSONObject().put("action", "click").put("x", 10).put("y", 20),
                true, true, true, "normal", "caller-1");
        assertTrue(last.getBoolean("return_tree"));
        assertEquals("normal", last.getString("settle"));
        assertTrue(last.getBoolean("return_screenshot"));

        assertEquals("not_sent", RpcDispatcher.aggregateBatchFailureOutcome(0, "not_sent"));
        assertEquals("unknown", RpcDispatcher.aggregateBatchFailureOutcome(0, "unknown"));
        assertEquals("sent", RpcDispatcher.aggregateBatchFailureOutcome(2, "not_sent"));
        assertEquals("unknown", RpcDispatcher.aggregateBatchFailureOutcome(2, "unknown"));
    }

    @Test
    public void phoneFilesSha256BytesAndTimingJsonMatchExpectedFormat() throws Exception {
        assertEquals(
                "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
                PhoneFiles.sha256Bytes("hello".getBytes(StandardCharsets.UTF_8)));
        JSONObject timing = PhoneAccessibilityService.buildTimingJson(120, -5, 45, 300);
        assertEquals(120, timing.getLong("gesture_ms"));
        assertEquals(0, timing.getLong("settle_ms"));
        assertEquals(45, timing.getLong("capture_ms"));
        assertEquals(300, timing.getLong("total_ms"));
    }

    @Test
    public void pasteFallbackGatesPasswordActionSupportMismatchAndPayload() {
        // Password Guard ON (default): password fields are strictly blocked.
        assertTrue(PhoneAccessibilityService.shouldBlockPasswordInput(true, true));
        assertFalse(PhoneAccessibilityService.shouldBlockPasswordInput(true, false));
        assertFalse(PhoneAccessibilityService.shouldBlockPasswordInput(false, true));
        assertFalse(PhoneAccessibilityService.shouldAttemptPasteFallback(true, true, false, 10, 500, false, false, true));
        assertFalse(PhoneAccessibilityService.shouldAttemptPasteFallback(true, true, true, 10, 500, false, false, true));
        // Password Guard OFF (user opted out): paste fallback allowed on password fields (masked at runtime).
        assertTrue(PhoneAccessibilityService.shouldAttemptPasteFallback(false, true, false, 10, 500, false, false, true));
        assertTrue(PhoneAccessibilityService.shouldAttemptPasteFallback(false, true, true, 10, 500, false, false, true));
        // Missing ACTION_PASTE skips clipboard fallback regardless of password guard.
        assertFalse(PhoneAccessibilityService.shouldAttemptPasteFallback(true, false, false, 10, 500, false, false, false));
        assertFalse(PhoneAccessibilityService.shouldAttemptPasteFallback(false, true, false, 10, 500, false, false, false));
        // Slow rejected set_text must not trigger paste (caller already handles timeout).
        assertFalse(PhoneAccessibilityService.shouldAttemptPasteFallback(true, false, false, 600, 500, false, false, true));
        // Fast rejected set_text triggers paste.
        assertTrue(PhoneAccessibilityService.shouldAttemptPasteFallback(true, false, false, 20, 500, false, false, true));
        // Accepted set_text with mismatch on live non-password field retries via paste.
        assertTrue(PhoneAccessibilityService.shouldAttemptPasteFallback(true, false, true, 20, 500, false, false, true));
        // Accepted set_text that matched or whose field disappeared does not paste.
        assertFalse(PhoneAccessibilityService.shouldAttemptPasteFallback(true, false, true, 20, 500, false, true, true));
        assertFalse(PhoneAccessibilityService.shouldAttemptPasteFallback(true, false, true, 20, 500, true, false, true));

        assertTrue(PhoneAccessibilityService.supportsActionPasteMaskOrIds(AccessibilityNodeInfo.ACTION_PASTE, null));
        assertTrue(PhoneAccessibilityService.supportsActionPasteMaskOrIds(0, new int[] {AccessibilityNodeInfo.ACTION_CLICK, AccessibilityNodeInfo.ACTION_PASTE}));
        assertFalse(PhoneAccessibilityService.supportsActionPasteMaskOrIds(0, new int[] {AccessibilityNodeInfo.ACTION_CLICK}));

        assertEquals("hello", PhoneAccessibilityService.resolvePastePayload("old", "hello", "hello", false, true));
        assertEquals("oldhello", PhoneAccessibilityService.resolvePastePayload("old", "hello", "oldhello", true, true));
        assertEquals("hello", PhoneAccessibilityService.resolvePastePayload("old", "hello", "oldhello", true, false));
        assertEquals("oldhello", PhoneAccessibilityService.resolvePastePayload("", "hello", "oldhello", true, false));
    }

    @Test
    public void treeDedupRulesPreferInteractiveOrClickableParentAndRequireOverlap() {
        // Near-identical bounds within 6px or >= 90% intersection area.
        assertTrue(ScreenTree.boundsNearIdentical(10, 20, 210, 120, 14, 22, 206, 118));
        assertTrue(ScreenTree.boundsNearIdentical(0, 0, 100, 100, 0, 0, 100, 110));
        // Clearly different or empty bounds do not match.
        assertFalse(ScreenTree.boundsNearIdentical(0, 0, 100, 100, 0, 0, 100, 150));
        assertFalse(ScreenTree.boundsNearIdentical(0, 0, 100, 100, 200, 200, 300, 300));
        assertFalse(ScreenTree.boundsNearIdentical(10, 10, 10, 50, 10, 10, 10, 50));

        // Keeps interactive child over non-interactive parent.
        assertTrue(ScreenTree.shouldKeepChildOverParent(false, true, false, false, 3, 1));
        // Keeps interactive parent over non-interactive child.
        assertFalse(ScreenTree.shouldKeepChildOverParent(true, false, true, true, 1, 5));
        // When both interactive or both passive, clickable parent wins.
        assertFalse(ScreenTree.shouldKeepChildOverParent(true, true, true, true, 1, 5));
        // Non-clickable tie prefers child with resId or richer attributes, else parent.
        assertTrue(ScreenTree.shouldKeepChildOverParent(false, false, false, true, 4, 2));
        assertTrue(ScreenTree.shouldKeepChildOverParent(false, false, false, false, 1, 3));
        assertFalse(ScreenTree.shouldKeepChildOverParent(false, false, false, false, 2, 2));
    }

    @Test
    public void occlusionHelpersFilterCoveredCentersAndGuardOemSystemOverlays() {
        int[][] occluders = new int[][] {
                {0, 0, 0, 0},
                {0, 1200, 1080, 2400}
        };
        assertFalse(ScreenTree.isNodeCoveredByRects(100, 200, 300, 400, occluders));
        assertTrue(ScreenTree.isNodeCoveredByRects(100, 1400, 300, 1600, occluders));
        // Center at y=1150 stays above y=1200 occluder even though bottom overlaps.
        assertFalse(ScreenTree.isNodeCoveredByRects(100, 1000, 300, 1300, occluders));
        // Empty node bounds never count as occluded.
        assertFalse(ScreenTree.isNodeCoveredByRects(100, 1400, 100, 1600, occluders));

        // IME, dialog popup, and status bar above active window are valid occluders.
        assertTrue(PhoneAccessibilityService.isOccludingWindowCandidate(
                2, 1, AccessibilityWindowInfo.TYPE_INPUT_METHOD, false, true,
                0, 1500, 1080, 2400, 1080, 2400));
        assertTrue(PhoneAccessibilityService.isOccludingWindowCandidate(
                3, 1, AccessibilityWindowInfo.TYPE_APPLICATION, true, false,
                100, 400, 980, 1800, 1080, 2400));
        assertTrue(PhoneAccessibilityService.isOccludingWindowCandidate(
                4, 1, AccessibilityWindowInfo.TYPE_SYSTEM, false, true,
                0, 0, 1080, 110, 1080, 2400));
        // Active window itself and accessibility overlays are never occluders.
        assertFalse(PhoneAccessibilityService.isOccludingWindowCandidate(
                1, 1, AccessibilityWindowInfo.TYPE_APPLICATION, true, true,
                0, 0, 1080, 2400, 1080, 2400));
        assertFalse(PhoneAccessibilityService.isOccludingWindowCandidate(
                5, 1, AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY, false, true,
                0, 0, 1080, 2400, 1080, 2400));
        // OEM transparent full-screen non-focused TYPE_SYSTEM overlay while app holds focus is ignored.
        assertFalse(PhoneAccessibilityService.isOccludingWindowCandidate(
                6, 1, AccessibilityWindowInfo.TYPE_SYSTEM, false, true,
                0, 0, 1080, 2400, 1080, 2400));
        // Focused full-screen TYPE_SYSTEM (e.g. notification shade / keyguard) IS an occluder.
        assertTrue(PhoneAccessibilityService.isOccludingWindowCandidate(
                7, 1, AccessibilityWindowInfo.TYPE_SYSTEM, true, false,
                0, 0, 1080, 2400, 1080, 2400));
        // Empty bounds are ignored.
        assertFalse(PhoneAccessibilityService.isOccludingWindowCandidate(
                8, 1, AccessibilityWindowInfo.TYPE_SYSTEM, true, false,
                0, 0, 0, 2400, 1080, 2400));
    }
}

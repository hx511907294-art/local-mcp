package net.localmcp.mobile.phone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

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
}

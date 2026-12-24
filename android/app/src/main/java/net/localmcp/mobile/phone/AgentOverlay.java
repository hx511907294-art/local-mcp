package net.localmcp.mobile.phone;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;

/**
 * Lightweight non-blocking visual cursor overlay rendered as an accessibility overlay.
 *
 * Enabled by default via {@link Prefs#showOverlayEnabled(Context)} (user-toggleable).
 * When disabled, no window is attached and no drawing runs.
 */
final class AgentOverlay {
    static final String WINDOW_TITLE = "LocalMCP Control Indicator";
    static final long GLIDE_CAP_MS = 350;
    static final long NODE_LONG_HOLD_MS = 600;

    private static final int COLOR_GOLD_RGB = 0x00DFB053;
    private static final int COLOR_RING_RGB = 0x0016130D;
    private static final long DEFAULT_IDLE_HIDE_MS = 1200L;
    private static final long MAX_IDLE_HIDE_MS = 2500L;
    private static final long GLIDE_ANIM_MS = 200L;

    private final Context ctx;
    private final WindowManager windowManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final DecelerateInterpolator interpolator = new DecelerateInterpolator();

    private CursorView view;
    private boolean attached;
    private boolean active;
    private boolean destroyed;
    private volatile boolean suppressed;

    private float cursorX = -1f;
    private float cursorY = -1f;
    private boolean hasCursor;

    private float rippleX;
    private float rippleY;
    private float rippleProgress;
    private boolean rippleActive;
    private boolean rippleLong;

    private float dragStartX;
    private float dragStartY;
    private float dragEndX;
    private float dragEndY;
    private float dragAlpha;
    private boolean dragActive;

    private ValueAnimator moveAnimator;
    private ValueAnimator rippleAnimator;
    private ValueAnimator dragAnimator;

    private final Runnable hideRunnable = this::hideOnMain;

    AgentOverlay(Context ctx) {
        this.ctx = ctx;
        this.windowManager = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
    }

    void onActionStart(String callerName, String action) {
        runOnMain(() -> {
            if (!isEnabled()) {
                detachOnMain();
                return;
            }
            mainHandler.removeCallbacks(hideRunnable);
            active = true;
            if (ensureAttachedOnMain() && view != null) {
                applyVisibilityOnMain();
                view.invalidate();
            }
        });
    }

    void onActionEnd(long leaseTtlMs) {
        runOnMain(() -> {
            if (destroyed) return;
            mainHandler.removeCallbacks(hideRunnable);
            if (!isEnabled()) {
                detachOnMain();
                return;
            }
            long delay = leaseTtlMs <= 0 ? DEFAULT_IDLE_HIDE_MS : Math.min(leaseTtlMs, MAX_IDLE_HIDE_MS);
            mainHandler.postDelayed(hideRunnable, Math.max(1L, delay));
        });
    }

    void hideNow() {
        runOnMain(this::hideOnMain);
    }

    void suppressForScreenshot(boolean suppress) {
        suppressed = suppress;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            applyVisibilityOnMain();
        } else {
            mainHandler.post(this::applyVisibilityOnMain);
        }
    }

    void moveTo(int x, int y) {
        runOnMain(() -> {
            if (!prepareDrawOnMain()) return;
            cancelAnimator(moveAnimator);
            setCursorOnMain(x, y);
        });
    }

    void moveInto(Rect r) {
        if (r == null || r.isEmpty()) return;
        final int cx = r.centerX();
        final int cy = r.centerY();
        final Rect copy = new Rect(r);
        runOnMain(() -> {
            if (!prepareDrawOnMain()) return;
            if (hasCursor && copy.contains((int) cursorX, (int) cursorY)) {
                applyVisibilityOnMain();
                return;
            }
            cancelAnimator(moveAnimator);
            setCursorOnMain(cx, cy);
        });
    }

    void glideTo(int x, int y) {
        runOnMain(() -> {
            if (!prepareDrawOnMain()) return;
            startGlideOnMain(x, y, Math.min(GLIDE_ANIM_MS, GLIDE_CAP_MS));
        });
    }

    void glideInto(Rect r) {
        if (r == null || r.isEmpty()) return;
        final int cx = r.centerX();
        final int cy = r.centerY();
        final Rect copy = new Rect(r);
        runOnMain(() -> {
            if (!prepareDrawOnMain()) return;
            if (hasCursor && copy.contains((int) cursorX, (int) cursorY)) {
                applyVisibilityOnMain();
                return;
            }
            startGlideOnMain(cx, cy, Math.min(GLIDE_ANIM_MS, GLIDE_CAP_MS));
        });
    }

    void press(int x, int y, long holdMs) {
        runOnMain(() -> {
            if (!prepareDrawOnMain()) return;
            cancelAnimator(moveAnimator);
            setCursorOnMain(x, y);
            cancelAnimator(rippleAnimator);
            rippleX = x;
            rippleY = y;
            rippleLong = holdMs >= NODE_LONG_HOLD_MS;
            rippleProgress = 0f;
            rippleActive = true;
            long duration = Math.max(220L, Math.min(holdMs + 220L, 750L));
            ValueAnimator anim = ValueAnimator.ofFloat(0f, 1f);
            anim.setDuration(duration);
            anim.setInterpolator(interpolator);
            anim.addUpdateListener(a -> {
                if (destroyed || view == null) return;
                rippleProgress = (Float) a.getAnimatedValue();
                view.invalidate();
            });
            anim.addListener(new AnimatorListenerAdapter() {
                @Override
                public void onAnimationEnd(Animator animation) {
                    if (rippleAnimator == anim) {
                        rippleActive = false;
                        rippleAnimator = null;
                        if (view != null) view.invalidate();
                    }
                }
            });
            rippleAnimator = anim;
            anim.start();
        });
    }

    void drag(int x1, int y1, int x2, int y2, long durationMs) {
        runOnMain(() -> {
            if (!prepareDrawOnMain()) return;
            cancelAnimator(moveAnimator);
            cancelAnimator(dragAnimator);
            dragStartX = x1;
            dragStartY = y1;
            dragEndX = x1;
            dragEndY = y1;
            dragAlpha = 1f;
            dragActive = true;
            setCursorOnMain(x1, y1);
            long travelMs = Math.max(180L, Math.min(durationMs, 900L));
            long totalMs = Math.min(travelMs + 260L, 1200L);
            float moveFraction = Math.min(1f, (float) travelMs / (float) totalMs);
            ValueAnimator anim = ValueAnimator.ofFloat(0f, 1f);
            anim.setDuration(totalMs);
            anim.addUpdateListener(a -> {
                if (destroyed || view == null) return;
                float t = (Float) a.getAnimatedValue();
                float moveT = moveFraction > 0f ? Math.min(1f, t / moveFraction) : 1f;
                float eased = interpolator.getInterpolation(moveT);
                cursorX = x1 + (x2 - x1) * eased;
                cursorY = y1 + (y2 - y1) * eased;
                hasCursor = true;
                dragEndX = cursorX;
                dragEndY = cursorY;
                dragAlpha = t <= moveFraction ? 1f : Math.max(0f, 1f - (t - moveFraction) / Math.max(0.01f, 1f - moveFraction));
                view.invalidate();
            });
            anim.addListener(new AnimatorListenerAdapter() {
                @Override
                public void onAnimationEnd(Animator animation) {
                    if (dragAnimator == anim) {
                        dragActive = false;
                        dragAlpha = 0f;
                        dragAnimator = null;
                        if (view != null) view.invalidate();
                    }
                }
            });
            dragAnimator = anim;
            anim.start();
        });
    }

    void nudge(int x, int y, int dx, int dy) {
        if (dx == 0 && dy == 0) return;
        float density = ctx.getResources().getDisplayMetrics().density;
        int dist = Math.round(48f * Math.max(1f, density));
        drag(x, y, x + dx * dist, y + dy * dist, 240L);
    }

    void curtainChanged() {
        runOnMain(() -> {
            if (!isEnabled()) {
                detachOnMain();
                return;
            }
            applyVisibilityOnMain();
        });
    }

    void destroy() {
        destroyed = true;
        runOnMain(() -> {
            mainHandler.removeCallbacksAndMessages(null);
            cancelAllAnimators();
            active = false;
            hasCursor = false;
            rippleActive = false;
            dragActive = false;
            detachOnMain();
        });
    }

    private boolean isEnabled() {
        return !destroyed && windowManager != null && Prefs.showOverlayEnabled(ctx);
    }

    private boolean prepareDrawOnMain() {
        if (!isEnabled()) {
            detachOnMain();
            return false;
        }
        mainHandler.removeCallbacks(hideRunnable);
        active = true;
        if (!ensureAttachedOnMain() || view == null) {
            return false;
        }
        applyVisibilityOnMain();
        return true;
    }

    private void setCursorOnMain(float x, float y) {
        cursorX = x;
        cursorY = y;
        hasCursor = true;
        if (view != null) view.invalidate();
    }

    private void startGlideOnMain(int targetX, int targetY, long durationMs) {
        cancelAnimator(moveAnimator);
        if (!hasCursor) {
            setCursorOnMain(targetX, targetY);
            return;
        }
        float startX = cursorX;
        float startY = cursorY;
        ValueAnimator anim = ValueAnimator.ofFloat(0f, 1f);
        anim.setDuration(Math.max(1L, durationMs));
        anim.setInterpolator(interpolator);
        anim.addUpdateListener(a -> {
            if (destroyed || view == null) return;
            float f = (Float) a.getAnimatedValue();
            cursorX = startX + (targetX - startX) * f;
            cursorY = startY + (targetY - startY) * f;
            view.invalidate();
        });
        anim.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (moveAnimator == anim) {
                    moveAnimator = null;
                }
            }
        });
        moveAnimator = anim;
        anim.start();
    }

    private boolean ensureAttachedOnMain() {
        if (destroyed || windowManager == null) return false;
        if (attached && view != null) return true;
        CursorView v = new CursorView(ctx);
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.setTitle(WINDOW_TITLE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            lp.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        try {
            windowManager.addView(v, lp);
            view = v;
            attached = true;
            return true;
        } catch (RuntimeException ignored) {
            view = null;
            attached = false;
            return false;
        }
    }

    private void detachOnMain() {
        cancelAllAnimators();
        CursorView v = view;
        view = null;
        if (attached && v != null && windowManager != null) {
            try {
                windowManager.removeView(v);
            } catch (IllegalArgumentException ignored) {
            } catch (RuntimeException ignored) {
            }
        }
        attached = false;
    }

    private void hideOnMain() {
        mainHandler.removeCallbacks(hideRunnable);
        cancelAllAnimators();
        active = false;
        hasCursor = false;
        rippleActive = false;
        dragActive = false;
        if (view != null) {
            view.setVisibility(View.GONE);
            view.invalidate();
        }
        if (!isEnabled()) {
            detachOnMain();
        }
    }

    private void applyVisibilityOnMain() {
        CursorView v = view;
        if (v == null) return;
        if (suppressed) {
            v.setAlpha(0f);
            v.setVisibility(View.INVISIBLE);
        } else if (active) {
            v.setAlpha(1f);
            v.setVisibility(View.VISIBLE);
        } else {
            v.setVisibility(View.GONE);
        }
    }

    private void cancelAllAnimators() {
        cancelAnimator(moveAnimator);
        cancelAnimator(rippleAnimator);
        cancelAnimator(dragAnimator);
        moveAnimator = null;
        rippleAnimator = null;
        dragAnimator = null;
    }

    private static void cancelAnimator(ValueAnimator anim) {
        if (anim != null) {
            anim.cancel();
        }
    }

    private void runOnMain(Runnable task) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
        } else {
            mainHandler.post(task);
        }
    }

    private final class CursorView extends View {
        private final float density;
        private final Paint dotPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint ripplePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint trailPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

        CursorView(Context context) {
            super(context);
            density = Math.max(1f, context.getResources().getDisplayMetrics().density);

            dotPaint.setStyle(Paint.Style.FILL);
            dotPaint.setColor(0xE6000000 | COLOR_GOLD_RGB);

            ringPaint.setStyle(Paint.Style.STROKE);
            ringPaint.setStrokeWidth(2f * density);
            ringPaint.setColor(0xE6000000 | COLOR_RING_RGB);

            ripplePaint.setStyle(Paint.Style.STROKE);
            ripplePaint.setStrokeWidth(2.5f * density);

            trailPaint.setStyle(Paint.Style.STROKE);
            trailPaint.setStrokeWidth(4f * density);
            trailPaint.setStrokeCap(Paint.Cap.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            if (!active || suppressed) return;
            if (dragActive && dragAlpha > 0f) {
                int alpha = Math.max(0, Math.min(255, Math.round(180f * dragAlpha)));
                trailPaint.setColor((alpha << 24) | COLOR_GOLD_RGB);
                canvas.drawLine(dragStartX, dragStartY, dragEndX, dragEndY, trailPaint);
            }
            if (rippleActive) {
                float startR = 8f * density;
                float endR = (rippleLong ? 42f : 34f) * density;
                float radius = startR + (endR - startR) * rippleProgress;
                int alpha = Math.max(0, Math.min(255, Math.round(210f * (1f - rippleProgress))));
                ripplePaint.setColor((alpha << 24) | COLOR_GOLD_RGB);
                canvas.drawCircle(rippleX, rippleY, radius, ripplePaint);
            }
            if (hasCursor) {
                float dotR = 7f * density;
                canvas.drawCircle(cursorX, cursorY, dotR, dotPaint);
                canvas.drawCircle(cursorX, cursorY, dotR + density, ringPaint);
            }
        }
    }
}

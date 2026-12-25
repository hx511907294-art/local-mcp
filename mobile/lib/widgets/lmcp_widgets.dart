import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';

import '../theme/lmcp_theme.dart';
import 'engine_brand_icons_data.dart';

/// Official warm-gold LocalMCP brand icon (copied from src/ui/public/favicon.png).
class BrandLogo extends StatelessWidget {
  const BrandLogo({super.key, this.size = 24, this.radius = LmcpTheme.radiusMd});

  final double size;
  final double radius;

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: Image.asset(
        'assets/brand/logo.png',
        width: size,
        height: size,
        fit: BoxFit.cover,
        filterQuality: FilterQuality.medium,
        errorBuilder: (_, _, _) => Container(
          width: size,
          height: size,
          color: context.lmcp.gold,
          alignment: Alignment.center,
          child: Icon(LucideIcons.terminal, size: size * 0.56, color: context.lmcp.goldFg),
        ),
      ),
    );
  }
}

/// Resolves any engine alias/variant to the canonical offline PNG ID from
/// src/ui/public/engine-icons.js (generated into engine_brand_icons_data.dart).
String resolveEngineIconId(String rawEngine) {
  final clean = rawEngine.trim().toLowerCase();
  if (clean.isEmpty || clean == 'all' || clean == 'auto' || clean == 'custom' || clean == 'agents') {
    return 'fallback';
  }
  if (kKnownEngineIconIds.contains(clean)) return clean;
  final alias1 = kEngineIconAliases[clean];
  if (alias1 != null) return alias1;
  final hyphen = clean.replaceAll(RegExp(r'[\s_]+'), '-');
  if (kKnownEngineIconIds.contains(hyphen)) return hyphen;
  final alias2 = kEngineIconAliases[hyphen];
  if (alias2 != null) return alias2;
  final compact = hyphen.replaceAll('-', '');
  if (kKnownEngineIconIds.contains(compact)) return compact;
  final alias3 = kEngineIconAliases[compact];
  if (alias3 != null) return alias3;
  return 'fallback';
}

/// Crisp pre-rasterized official engine brand icon (64x64 transparent PNG).
/// Zero runtime SVG parsing overhead — optimal for 120Hz Impeller lists.
class EngineBrandIcon extends StatelessWidget {
  const EngineBrandIcon({
    super.key,
    required this.engine,
    this.size = 18,
    this.framed = false,
    this.frameSize = 34,
    this.tintOverride,
  });

  final String engine;
  final double size;
  final bool framed;
  final double frameSize;
  final Color? tintOverride;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final id = resolveEngineIconId(engine);
    final isMono = id == 'fallback' || kMonoEngineIconIds.contains(id);
    final img = Image.asset(
      'assets/engines/$id.png',
      width: size,
      height: size,
      fit: BoxFit.contain,
      color: tintOverride ?? (isMono ? p.fg : null),
      colorBlendMode: (tintOverride != null || isMono) ? BlendMode.srcIn : null,
      filterQuality: FilterQuality.medium,
      errorBuilder: (_, _, _) => Icon(LucideIcons.cpu, size: size, color: tintOverride ?? p.muted),
    );
    if (!framed) return img;
    return Container(
      width: frameSize,
      height: frameSize,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: p.elevated,
        border: Border.all(color: p.borderStrong, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      child: img,
    );
  }
}

/// Resolves OS key aligned with src/ui/public/device-types.js.
String resolveDeviceOsKey({
  String deviceId = '',
  String alias = '',
  String platform = '',
  bool isLocalNode = false,
}) {
  if (isLocalNode) return 'android';
  final os = platform.trim().toLowerCase();
  if (os.isNotEmpty) {
    if (RegExp(r'\b(win32|win64|windows|win)\b').hasMatch(os)) return 'windows';
    if (RegExp(r'\b(darwin|macos|mac\s*os|osx)\b').hasMatch(os)) return 'macos';
    if (os.contains('android')) return 'android';
    if (RegExp(r'\b(ios|iphoneos|ipados)\b').hasMatch(os)) return 'ios';
    if (RegExp(r'\b(linux|freebsd|ubuntu|debian|centos|alpine|fedora|unix)\b').hasMatch(os)) return 'linux';
  }
  final label = '$alias $deviceId'.toLowerCase();
  if (RegExp(r'iphone|ipad|ios').hasMatch(label)) return 'ios';
  if (RegExp(r'android|pixel|galaxy|oneplus|xiaomi|redmi|huawei|oppo|vivo|honor|手机|安卓').hasMatch(label)) {
    return 'android';
  }
  if (RegExp(r'macbook|imac|mac[\s._-]?(mini|studio|pro)|\b(mac|mbp|mba|darwin|osx)\b').hasMatch(label)) {
    return 'macos';
  }
  if (RegExp(r'ubuntu|debian|centos|alpine|fedora|linux|vps|server|nas|docker|k8s|cloud|服务器').hasMatch(label)) {
    return 'linux';
  }
  if (RegExp(r'^(?:android|and)[_-]').hasMatch(deviceId.toLowerCase())) return 'android';
  if (RegExp(r'^ios[_-]').hasMatch(deviceId.toLowerCase())) return 'ios';
  if (RegExp(r'^(?:mac|darwin|osx)[_-]').hasMatch(deviceId.toLowerCase())) return 'macos';
  if (RegExp(r'^(?:lnx|linux|srv|server|vps|cloud)[_-]').hasMatch(deviceId.toLowerCase())) return 'linux';
  if (RegExp(r'^(?:win|windows|pc)[_-]').hasMatch(deviceId.toLowerCase())) return 'windows';
  if (RegExp(r'windows|win10|win11|win32|desktop|workstation|\bpc\b|台式').hasMatch(label)) {
    return 'windows';
  }
  return 'other';
}

String deviceOsLabel(String osKey) {
  switch (osKey) {
    case 'windows':
      return 'Windows';
    case 'macos':
      return 'macOS';
    case 'linux':
      return 'Linux';
    case 'android':
      return 'Android';
    case 'ios':
      return 'iOS';
    default:
      return 'Other';
  }
}

/// Device avatar using bundled OS preset icons or Lucide symbols.
class DeviceAvatarIcon extends StatelessWidget {
  const DeviceAvatarIcon({
    super.key,
    required this.osKey,
    this.active = false,
    this.size = 34,
    this.iconSize = 16,
    this.framed = true,
  });

  final String osKey;
  final bool active;
  final double size;
  final double iconSize;
  final bool framed;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final tint = active ? p.gold : p.muted;
    Widget inner;
    final presetAsset = switch (osKey) {
      'windows' => 'assets/brand/presets/windows.png',
      'macos' => 'assets/brand/presets/mac.png',
      'linux' => 'assets/brand/presets/linux.png',
      'server' => 'assets/brand/presets/server.png',
      'cloud' => 'assets/brand/presets/cloud.png',
      _ => null,
    };
    if (presetAsset != null && osKey != 'android' && osKey != 'ios') {
      inner = Image.asset(
        presetAsset,
        width: iconSize + 2,
        height: iconSize + 2,
        fit: BoxFit.contain,
        filterQuality: FilterQuality.medium,
        errorBuilder: (_, _, _) => Icon(_fallbackIcon(osKey), size: iconSize, color: tint),
      );
    } else {
      inner = Icon(_fallbackIcon(osKey), size: iconSize, color: tint);
    }

    if (!framed) return inner;
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: active ? p.goldSoft : p.elevated,
        border: Border.all(color: active ? p.gold : p.border, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      child: inner,
    );
  }

  static IconData _fallbackIcon(String osKey) {
    switch (osKey) {
      case 'android':
      case 'ios':
        return LucideIcons.smartphone;
      case 'macos':
        return LucideIcons.laptop;
      case 'linux':
      case 'server':
        return LucideIcons.server;
      case 'cloud':
        return LucideIcons.cloud;
      case 'user':
        return LucideIcons.user;
      default:
        return LucideIcons.monitor;
    }
  }
}

/// 28x28 tactical coordinate grid backdrop aligned with `.hg-stage` in styles.css.
class LmcpGridBackdrop extends StatelessWidget {
  const LmcpGridBackdrop({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return CustomPaint(
      painter: _GridPainter(lineColor: p.gridLine),
      child: child,
    );
  }
}

class _GridPainter extends CustomPainter {
  const _GridPainter({required this.lineColor});

  final Color lineColor;
  static const double step = 28.0;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = lineColor
      ..strokeWidth = 1.0;
    for (double x = 0; x <= size.width; x += step) {
      canvas.drawLine(Offset(x, 0), Offset(x, size.height), paint);
    }
    for (double y = 0; y <= size.height; y += step) {
      canvas.drawLine(Offset(0, y), Offset(size.width, y), paint);
    }
  }

  @override
  bool shouldRepaint(covariant _GridPainter oldDelegate) => oldDelegate.lineColor != lineColor;
}

/// Diagonal -45deg hatch header strip aligned with `.hg-hatch` in styles.css.
class LmcpHatchHeader extends StatelessWidget {
  const LmcpHatchHeader({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
    this.showBottomBorder = true,
  });

  final Widget child;
  final EdgeInsetsGeometry padding;
  final bool showBottomBorder;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return ClipRect(
      child: CustomPaint(
        painter: _HatchPainter(stripeColor: p.hatchLine),
        child: Container(
          padding: padding,
          decoration: BoxDecoration(
            border: showBottomBorder ? Border(bottom: BorderSide(color: p.border, width: 1)) : null,
          ),
          child: child,
        ),
      ),
    );
  }
}

class _HatchPainter extends CustomPainter {
  const _HatchPainter({required this.stripeColor});

  final Color stripeColor;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = stripeColor
      ..strokeWidth = 4.0;
    const period = 10.0;
    final maxDim = size.width + size.height;
    for (double i = -size.height; i < maxDim; i += period) {
      canvas.drawLine(Offset(i, 0), Offset(i + size.height, size.height), paint);
    }
  }

  @override
  bool shouldRepaint(covariant _HatchPainter oldDelegate) => oldDelegate.stripeColor != stripeColor;
}

/// Sharp industrial kicker label (e.g. `[ MY BOTS · 2 ]` or section title).
class LmcpKickerLabel extends StatelessWidget {
  const LmcpKickerLabel(this.text, {super.key, this.mono = true});

  final String text;
  final bool mono;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Text(
      text,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: mono
          ? LmcpTheme.monoStyle(fontSize: 13, fontWeight: FontWeight.w600, color: p.muted, letterSpacing: 0.2)
          : TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.muted),
    );
  }
}

/// Sharp tactical switch aligned 1:1 with `.connect-node-switch` (44x24, 3px radius, 18x18 knob).
class LmcpSwitch extends StatelessWidget {
  const LmcpSwitch({
    super.key,
    required this.value,
    required this.onChanged,
    this.semanticLabel,
  });

  final bool value;
  final ValueChanged<bool>? onChanged;
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final enabled = onChanged != null;
    return Semantics(
      toggled: value,
      label: semanticLabel,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: enabled ? () => onChanged!(!value) : null,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Opacity(
            opacity: enabled ? 1.0 : 0.45,
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 140),
              curve: Curves.easeOutCubic,
              width: 44,
              height: 24,
              padding: const EdgeInsets.all(2),
              decoration: BoxDecoration(
                color: value ? p.gold : p.bg,
                border: Border.all(color: value ? p.gold : p.borderStrong, width: 1),
                borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
              ),
              child: AnimatedAlign(
                duration: const Duration(milliseconds: 140),
                curve: Curves.easeOutCubic,
                alignment: value ? Alignment.centerRight : Alignment.centerLeft,
                child: Container(
                  width: 18,
                  height: 18,
                  decoration: BoxDecoration(
                    color: value ? const Color(0xFF16130D) : p.muted,
                    borderRadius: BorderRadius.circular(LmcpTheme.radiusSm),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Sharp 3px bordered surface container.
class LmcpCard extends StatelessWidget {
  const LmcpCard({
    super.key,
    required this.child,
    this.color,
    this.borderColor,
    this.padding,
    this.clip = true,
  });

  final Widget child;
  final Color? color;
  final Color? borderColor;
  final EdgeInsetsGeometry? padding;
  final bool clip;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    Widget content = padding != null ? Padding(padding: padding!, child: child) : child;
    return Material(
      color: color ?? p.surface,
      shape: RoundedRectangleBorder(
        side: BorderSide(color: borderColor ?? p.border, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      clipBehavior: clip ? Clip.antiAlias : Clip.none,
      child: content,
    );
  }
}

/// Crisp dashed border container (used for stopped engines & empty placeholders).
class LmcpDashedCard extends StatelessWidget {
  const LmcpDashedCard({
    super.key,
    required this.child,
    this.color,
    this.borderColor,
    this.padding = EdgeInsets.zero,
  });

  final Widget child;
  final Color? color;
  final Color? borderColor;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return CustomPaint(
      painter: _DashedBorderPainter(
        color: borderColor ?? p.borderStrong,
        radius: LmcpTheme.radiusMd,
      ),
      child: Container(
        decoration: BoxDecoration(
          color: color ?? p.surface,
          borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
        ),
        padding: padding,
        child: child,
      ),
    );
  }
}

class _DashedBorderPainter extends CustomPainter {
  const _DashedBorderPainter({required this.color, required this.radius});

  final Color color;
  final double radius;

  @override
  void paint(Canvas canvas, Size size) {
    final rrect = RRect.fromRectAndRadius(
      Offset.zero & size,
      Radius.circular(radius),
    );
    final path = Path()..addRRect(rrect);
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1.0
      ..style = PaintingStyle.stroke;

    const dash = 4.5;
    const gap = 3.5;
    for (final metric in path.computeMetrics()) {
      double dist = 0;
      while (dist < metric.length) {
        final end = (dist + dash).clamp(0.0, metric.length);
        canvas.drawPath(metric.extractPath(dist, end), paint);
        dist += dash + gap;
      }
    }
  }

  @override
  bool shouldRepaint(covariant _DashedBorderPainter oldDelegate) =>
      oldDelegate.color != color || oldDelegate.radius != radius;
}

/// 2x2 tactical room avatar grid aligned with `.room-avatar-grid` in styles.css.
class RoomAvatarGrid extends StatelessWidget {
  const RoomAvatarGrid({super.key, this.size = 34});

  final double size;

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return Container(
      width: size,
      height: size,
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: p.elevated,
        border: Border.all(color: p.borderStrong, width: 1),
        borderRadius: BorderRadius.circular(LmcpTheme.radiusMd),
      ),
      child: Column(
        children: [
          Expanded(
            child: Row(
              children: [
                Expanded(child: _cell(p.gold.withValues(alpha: 0.85))),
                const SizedBox(width: 2),
                Expanded(child: _cell(p.fg.withValues(alpha: 0.45))),
              ],
            ),
          ),
          const SizedBox(height: 2),
          Expanded(
            child: Row(
              children: [
                Expanded(child: _cell(p.fg.withValues(alpha: 0.45))),
                const SizedBox(width: 2),
                Expanded(child: _cell(p.gold.withValues(alpha: 0.85))),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _cell(Color c) => SizedBox.expand(
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: c,
            borderRadius: BorderRadius.circular(1),
          ),
        ),
      );
}

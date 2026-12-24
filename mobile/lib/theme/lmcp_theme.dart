import 'package:material_ui/material_ui.dart';

/// Design tokens strictly aligned with docs/DESIGN.md (ZENITH / ECLIPSE).
/// Sharp industrial geometry (radius <= 3px), readable typography (>= 13px),
/// warm gold primary accents, high contrast semantic indicators.
@immutable
class LmcpPalette extends ThemeExtension<LmcpPalette> {
  const LmcpPalette({
    required this.isDark,
    required this.codeName,
    required this.bg,
    required this.rail,
    required this.surface,
    required this.elevated,
    required this.fg,
    required this.muted,
    required this.border,
    required this.borderStrong,
    required this.gold,
    required this.goldSoft,
    required this.goldFg,
    required this.ok,
    required this.warn,
    required this.err,
    required this.codeBg,
  });

  final bool isDark;
  final String codeName;
  final Color bg;
  final Color rail;
  final Color surface;
  final Color elevated;
  final Color fg;
  final Color muted;
  final Color border;
  final Color borderStrong;
  final Color gold;
  final Color goldSoft;
  final Color goldFg;
  final Color ok;
  final Color warn;
  final Color err;
  final Color codeBg;

  static const LmcpPalette zenith = LmcpPalette(
    isDark: false,
    codeName: 'ZENITH',
    bg: Color(0xFFF5F4F1),
    rail: Color(0xFFFFFFFF),
    surface: Color(0xFFFFFFFF),
    elevated: Color(0xFFEEECE6),
    fg: Color(0xFF161513),
    muted: Color(0xFF666159),
    border: Color(0x21161513),
    borderStrong: Color(0x38161513),
    gold: Color(0xFFE0AC42),
    goldSoft: Color(0x26E0AC42),
    goldFg: Color(0xFF16130D),
    ok: Color(0xFF2D9A6B),
    warn: Color(0xFFD68923),
    err: Color(0xFFD44343),
    codeBg: Color(0xFFEFEDE8),
  );

  static const LmcpPalette eclipse = LmcpPalette(
    isDark: true,
    codeName: 'ECLIPSE',
    bg: Color(0xFF111110),
    rail: Color(0xFF151412),
    surface: Color(0xFF191815),
    elevated: Color(0xFF1D1B18),
    fg: Color(0xFFF2EFE9),
    muted: Color(0xFF9E988E),
    border: Color(0x1AF2EFE9),
    borderStrong: Color(0x2EF2EFE9),
    gold: Color(0xFFDFB053),
    goldSoft: Color(0x24DFB053),
    goldFg: Color(0xFF16130D),
    ok: Color(0xFF3FB984),
    warn: Color(0xFFE59934),
    err: Color(0xFFE55353),
    codeBg: Color(0xFF151412),
  );

  @override
  LmcpPalette copyWith({
    bool? isDark,
    String? codeName,
    Color? bg,
    Color? rail,
    Color? surface,
    Color? elevated,
    Color? fg,
    Color? muted,
    Color? border,
    Color? borderStrong,
    Color? gold,
    Color? goldSoft,
    Color? goldFg,
    Color? ok,
    Color? warn,
    Color? err,
    Color? codeBg,
  }) {
    return LmcpPalette(
      isDark: isDark ?? this.isDark,
      codeName: codeName ?? this.codeName,
      bg: bg ?? this.bg,
      rail: rail ?? this.rail,
      surface: surface ?? this.surface,
      elevated: elevated ?? this.elevated,
      fg: fg ?? this.fg,
      muted: muted ?? this.muted,
      border: border ?? this.border,
      borderStrong: borderStrong ?? this.borderStrong,
      gold: gold ?? this.gold,
      goldSoft: goldSoft ?? this.goldSoft,
      goldFg: goldFg ?? this.goldFg,
      ok: ok ?? this.ok,
      warn: warn ?? this.warn,
      err: err ?? this.err,
      codeBg: codeBg ?? this.codeBg,
    );
  }

  @override
  LmcpPalette lerp(ThemeExtension<LmcpPalette>? other, double t) {
    if (other is! LmcpPalette) return this;
    return LmcpPalette(
      isDark: t < 0.5 ? isDark : other.isDark,
      codeName: t < 0.5 ? codeName : other.codeName,
      bg: Color.lerp(bg, other.bg, t)!,
      rail: Color.lerp(rail, other.rail, t)!,
      surface: Color.lerp(surface, other.surface, t)!,
      elevated: Color.lerp(elevated, other.elevated, t)!,
      fg: Color.lerp(fg, other.fg, t)!,
      muted: Color.lerp(muted, other.muted, t)!,
      border: Color.lerp(border, other.border, t)!,
      borderStrong: Color.lerp(borderStrong, other.borderStrong, t)!,
      gold: Color.lerp(gold, other.gold, t)!,
      goldSoft: Color.lerp(goldSoft, other.goldSoft, t)!,
      goldFg: Color.lerp(goldFg, other.goldFg, t)!,
      ok: Color.lerp(ok, other.ok, t)!,
      warn: Color.lerp(warn, other.warn, t)!,
      err: Color.lerp(err, other.err, t)!,
      codeBg: Color.lerp(codeBg, other.codeBg, t)!,
    );
  }
}

extension LmcpPaletteX on BuildContext {
  LmcpPalette get lmcp => Theme.of(this).extension<LmcpPalette>() ?? LmcpPalette.eclipse;
}

class LmcpTheme {
  static const double radiusSm = 2.0;
  static const double radiusMd = 3.0;

  static ThemeData build(LmcpPalette p) {
    final brightness = p.isDark ? Brightness.dark : Brightness.light;
    final colorScheme = ColorScheme(
      brightness: brightness,
      primary: p.gold,
      onPrimary: p.goldFg,
      secondary: p.elevated,
      onSecondary: p.fg,
      error: p.err,
      onError: Colors.white,
      surface: p.surface,
      onSurface: p.fg,
      outline: p.borderStrong,
      surfaceContainerHighest: p.elevated,
    );

    const baseTextTheme = TextTheme(
      titleLarge: TextStyle(fontSize: 18, fontWeight: FontWeight.w600, height: 1.3),
      titleMedium: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, height: 1.35),
      titleSmall: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, height: 1.35),
      bodyLarge: TextStyle(fontSize: 15, fontWeight: FontWeight.w400, height: 1.55),
      bodyMedium: TextStyle(fontSize: 14, fontWeight: FontWeight.w400, height: 1.5),
      bodySmall: TextStyle(fontSize: 13, fontWeight: FontWeight.w400, height: 1.4),
      labelLarge: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, height: 1.25),
      labelMedium: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, height: 1.25),
      labelSmall: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, height: 1.2),
    );

    return ThemeData(
      useMaterial3: true,
      brightness: brightness,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: p.bg,
      canvasColor: p.rail,
      cardColor: p.surface,
      dividerColor: p.border,
      splashFactory: NoSplash.splashFactory,
      highlightColor: p.goldSoft,
      textTheme: baseTextTheme.apply(bodyColor: p.fg, displayColor: p.fg),
      appBarTheme: AppBarTheme(
        backgroundColor: p.rail,
        foregroundColor: p.fg,
        elevation: 0,
        scrolledUnderElevation: 0,
        surfaceTintColor: Colors.transparent,
        centerTitle: false,
        titleTextStyle: TextStyle(
          color: p.fg,
          fontSize: 15.5,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.1,
        ),
      ),
      dividerTheme: DividerThemeData(color: p.border, thickness: 1, space: 1),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: p.bg,
        isDense: true,
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        hintStyle: TextStyle(color: p.muted, fontSize: 14),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusMd),
          borderSide: BorderSide(color: p.borderStrong, width: 1),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusMd),
          borderSide: BorderSide(color: p.borderStrong, width: 1),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(radiusMd),
          borderSide: BorderSide(color: p.gold, width: 1.2),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: p.gold,
          foregroundColor: p.goldFg,
          elevation: 0,
          minimumSize: const Size(44, 38),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusMd),
          ),
          textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: p.fg,
          backgroundColor: p.surface,
          minimumSize: const Size(44, 38),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          side: BorderSide(color: p.borderStrong, width: 1),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusMd),
          ),
          textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
        ),
      ),
      extensions: [p],
    );
  }
}

import 'package:material_ui/material_ui.dart';

/// Design tokens strictly aligned with docs/DESIGN.md and src/ui/public/styles.css
/// (ZENITH light / ECLIPSE dark).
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
    required this.goldHover,
    required this.goldSoft,
    required this.goldFg,
    required this.ok,
    required this.warn,
    required this.err,
    required this.codeBg,
    required this.gridLine,
    required this.hatchLine,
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
  final Color goldHover;
  final Color goldSoft;
  final Color goldFg;
  final Color ok;
  final Color warn;
  final Color err;
  final Color codeBg;
  final Color gridLine;
  final Color hatchLine;

  static const LmcpPalette zenith = LmcpPalette(
    isDark: false,
    codeName: 'ZENITH',
    bg: Color(0xFFF5F4F1),
    rail: Color(0xFFFFFFFF),
    surface: Color(0xFFFFFFFF),
    elevated: Color(0xFFEEECE6),
    fg: Color(0xFF161513),
    muted: Color(0xFF666159),
    border: Color(0x21161513), // rgba(22, 21, 19, 0.13)
    borderStrong: Color(0x47161513), // rgba(22, 21, 19, 0.28)
    gold: Color(0xFFE0AC42),
    goldHover: Color(0xFFCF992F),
    goldSoft: Color(0x29E0AC42), // rgba(224, 172, 66, 0.16)
    goldFg: Color(0xFF16130D),
    ok: Color(0xFF1B8A5A),
    warn: Color(0xFFC77712),
    err: Color(0xFFD13838),
    codeBg: Color(0xFFF0EEE8),
    gridLine: Color(0x08161513), // rgba(22, 21, 19, 0.032)
    hatchLine: Color(0x0B161513), // rgba(22, 21, 19, 0.045)
  );

  static const LmcpPalette eclipse = LmcpPalette(
    isDark: true,
    codeName: 'ECLIPSE',
    bg: Color(0xFF111110),
    rail: Color(0xFF151412),
    surface: Color(0xFF191815),
    elevated: Color(0xFF22201C),
    fg: Color(0xFFF2EFE9),
    muted: Color(0xFF9E988E),
    border: Color(0x1AF2EFE9), // rgba(242, 239, 233, 0.10)
    borderStrong: Color(0x38F2EFE9), // rgba(242, 239, 233, 0.22)
    gold: Color(0xFFDFB053),
    goldHover: Color(0xFFE7BC66),
    goldSoft: Color(0x26DFB053), // rgba(223, 176, 83, 0.15)
    goldFg: Color(0xFF16130D),
    ok: Color(0xFF3FB984),
    warn: Color(0xFFE59934),
    err: Color(0xFFE55353),
    codeBg: Color(0xFF141311),
    gridLine: Color(0x06F2EFE9), // rgba(242, 239, 233, 0.022)
    hatchLine: Color(0x0AF2EFE9), // rgba(242, 239, 233, 0.04)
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
    Color? goldHover,
    Color? goldSoft,
    Color? goldFg,
    Color? ok,
    Color? warn,
    Color? err,
    Color? codeBg,
    Color? gridLine,
    Color? hatchLine,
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
      goldHover: goldHover ?? this.goldHover,
      goldSoft: goldSoft ?? this.goldSoft,
      goldFg: goldFg ?? this.goldFg,
      ok: ok ?? this.ok,
      warn: warn ?? this.warn,
      err: err ?? this.err,
      codeBg: codeBg ?? this.codeBg,
      gridLine: gridLine ?? this.gridLine,
      hatchLine: hatchLine ?? this.hatchLine,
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
      goldHover: Color.lerp(goldHover, other.goldHover, t)!,
      goldSoft: Color.lerp(goldSoft, other.goldSoft, t)!,
      goldFg: Color.lerp(goldFg, other.goldFg, t)!,
      ok: Color.lerp(ok, other.ok, t)!,
      warn: Color.lerp(warn, other.warn, t)!,
      err: Color.lerp(err, other.err, t)!,
      codeBg: Color.lerp(codeBg, other.codeBg, t)!,
      gridLine: Color.lerp(gridLine, other.gridLine, t)!,
      hatchLine: Color.lerp(hatchLine, other.hatchLine, t)!,
    );
  }
}

extension LmcpPaletteX on BuildContext {
  LmcpPalette get lmcp => Theme.of(this).extension<LmcpPalette>() ?? LmcpPalette.eclipse;
}

class LmcpTheme {
  static const double radiusSm = 2.0;
  static const double radiusMd = 3.0;
  static const String displayFont = 'ChakraPetch';
  static const String monoFont = 'monospace';
  static const List<FontFeature> tabularNums = <FontFeature>[FontFeature.tabularFigures()];

  static TextStyle displayStyle({
    required double fontSize,
    required Color color,
    FontWeight fontWeight = FontWeight.w700,
    double letterSpacing = 0.3,
    double? height,
  }) {
    return TextStyle(
      fontFamily: displayFont,
      fontSize: fontSize,
      fontWeight: fontWeight,
      letterSpacing: letterSpacing,
      color: color,
      height: height,
      fontFeatures: tabularNums,
    );
  }

  static TextStyle monoStyle({
    required double fontSize,
    required Color color,
    FontWeight fontWeight = FontWeight.w500,
    double? height,
    double? letterSpacing,
  }) {
    return TextStyle(
      fontFamily: monoFont,
      fontSize: fontSize,
      fontWeight: fontWeight,
      color: color,
      height: height,
      letterSpacing: letterSpacing,
      fontFeatures: tabularNums,
    );
  }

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
        hintStyle: TextStyle(color: p.muted, fontSize: 13.5),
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
          minimumSize: const Size(44, 36),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusSm),
          ),
          textStyle: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: p.fg,
          backgroundColor: p.surface,
          minimumSize: const Size(44, 36),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          side: BorderSide(color: p.borderStrong, width: 1),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusSm),
          ),
          textStyle: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: p.fg,
          minimumSize: const Size(36, 32),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(radiusSm),
          ),
          textStyle: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500),
        ),
      ),
      extensions: [p],
    );
  }
}

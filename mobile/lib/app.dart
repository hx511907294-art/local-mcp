import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:material_ui/material_ui.dart';

import 'screens/connect_gate_screen.dart';
import 'screens/home_shell_screen.dart';
import 'state/app_controller.dart';
import 'theme/lmcp_theme.dart';

class LocalMcpApp extends StatefulWidget {
  const LocalMcpApp({super.key, required this.controller});

  final AppController controller;

  @override
  State<LocalMcpApp> createState() => _LocalMcpAppState();
}

class _LocalMcpAppState extends State<LocalMcpApp> {
  @override
  void initState() {
    super.initState();
    widget.controller.init();
  }

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<ThemeMode>(
      valueListenable: widget.controller.themeMode,
      builder: (context, mode, _) {
        return MaterialApp(
          title: 'LocalMCP',
          debugShowCheckedModeBanner: false,
          themeMode: mode,
          theme: LmcpTheme.build(LmcpPalette.zenith),
          darkTheme: LmcpTheme.build(LmcpPalette.eclipse),
          localizationsDelegates: const [
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          supportedLocales: const [
            Locale('zh'),
            Locale.fromSubtags(languageCode: 'zh', scriptCode: 'Hant'),
            Locale('en'),
            Locale('ja'),
            Locale('es'),
            Locale('ko'),
            Locale('fr'),
            Locale('de'),
            Locale('pt'),
          ],
          home: ValueListenableBuilder<bool>(
            valueListenable: widget.controller.initialized,
            builder: (context, ready, _) {
              if (!ready) {
                return const Scaffold(
                  body: Center(child: CircularProgressIndicator()),
                );
              }
              return ValueListenableBuilder<bool>(
                valueListenable: widget.controller.authenticated,
                builder: (context, authed, _) {
                  if (!authed) {
                    return ConnectGateScreen(controller: widget.controller);
                  }
                  return HomeShellScreen(controller: widget.controller);
                },
              );
            },
          ),
        );
      },
    );
  }
}

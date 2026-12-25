import 'package:material_ui/material_ui.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../models/device_profile.dart';
import '../../theme/lmcp_theme.dart';

/// On-demand hybrid WebView fallback for desktop-class workspace tools
/// (code editor, git diff viewer, interactive terminal) while keeping the core
/// 4-Tab shell & chat timeline 100% Flutter Impeller native.
class WorkspaceWebViewSheet extends StatefulWidget {
  const WorkspaceWebViewSheet({
    super.key,
    required this.title,
    required this.url,
    required this.trustedOrigin,
    required this.bearerToken,
    this.targetDeviceId = '',
  });

  final String title;
  final String url;
  final String trustedOrigin;
  final String bearerToken;
  final String targetDeviceId;

  @override
  State<WorkspaceWebViewSheet> createState() => _WorkspaceWebViewSheetState();
}

class _WorkspaceWebViewSheetState extends State<WorkspaceWebViewSheet> {
  late final WebViewController _webCtrl;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _webCtrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (req) {
            if (EndpointPolicy.isAllowedWorkspaceWebViewUrl(req.url, widget.trustedOrigin)) {
              return NavigationDecision.navigate;
            }
            return NavigationDecision.prevent;
          },
          onPageFinished: (_) {
            if (mounted) setState(() => _loading = false);
          },
        ),
      );
    final sameOrigin = EndpointPolicy.isSameOrigin(widget.url, widget.trustedOrigin);
    final headers = <String, String>{
      if (sameOrigin && widget.bearerToken.isNotEmpty) 'Authorization': 'Bearer ${widget.bearerToken}',
      if (sameOrigin && widget.targetDeviceId.isNotEmpty) 'X-LocalMCP-Device': widget.targetDeviceId,
    };
    _webCtrl.loadRequest(Uri.parse(widget.url), headers: headers);
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (await _webCtrl.canGoBack()) {
          await _webCtrl.goBack();
        } else if (context.mounted) {
          Navigator.of(context).pop();
        }
      },
      child: Scaffold(
      backgroundColor: p.bg,
      appBar: AppBar(
        leading: IconButton(
          icon: Icon(LucideIcons.x, size: 18, color: p.fg),
          onPressed: () => Navigator.of(context).maybePop(),
        ),
        title: Text(widget.title),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(1),
          child: Container(height: 1, color: p.border),
        ),
      ),
      body: Stack(
        children: [
          WebViewWidget(controller: _webCtrl),
          if (_loading)
            LinearProgressIndicator(
              minHeight: 2,
              color: p.gold,
              backgroundColor: Colors.transparent,
            ),
        ],
      ),
      ),
    );
  }
}

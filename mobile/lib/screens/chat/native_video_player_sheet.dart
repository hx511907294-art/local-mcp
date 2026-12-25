import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:material_ui/material_ui.dart';
import 'package:video_player/video_player.dart';

import '../../l10n/app_copy.dart';
import '../../services/api_client.dart';
import '../../services/native_host.dart';
import '../../theme/lmcp_theme.dart';

/// Native Flutter video player powered by `video_player` with strict same-origin
/// auth headers, seek bar, play/pause, mute, playback speed, fullscreen, and download.
class NativeVideoPlayerSheet extends StatefulWidget {
  const NativeVideoPlayerSheet({
    super.key,
    required this.url,
    required this.downloadUrl,
    required this.title,
    required this.api,
    required this.copy,
  });

  final String url;
  final String downloadUrl;
  final String title;
  final LocalMcpApiClient api;
  final AppCopy copy;

  @override
  State<NativeVideoPlayerSheet> createState() => _NativeVideoPlayerSheetState();
}

class _NativeVideoPlayerSheetState extends State<NativeVideoPlayerSheet> {
  static const List<double> _speeds = <double>[0.75, 1.0, 1.25, 1.5, 2.0];

  VideoPlayerController? _vc;
  bool _loading = true;
  String _error = '';
  bool _muted = false;
  bool _fullscreen = false;
  double _speed = 1.0;

  @override
  void initState() {
    super.initState();
    _initPlayer();
  }

  Future<void> _initPlayer() async {
    setState(() {
      _loading = true;
      _error = '';
    });
    final prev = _vc;
    _vc = null;
    await prev?.dispose();

    final safeHeaders = widget.api.mediaHeadersForUrl(widget.url);
    final ctrl = VideoPlayerController.networkUrl(
      Uri.parse(widget.url),
      httpHeaders: safeHeaders,
    );
    _vc = ctrl;
    try {
      await ctrl.initialize();
      await ctrl.setPlaybackSpeed(_speed);
      await ctrl.setVolume(_muted ? 0.0 : 1.0);
      if (!mounted) return;
      ctrl.addListener(_onPlayerTick);
      setState(() => _loading = false);
      await ctrl.play();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = e.toString();
      });
    }
  }

  void _onPlayerTick() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    if (_fullscreen) {
      SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
      SystemChrome.setPreferredOrientations(const <DeviceOrientation>[]);
    }
    _vc?.removeListener(_onPlayerTick);
    _vc?.dispose();
    super.dispose();
  }

  void _toggleFullscreen() {
    final next = !_fullscreen;
    setState(() => _fullscreen = next);
    if (next) {
      SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
      SystemChrome.setPreferredOrientations(const <DeviceOrientation>[
        DeviceOrientation.landscapeLeft,
        DeviceOrientation.landscapeRight,
      ]);
    } else {
      SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
      SystemChrome.setPreferredOrientations(const <DeviceOrientation>[]);
    }
  }

  String _fmtDur(Duration d) {
    final total = d.inSeconds.clamp(0, 359999);
    final m = (total ~/ 60).toString().padLeft(2, '0');
    final s = (total % 60).toString().padLeft(2, '0');
    return '$m:$s';
  }

  Future<void> _download() async {
    final isZh = widget.copy.localeCode.startsWith('zh');
    final target = widget.downloadUrl.isNotEmpty ? widget.downloadUrl : widget.url;
    final same = widget.api.isSameOriginUrl(target);
    final r = await NativeHostBridge.downloadToDownloads(
      url: target,
      fileName: widget.title.isNotEmpty ? widget.title : 'video.mp4',
      token: same ? widget.api.token : '',
      deviceId: same ? widget.api.targetDeviceId : '',
      trustedOrigin: widget.api.baseUrl,
    );
    if (!mounted) return;
    ScaffoldMessenger.maybeOf(context)
      ?..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(
            r.ok
                ? (isZh ? '已开始下载：${r.fileName}' : 'Downloading: ${r.fileName}')
                : (r.error.isNotEmpty ? r.error : (isZh ? '下载失败' : 'Download failed')),
          ),
        ),
      );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.lmcp;
    final isZh = widget.copy.localeCode.startsWith('zh');
    final ctrl = _vc;
    final val = ctrl?.value;
    final dur = val?.duration ?? Duration.zero;
    final pos = val?.position ?? Duration.zero;
    final maxMs = dur.inMilliseconds > 0 ? dur.inMilliseconds.toDouble() : 1.0;
    final curMs = pos.inMilliseconds.toDouble().clamp(0.0, maxMs);

    return Scaffold(
      backgroundColor: Colors.black,
      appBar: _fullscreen
          ? null
          : AppBar(
              backgroundColor: const Color(0xFF101010),
              leading: IconButton(
                icon: const Icon(LucideIcons.x, color: Colors.white, size: 18),
                onPressed: () => Navigator.of(context).maybePop(),
              ),
              title: Text(
                widget.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: Colors.white, fontSize: 14.5),
              ),
              actions: [
                IconButton(
                  tooltip: isZh ? '下载视频' : 'Download',
                  icon: const Icon(LucideIcons.download, color: Colors.white, size: 18),
                  onPressed: _download,
                ),
              ],
            ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: Center(
                child: _loading
                    ? const CircularProgressIndicator(color: Color(0xFFDFB053))
                    : _error.isNotEmpty
                        ? Padding(
                            padding: const EdgeInsets.all(20),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  _error,
                                  textAlign: TextAlign.center,
                                  style: const TextStyle(color: Colors.white70, fontSize: 13),
                                ),
                                const SizedBox(height: 12),
                                OutlinedButton.icon(
                                  onPressed: _initPlayer,
                                  icon: const Icon(LucideIcons.refreshCw, size: 14, color: Colors.white),
                                  label: Text(isZh ? '重试' : 'Retry', style: const TextStyle(color: Colors.white)),
                                ),
                              ],
                            ),
                          )
                        : (ctrl != null && val != null && val.isInitialized)
                            ? GestureDetector(
                                onTap: () {
                                  if (val.isPlaying) {
                                    ctrl.pause();
                                  } else {
                                    ctrl.play();
                                  }
                                },
                                child: AspectRatio(
                                  aspectRatio: val.aspectRatio > 0 ? val.aspectRatio : 16 / 9,
                                  child: VideoPlayer(ctrl),
                                ),
                              )
                            : const SizedBox.shrink(),
              ),
            ),
            if (!_loading && _error.isEmpty && ctrl != null && val != null && val.isInitialized)
              Container(
                color: const Color(0xFF141414),
                padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        Text(_fmtDur(pos), style: LmcpTheme.monoStyle(fontSize: 12, color: Colors.white70)),
                        Expanded(
                          child: Slider(
                            activeColor: p.gold,
                            inactiveColor: Colors.white24,
                            min: 0,
                            max: maxMs,
                            value: curMs,
                            onChanged: (v) => ctrl.seekTo(Duration(milliseconds: v.round())),
                          ),
                        ),
                        Text(_fmtDur(dur), style: LmcpTheme.monoStyle(fontSize: 12, color: Colors.white70)),
                      ],
                    ),
                    Row(
                      children: [
                        IconButton(
                          icon: Icon(
                            val.isPlaying ? LucideIcons.pause : LucideIcons.play,
                            color: p.gold,
                            size: 20,
                          ),
                          onPressed: () {
                            if (val.isPlaying) {
                              ctrl.pause();
                            } else {
                              ctrl.play();
                            }
                          },
                        ),
                        IconButton(
                          icon: Icon(
                            _muted ? LucideIcons.volumeX : LucideIcons.volume2,
                            color: Colors.white,
                            size: 18,
                          ),
                          onPressed: () async {
                            final next = !_muted;
                            setState(() => _muted = next);
                            await ctrl.setVolume(next ? 0.0 : 1.0);
                          },
                        ),
                        PopupMenuButton<double>(
                          initialValue: _speed,
                          color: const Color(0xFF202020),
                          onSelected: (spd) async {
                            setState(() => _speed = spd);
                            await ctrl.setPlaybackSpeed(spd);
                          },
                          itemBuilder: (_) => [
                            for (final s in _speeds)
                              PopupMenuItem<double>(
                                value: s,
                                child: Text('${s}x', style: const TextStyle(color: Colors.white, fontSize: 13.5)),
                              ),
                          ],
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                            child: Text(
                              '${_speed}x',
                              style: LmcpTheme.monoStyle(fontSize: 13, color: p.gold),
                            ),
                          ),
                        ),
                        const Spacer(),
                        IconButton(
                          icon: Icon(
                            _fullscreen ? LucideIcons.minimize2 : LucideIcons.maximize2,
                            color: Colors.white,
                            size: 18,
                          ),
                          onPressed: _toggleFullscreen,
                        ),
                      ],
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

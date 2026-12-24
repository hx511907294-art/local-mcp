import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';

enum AttachmentStage { queued, compressing, uploading, ready, error }

enum AttachmentKind { image, video, pdf, file }

class PendingAttachment {
  const PendingAttachment({
    required this.id,
    required this.name,
    required this.kind,
    required this.localPath,
    required this.originalBytes,
    this.finalBytes = 0,
    this.compressed = false,
    this.stage = AttachmentStage.queued,
    this.progress = 0.0,
    this.serverAttachment,
    this.error = '',
    this.durationMs = 0,
  });

  final String id;
  final String name;
  final AttachmentKind kind;
  final String localPath;
  final int originalBytes;
  final int finalBytes;
  final bool compressed;
  final AttachmentStage stage;
  final double progress;
  final Map<String, dynamic>? serverAttachment;
  final String error;
  final int durationMs;

  PendingAttachment copyWith({
    String? localPath,
    int? finalBytes,
    bool? compressed,
    AttachmentStage? stage,
    double? progress,
    Map<String, dynamic>? serverAttachment,
    String? error,
    int? durationMs,
  }) {
    return PendingAttachment(
      id: id,
      name: name,
      kind: kind,
      localPath: localPath ?? this.localPath,
      originalBytes: originalBytes,
      finalBytes: finalBytes ?? this.finalBytes,
      compressed: compressed ?? this.compressed,
      stage: stage ?? this.stage,
      progress: progress ?? this.progress,
      serverAttachment: serverAttachment ?? this.serverAttachment,
      error: error ?? this.error,
      durationMs: durationMs ?? this.durationMs,
    );
  }

  String get ratioLabel {
    if (originalBytes <= 0) return '';
    final cur = finalBytes > 0 ? finalBytes : originalBytes;
    if (compressed && cur < originalBytes) {
      final savedPct = (((originalBytes - cur) / originalBytes) * 100).round();
      return '${MediaPipeline.formatBytes(originalBytes)} → ${MediaPipeline.formatBytes(cur)} (-$savedPct%)';
    }
    return MediaPipeline.formatBytes(cur);
  }
}

class MediaCompressResult {
  const MediaCompressResult({
    required this.outputPath,
    required this.mimeType,
    required this.compressed,
    required this.originalBytes,
    required this.finalBytes,
    required this.durationMs,
    this.pageCount = 0,
    this.skippedReason = '',
    this.error = '',
  });

  final String outputPath;
  final String mimeType;
  final bool compressed;
  final int originalBytes;
  final int finalBytes;
  final int durationMs;
  final int pageCount;
  final String skippedReason;
  final String error;
}

class MediaPipeline {
  static const MethodChannel _channel = MethodChannel('net.localmcp.mobile/media');
  static const int chunkSizeNormal = 2 * 1024 * 1024; // 2 MB
  static const int chunkSizeWeakNet = 512 * 1024; // 512 KB

  static int pickChunkSize({required bool weakNet}) => weakNet ? chunkSizeWeakNet : chunkSizeNormal;

  static int pickChunkConcurrency({required bool weakNet}) => weakNet ? 1 : 2;

  static AttachmentKind classifyPath(String path) {
    final lower = path.toLowerCase();
    if (lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg') ||
        lower.endsWith('.png') ||
        lower.endsWith('.webp') ||
        lower.endsWith('.heic')) {
      return AttachmentKind.image;
    }
    if (lower.endsWith('.mp4') || lower.endsWith('.mov') || lower.endsWith('.mkv') || lower.endsWith('.webm')) {
      return AttachmentKind.video;
    }
    if (lower.endsWith('.pdf')) {
      return AttachmentKind.pdf;
    }
    return AttachmentKind.file;
  }

  static String formatBytes(int bytes) {
    if (bytes < 1024) return '${bytes}B';
    if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(0)}KB';
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)}MB';
  }

  static Future<String> getWorkTempDir() async {
    if (Platform.isAndroid) {
      try {
        final ext = await _channel.invokeMethod<String>('getExternalCacheDir');
        if (ext != null && ext.isNotEmpty) {
          final d = Directory('$ext/lmcp_media_tmp');
          if (!await d.exists()) await d.create(recursive: true);
          return d.path;
        }
      } catch (_) {}
    }
    final tmp = await getTemporaryDirectory();
    final d = Directory('${tmp.path}/lmcp_media_tmp');
    if (!await d.exists()) await d.create(recursive: true);
    return d.path;
  }

  static Future<MediaCompressResult> compressImage(
    String inputPath, {
    int maxLongEdge = 1920,
    int quality = 82,
  }) async {
    final tmpDir = await getWorkTempDir();
    final outPath = '$tmpDir/img_${DateTime.now().microsecondsSinceEpoch}.webp';
    final orig = await File(inputPath).length();
    if (!Platform.isAndroid) {
      return MediaCompressResult(
        outputPath: inputPath,
        mimeType: _guessMime(inputPath),
        compressed: false,
        originalBytes: orig,
        finalBytes: orig,
        durationMs: 0,
      );
    }
    final raw = await _channel.invokeMapMethod<String, dynamic>('compressImage', <String, dynamic>{
      'inputPath': inputPath,
      'outputPath': outPath,
      'maxLongEdge': maxLongEdge,
      'quality': quality,
    });
    return _toResult(raw, inputPath, _guessMime(inputPath), orig);
  }

  static Future<MediaCompressResult> compressVideo(
    String inputPath, {
    int maxHeight = 720,
  }) async {
    final tmpDir = await getWorkTempDir();
    final outPath = '$tmpDir/vid_${DateTime.now().microsecondsSinceEpoch}.mp4';
    final orig = await File(inputPath).length();
    if (!Platform.isAndroid) {
      return MediaCompressResult(
        outputPath: inputPath,
        mimeType: 'video/mp4',
        compressed: false,
        originalBytes: orig,
        finalBytes: orig,
        durationMs: 0,
      );
    }
    final raw = await _channel.invokeMapMethod<String, dynamic>('compressVideo', <String, dynamic>{
      'inputPath': inputPath,
      'outputPath': outPath,
      'maxHeight': maxHeight,
    });
    return _toResult(raw, inputPath, 'video/mp4', orig);
  }

  static Future<void> cancelVideoCompression() async {
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod<bool>('cancelVideoCompression');
    } catch (_) {}
  }

  static Future<MediaCompressResult> compressPdf(
    String inputPath, {
    int dpi = 144,
    int jpegQuality = 72,
    int maxLongEdge = 1600,
    bool force = false,
  }) async {
    final tmpDir = await getWorkTempDir();
    final outPath = '$tmpDir/pdf_${DateTime.now().microsecondsSinceEpoch}.pdf';
    final orig = await File(inputPath).length();
    if (!Platform.isAndroid) {
      return MediaCompressResult(
        outputPath: inputPath,
        mimeType: 'application/pdf',
        compressed: false,
        originalBytes: orig,
        finalBytes: orig,
        durationMs: 0,
      );
    }
    final raw = await _channel.invokeMapMethod<String, dynamic>('compressPdf', <String, dynamic>{
      'inputPath': inputPath,
      'outputPath': outPath,
      'dpi': dpi,
      'jpegQuality': jpegQuality,
      'maxLongEdge': maxLongEdge,
      'force': force,
    });
    return _toResult(raw, inputPath, 'application/pdf', orig);
  }

  /// Bounded worker pool keeping CPU & memory steady during batch photo compression.
  static Future<List<R>> runWithConcurrency<T, R>(
    List<T> items,
    int concurrency,
    Future<R> Function(T item, int index) worker,
  ) async {
    if (items.isEmpty) return <R>[];
    final results = List<R?>.filled(items.length, null);
    var nextIdx = 0;
    final limit = concurrency.clamp(1, items.length);

    Future<void> runWorker() async {
      while (true) {
        final cur = nextIdx++;
        if (cur >= items.length) break;
        results[cur] = await worker(items[cur], cur);
      }
    }

    await Future.wait<void>(List<Future<void>>.generate(limit, (_) => runWorker()));
    return results.cast<R>();
  }

  static MediaCompressResult _toResult(
    Map<String, dynamic>? raw,
    String fallbackPath,
    String fallbackMime,
    int fallbackBytes,
  ) {
    if (raw == null) {
      return MediaCompressResult(
        outputPath: fallbackPath,
        mimeType: fallbackMime,
        compressed: false,
        originalBytes: fallbackBytes,
        finalBytes: fallbackBytes,
        durationMs: 0,
      );
    }
    return MediaCompressResult(
      outputPath: (raw['outputPath'] ?? fallbackPath).toString(),
      mimeType: (raw['mimeType'] ?? fallbackMime).toString(),
      compressed: raw['compressed'] == true,
      originalBytes: (raw['originalBytes'] as num?)?.toInt() ?? fallbackBytes,
      finalBytes: (raw['finalBytes'] as num?)?.toInt() ?? fallbackBytes,
      durationMs: (raw['durationMs'] as num?)?.toInt() ?? 0,
      pageCount: (raw['pageCount'] as num?)?.toInt() ?? 0,
      skippedReason: (raw['skippedReason'] ?? '').toString(),
      error: (raw['error'] ?? '').toString(),
    );
  }

  static String _guessMime(String p) {
    final lower = p.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.mp4')) return 'video/mp4';
    if (lower.endsWith('.pdf')) return 'application/pdf';
    return 'application/octet-stream';
  }
}

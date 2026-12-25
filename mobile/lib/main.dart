import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'app.dart';
import 'state/app_controller.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  PaintingBinding.instance.imageCache
    ..maximumSize = 180
    ..maximumSizeBytes = 96 << 20;
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);

  const perfLogRaw = String.fromEnvironment('LMCP_PERF_LOG', defaultValue: '');
  const perfLog = perfLogRaw == '1' || perfLogRaw == 'true';
  if (perfLog) {
    SchedulerBinding.instance.addTimingsCallback((List<FrameTiming> timings) {
      for (final t in timings) {
        // ignore: avoid_print
        print(
          'LMCP_FRAME buildUs=${t.buildDuration.inMicroseconds} '
          'rasterUs=${t.rasterDuration.inMicroseconds} '
          'totalUs=${t.totalSpan.inMicroseconds} '
          'vsyncOverheadUs=${t.vsyncOverhead.inMicroseconds}',
        );
      }
    });
  }

  final controller = AppController();
  runApp(LocalMcpApp(controller: controller));
}

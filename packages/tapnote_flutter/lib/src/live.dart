import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'live_stub.dart' if (dart.library.js_interop) 'live_web.dart' as bridge;

/// Connect a debug Flutter web app to its local Live app dashboard.
/// [path] should return the current route without query parameters.
/// [sourceRoot] is the Dart source directory relative to the tapnote project.
class TapnoteLive extends StatefulWidget {
  const TapnoteLive({
    super.key,
    required this.child,
    required this.package,
    required this.port,
    required this.router,
    required this.path,
    this.sourceRoot = 'lib',
  });

  final Widget child;
  final String package;
  final String sourceRoot;
  final int port;
  final Listenable router;
  final String Function() path;

  @override
  State<TapnoteLive> createState() => _TapnoteLiveState();
}

class _TapnoteLiveState extends State<TapnoteLive> {
  VoidCallback? disconnect;

  void connect() {
    if (kDebugMode && kIsWeb) {
      disconnect = bridge.connect(context, widget.package, widget.sourceRoot,
          widget.port, widget.router, () => widget.path());
    }
  }

  @override
  void initState() {
    super.initState();
    connect();
  }

  @override
  void didUpdateWidget(TapnoteLive oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.router != oldWidget.router ||
        widget.package != oldWidget.package ||
        widget.sourceRoot != oldWidget.sourceRoot ||
        widget.port != oldWidget.port) {
      disconnect?.call();
      connect();
    }
  }

  @override
  void dispose() {
    disconnect?.call();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => kDebugMode && kIsWeb
      ? RepaintBoundary(child: widget.child)
      : widget.child;
}

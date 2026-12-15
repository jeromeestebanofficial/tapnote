import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import 'src/inspect.dart';
import 'src/scan_stub.dart' if (dart.library.js_interop) 'src/scan_web.dart'
    as bridge;

/// Read-only, debug web preview host. Mount only around an isolated sample app.
/// Keys are route patterns, values are concrete, safe example locations.
class TapnoteScan extends StatefulWidget {
  const TapnoteScan({
    super.key,
    required this.port,
    required this.routes,
    required this.show,
    required this.current,
    this.linkFor,
    this.package,
    required this.child,
  });
  final int port;
  final Map<String, String> routes;
  final void Function(String) show;
  final String Function() current;
  final String? package;
  final ({String label, String route, bool shared})? Function(String, Widget)?
      linkFor;
  final Widget child;

  static bool get requested => kDebugMode && kIsWeb && bridge.requested;
  @override
  State<TapnoteScan> createState() => _ScanState();
}

class _ScanState extends State<TapnoteScan> {
  final boundary = GlobalKey();
  VoidCallback? disposeBridge;
  @override
  void initState() {
    super.initState();
    if (TapnoteScan.requested) {
      disposeBridge =
          bridge.listen(widget.port, widget.routes.keys.toList(), capture);
    }
  }

  Future<Map<String, Object>> capture(String route) async {
    final location = widget.routes[route];
    if (location == null) throw StateError('No sample for this route');
    widget.show(location);
    await WidgetsBinding.instance.endOfFrame;
    await Future<void>.delayed(const Duration(milliseconds: 550));
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted || widget.current() != location) {
      throw StateError('Unexpected destination');
    }
    final root = boundary.currentContext! as Element;
    final box = root.findRenderObject()! as RenderRepaintBoundary;
    final links = <Map<String, Object>>[];
    final widgets = <Map<String, Object>>[];
    final files = ProjectFiles(null, package: widget.package);
    ({bool action, String label}) visit(Element e) {
      final w = e.widget;
      if (w is Offstage && w.offstage) return (action: false, label: '');
      final link = widget.linkFor?.call(route, w);
      var action = (w is GestureDetector && w.onTap != null) ||
          (w is Semantics &&
              w.properties.button == true &&
              w.properties.enabled != false);
      var label = w is Text
          ? w.data ?? ''
          : w is Semantics
              ? w.properties.label ?? ''
              : '';
      e.visitChildren((child) {
        final result = visit(child);
        if (result.action) action = true;
        if (label.isEmpty) label = result.label;
      });
      if (link != null || action && widgets.length < 500) {
        final r = e.findRenderObject();
        if (r is RenderBox && r.hasSize && r.attached && !r.size.isEmpty) {
          final center =
              r.localToGlobal(r.size.center(Offset.zero), ancestor: box);
          if ((Offset.zero & box.size).contains(center)) {
            final anchor = {
              'x': center.dx / box.size.width,
              'y': center.dy / box.size.height
            };
            if (link != null &&
                widget.routes.containsKey(link.route) &&
                link.route != route) {
              links.add({
                'label': link.label,
                'route': link.route,
                'shared': link.shared,
                'anchor': anchor
              });
            } else if (link == null) {
              final loc = locationOf(e);
              if (loc != null && loc.line > 0 && files.contains(loc.file)) {
                final path = loc.file.replaceAll(r'\', '/');
                final relative = path.contains('/lib/')
                    ? path.split('/lib/').last
                    : path
                        .split('package:${widget.package}/')
                        .last
                        .split('/packages/${widget.package}/')
                        .last;
                if (!relative.startsWith('/') &&
                    !relative.contains(':') &&
                    relative.endsWith('.dart')) {
                  final text = label.trim().replaceAll(RegExp(r'\s+'), ' ');
                  widgets.add({
                    'name': w.runtimeType.toString().split('<').first,
                    'file': relative,
                    'line': loc.line,
                    'column': loc.column,
                    'label': text.length > 80 ? '' : text,
                    'anchor': anchor
                  });
                }
              }
            }
          }
        }
      }
      return (action: action, label: label);
    }

    visit(root);
    final image = await box.toImage(pixelRatio: 960 / box.size.longestSide);
    try {
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      if (bytes == null) throw StateError('No image');
      return {
        'image':
            'data:image/png;base64,${base64Encode(bytes.buffer.asUint8List())}',
        'links': links,
        'widgets': widgets,
      };
    } finally {
      image.dispose();
    }
  }

  @override
  void dispose() {
    disposeBridge?.call();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RepaintBoundary(
      key: boundary,
      child: IgnorePointer(child: ExcludeFocus(child: widget.child)));
}

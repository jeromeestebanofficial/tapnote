import 'dart:convert';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';
import 'package:web/web.dart' as web;

import 'inspect.dart';

@JS('__tapnoteFlutterPick')
external set _pick(JSFunction? fn);
@JS('__tapnoteFlutterPath')
external set _path(JSFunction? fn);
@JS('__tapnoteFlutterPreview')
external set _preview(JSFunction? fn);

VoidCallback? connect(BuildContext context, String package, String sourceRoot,
    int port, Listenable router, String Function() path) {
  final window = web.window;
  final parent = window.parent;
  const local = {'localhost', '127.0.0.1', '[::1]'};
  if (parent == null ||
      identical(parent, window) ||
      !local.contains(window.location.hostname)) {
    return null;
  }

  final project = ProjectFiles(null, package: package);
  JSAny? inspect(double x, double y) {
    if (!context.mounted) return null;
    final root = context.findRenderObject();
    if (root is! RenderBox || !root.attached || !root.hasSize) return null;
    final hit = inspectAt(root, Offset(x, y), project);
    if (hit == null) return null;
    final location = hit.location;
    final rect = hit.rect;
    final file = location?.file.replaceAll(r'\', '/');
    final relative = file
        ?.split('package:$package/')
        .last
        .split('/packages/$package/')
        .last
        .split('/lib/')
        .last;
    return {
      'label': labelAt(root, Offset(x, y)),
      'target': {
        'platform': 'flutter',
        'component': hit.component,
        'selector': hit.selector,
        if (location != null && relative != null)
          'source': {
            'file': '$sourceRoot/$relative',
            if (location.line > 0) 'line': location.line,
            if (location.column > 0) 'column': location.column,
          },
      },
      'rect': {
        'left': rect.left,
        'top': rect.top,
        'width': rect.width,
        'height': rect.height
      },
    }.jsify();
  }

  Future<JSString?> capture() async {
    await WidgetsBinding.instance.endOfFrame;
    if (!context.mounted) return null;
    final root = context.findRenderObject();
    if (root is! RenderRepaintBoundary ||
        !root.attached ||
        !root.hasSize ||
        root.size.isEmpty) {
      return null;
    }
    final image = await root.toImage(pixelRatio: 960 / root.size.longestSide);
    try {
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      if (bytes == null) return null;
      return 'data:image/png;base64,${base64Encode(bytes.buffer.asUint8List())}'
          .toJS;
    } finally {
      image.dispose();
    }
  }

  void changed() => window.dispatchEvent(web.Event('tapnote:flutter-route'));
  bool connected = false;
  void receive(web.MessageEvent event) {
    if (connected ||
        !identical(event.source, parent) ||
        !local.any((host) => event.origin == 'http://$host:$port')) {
      return;
    }
    final data = event.data;
    if (data == null ||
        !data.isA<JSObject>() ||
        (data as JSObject).getProperty<JSAny?>('type'.toJS) !=
            'tapnote:ping'.toJS) {
      return;
    }
    connected = true;
    _pick = inspect.toJS;
    _preview = (() => capture().toJS).toJS;
    _path = (() => path().toJS).toJS;
    router.addListener(changed);
    if (window.getProperty<JSAny?>('__tapnoteLoaded'.toJS) == true.toJS) {
      changed();
      return;
    }
    final script = web.HTMLScriptElement()
      ..crossOrigin = 'anonymous'
      ..src = 'http://127.0.0.1:$port/tapnote.js';
    web.document.head?.appendChild(script);
  }

  final listener = receive.toJS;
  window.addEventListener('message', listener);
  return () {
    window.removeEventListener('message', listener);
    if (connected) {
      router.removeListener(changed);
      _pick = null;
      _preview = null;
      _path = null;
    }
  };
}

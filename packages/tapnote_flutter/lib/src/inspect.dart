import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

/// Where a widget was created in the app's code (needs `--track-widget-creation`, on by default
/// in debug builds).
class WidgetLocation {
  const WidgetLocation(this.file, this.line, this.column);

  /// Absolute path on the machine that built the app, such as `C:/work/app/lib/pay.dart`.
  final String file;
  final int line;
  final int column;

  @override
  String toString() => '$file:$line:$column';
}

/// The widget the developer pointed at.
class PickedWidget {
  const PickedWidget({
    required this.component,
    required this.rect,
    required this.selector,
    required this.files,
    this.location,
  });

  /// Widget type, such as `ElevatedButton`.
  final String component;

  /// Where it is on screen, in global coordinates.
  final Rect rect;

  /// The app's own widgets from the screen down to this one, such as `PayScreen > Column > ElevatedButton`.
  final String selector;

  /// Files of the app's own widgets around it, nearest first (to find the page).
  final List<String> files;
  final WidgetLocation? location;
}

// The inspector's serializer is the one public way, on every Flutter 3 release, to read where a
// widget was created (DevTools uses it the same way). It is marked for tests, so every use is guarded.
// ignore: invalid_use_of_visible_for_testing_member
final InspectorSerializationDelegate _delegate =
    InspectorSerializationDelegate(service: WidgetInspectorService.instance);

/// The creation location of [element]'s widget, or null.
WidgetLocation? locationOf(Element element) {
  final Map<String, Object?> props;
  try {
    props = _delegate.additionalNodeProperties(element.toDiagnosticsNode());
  } catch (_) {
    return null; // a defunct element, or an inspector that changed shape
  }
  final loc = props['creationLocation'];
  if (loc is! Map) return null;
  final file = loc['file'];
  if (file is! String) return null;
  return WidgetLocation(
    _filePath(file),
    (loc['line'] as num?)?.toInt() ?? 0,
    (loc['column'] as num?)?.toInt() ?? 0,
  );
}

/// `file:///C:/x/lib/a.dart` → `C:/x/lib/a.dart`; `file:///home/x/a.dart` → `/home/x/a.dart`.
String _filePath(String uri) {
  if (!uri.startsWith('file://')) return uri;
  var path = Uri.decodeFull(Uri.parse(uri).path);
  if (RegExp(r'^/[A-Za-z]:').hasMatch(path)) path = path.substring(1);
  return path;
}

/// Tells the app's own files from Flutter's, packages' and tapnote's.
class ProjectFiles {
  ProjectFiles(this.root, {this.package});

  /// Web debug builds can use package URIs instead of absolute file paths.
  final String? package;

  /// The app's folder (the one with `lib/`), with `/` separators and a trailing `/`, if known.
  final String? root;

  /// Finds the app's folder from the widget given to `runApp()`, which is created in the app's code.
  static ProjectFiles detect() {
    final root = WidgetsBinding.instance.rootElement;
    String? found;
    void visit(Element element, int depth) {
      if (found != null || depth > 40) return;
      final loc = locationOf(element);
      if (loc != null && _isAppFile(loc.file)) {
        final file = loc.file.replaceAll(r'\', '/');
        final lib = file.lastIndexOf('/lib/');
        if (lib >= 0) found = file.substring(0, lib + 1);
        return;
      }
      element.visitChildren((child) => visit(child, depth + 1));
    }

    if (root != null) visit(root, 0);
    return ProjectFiles(found);
  }

  bool contains(String file) {
    final path = file.replaceAll(r'\', '/');
    if (package != null) {
      return path.startsWith('package:$package/') ||
          path.contains('/packages/$package/') ||
          (path.contains('/lib/') &&
              _isAppFile(path) &&
              !path.startsWith('package:'));
    }
    if (!_isAppFile(path)) return false;
    final r = root;
    if (r == null) return true;
    return path.toLowerCase().startsWith(r.toLowerCase());
  }

  /// Path relative to the app's folder, for showing (the daemon makes it relative to the project).
  String short(String file) {
    final path = file.replaceAll(r'\', '/');
    final r = root;
    return r != null && path.toLowerCase().startsWith(r.toLowerCase())
        ? path.substring(r.length)
        : path;
  }
}

bool _isAppFile(String file) {
  final path = file.replaceAll(r'\', '/');
  return !path.contains('/packages/flutter/') &&
      !RegExp(r'/tapnote_flutter(-[^/]+)?/lib/').hasMatch(path) &&
      !path.contains('/.pub-cache/') &&
      !path.contains('/Pub/Cache/') &&
      !path.contains('/flutter/bin/cache/');
}

String _typeName(Widget widget) {
  final name = widget.runtimeType.toString();
  final generic = name.indexOf('<');
  return generic > 0 ? name.substring(0, generic) : name;
}

/// The deepest element under [position] (global), found by hit testing [root].
Element? elementAt(RenderBox root, Offset position) {
  final result = BoxHitTestResult();
  root.hitTest(result, position: root.globalToLocal(position));
  for (final entry in result.path) {
    final target = entry.target;
    if (target is RenderObject) {
      final creator = target.debugCreator;
      if (creator is DebugCreator) return creator.element;
    }
  }
  return null;
}

/// Finds the widget of the app's own code at [position]: the nearest widget created in a file
/// of the app, so the agent gets a line it can change.
PickedWidget? inspectAt(RenderBox root, Offset position, ProjectFiles project) {
  final element = elementAt(root, position);
  if (element == null) return null;
  final chain = element.debugGetDiagnosticChain();
  Element? picked;
  WidgetLocation? location;
  final local = <(Element, WidgetLocation)>[];
  for (final e in chain) {
    final loc = locationOf(e);
    if (loc == null || !project.contains(loc.file)) continue;
    local.add((e, loc));
    if (picked == null) {
      picked = e;
      location = loc;
    }
    if (local.length >= 40) break;
  }
  picked ??= element;
  final box = _boxOf(picked) ?? _boxOf(element);
  final rect = box == null
      ? Rect.fromCenter(center: position, width: 2, height: 2)
      : MatrixUtils.transformRect(
          box.getTransformTo(null), Offset.zero & box.size);
  final names = local
      .take(5)
      .map((p) => _typeName(p.$1.widget))
      .toList()
      .reversed
      .join(' > ');
  final files = <String>[];
  for (final (_, loc) in local) {
    if (!files.contains(loc.file)) files.add(loc.file);
  }
  return PickedWidget(
    component: _typeName(picked.widget),
    rect: rect,
    selector: names.isEmpty ? _typeName(element.widget) : names,
    files: files,
    location: location,
  );
}

RenderBox? _boxOf(Element element) {
  if (!element.mounted) return null;
  final render = element.renderObject;
  return render is RenderBox && render.hasSize && render.attached
      ? render
      : null;
}

/// The text of the [Text] or [RichText] nearest to [position], to describe a tap ("tap Pay").
String? labelAt(RenderBox root, Offset position) {
  final element = elementAt(root, position);
  if (element == null) return null;
  String? text;
  void search(Element e, int depth) {
    if (text != null || depth > 12) return;
    final w = e.widget;
    if (w is Text) text = w.data ?? w.textSpan?.toPlainText();
    if (w is RichText) text = w.text.toPlainText();
    if (text == null) e.visitChildren((c) => search(c, depth + 1));
  }

  // The tapped element or one of its parents (a button around the label).
  for (final e in element.debugGetDiagnosticChain().take(8)) {
    search(e, 0);
    if (text != null) break;
  }
  final label = text?.trim().replaceAll(RegExp(r'\s+'), ' ');
  if (label == null || label.isEmpty) return null;
  return label.length > 40 ? '${label.substring(0, 40)}…' : label;
}

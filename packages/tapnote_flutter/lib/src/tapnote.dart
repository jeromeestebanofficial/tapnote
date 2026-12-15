import 'dart:async';
import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
// Flutter 3.47 moved Material to package:material_ui; this import still works and keeps older releases.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';

import 'client.dart';
import 'flow.dart';
import 'inspect.dart';
import 'navigator.dart';
import 'store.dart';
import 'transport.dart';

/// Colors of the tapnote Inbox.
abstract final class _C {
  static const panel = Color(0xFF15171C);
  static const panel2 = Color(0xFF1B1E25);
  static const line = Color(0xFF2A2F3A);
  static const line2 = Color(0xFF373D4B);
  static const text = Color(0xFFE9EBEF);
  static const muted = Color(0xFF8E95A3);
  static const accent = Color(0xFFFFD24A);
  static const accentDark = Color(0xFFC9A32F);
  static const ink = Color(0xFF1D1700);
  static const green = Color(0xFF3DD68C);
  static const red = Color(0xFFFF6B6B);
  static const mono =
      TextStyle(fontFamily: 'monospace', fontSize: 12, color: _C.muted);
}

enum _Mode { idle, picking, composing, pairing }

enum _Link { unknown, ok, unreachable, unpaired }

/// Lets the developer point at a widget in the running app and leave a note for their AI agent.
///
/// Put it in your app's `builder`:
///
/// ```dart
/// MaterialApp(builder: (context, child) => Tapnote(child: child!), ...)
/// ```
///
/// Only active in debug builds: in profile and release builds it returns [child] unchanged.
class Tapnote extends StatefulWidget {
  const Tapnote(
      {super.key,
      required this.child,
      this.address,
      this.enabled = kDebugMode,
      this.transport});

  final Widget child;

  /// Daemon address such as `192.168.1.20:4711`. By default the last one used, else this
  /// machine (`10.0.2.2` on the Android emulator). Can also be set with
  /// `--dart-define=TAPNOTE_ADDRESS=...`.
  final String? address;

  /// Defaults to [kDebugMode].
  final bool enabled;

  /// Replaces the HTTP layer, for tests.
  @visibleForTesting
  final Transport? transport;

  /// For `MaterialApp(builder: Tapnote.builder)`.
  static Widget builder(BuildContext context, Widget? child) =>
      Tapnote(child: child ?? const SizedBox.shrink());

  @override
  State<Tapnote> createState() => _TapnoteState();
}

class _TapnoteState extends State<Tapnote> {
  final _boundary = GlobalKey();
  final _store = TapnoteStore();
  late final OverlayEntry _ui = OverlayEntry(builder: _buildUi);

  _Mode _mode = _Mode.idle;
  _Link _link = _Link.unknown;
  TapnoteClient? _client;
  TapnoteFlow _flow = TapnoteFlow.empty;
  ProjectFiles? _project;

  PickedWidget? _hover;
  PickedWidget? _picked;
  Uint8List? _shot;
  String? _page;
  String? _linkTo;
  bool _sending = false;
  String? _error;
  String? _toast;
  Timer? _toastTimer;
  Offset? _bubble;

  // Two-finger long press.
  final Map<int, Offset> _touches = {};
  Timer? _twoFingerTimer;

  // Last tap, to describe a move between screens ("tap Pay").
  String? _lastTapLabel;
  DateTime _lastTapAt = DateTime(0);

  final _note = TextEditingController();
  final _code = TextEditingController();
  final _addressField = TextEditingController();
  final _name = TextEditingController();
  final _noteFocus = FocusNode();

  bool get _enabled => widget.enabled && !kIsWeb;

  @override
  void initState() {
    super.initState();
    if (!_enabled) return;
    HardwareKeyboard.instance.addHandler(_onKey);
    TapnoteNavigatorObserver.onVisit = _onVisit;
    _name.text = _defaultName();
    unawaited(_connect());
  }

  @override
  void dispose() {
    if (_enabled) {
      HardwareKeyboard.instance.removeHandler(_onKey);
      if (TapnoteNavigatorObserver.onVisit == _onVisit) {
        TapnoteNavigatorObserver.onVisit = null;
      }
    }
    _toastTimer?.cancel();
    _twoFingerTimer?.cancel();
    for (final c in [_note, _code, _addressField, _name]) {
      c.dispose();
    }
    _noteFocus.dispose();
    super.dispose();
  }

  void _update(VoidCallback fn) {
    if (!mounted) return;
    setState(fn);
    if (_ui.mounted) _ui.markNeedsBuild();
  }

  /* ------------------------------------------------------------ connection */

  String get _platform => 'flutter-${defaultTargetPlatform.name.toLowerCase()}';

  String _defaultName() => switch (defaultTargetPlatform) {
        TargetPlatform.android => 'Android device',
        TargetPlatform.iOS => 'iPhone or iPad',
        TargetPlatform.macOS => 'Mac app',
        TargetPlatform.windows => 'Windows app',
        TargetPlatform.linux => 'Linux app',
        TargetPlatform.fuchsia => 'Fuchsia device',
      };

  /// Addresses to try when none was saved: this machine, or the computer seen from the emulator.
  List<TapnoteAddress> _candidates(String? saved) {
    final given =
        widget.address ?? const String.fromEnvironment('TAPNOTE_ADDRESS');
    final list = <TapnoteAddress>[];
    for (final text in [given, saved]) {
      final a =
          text == null || text.isEmpty ? null : TapnoteAddress.tryParse(text);
      if (a != null && !list.contains(a)) list.add(a);
    }
    final port = list.isEmpty ? TapnoteAddress.defaultPort : list.first.port;
    for (final a in [
      TapnoteAddress('127.0.0.1', port),
      if (defaultTargetPlatform == TargetPlatform.android)
        TapnoteAddress('10.0.2.2', port),
    ]) {
      if (!list.contains(a)) list.add(a);
    }
    return list;
  }

  Future<void> _connect() async {
    final saved = await _store.load();
    final candidates = _candidates(saved.address);
    TapnoteClient? found;
    for (final address in candidates) {
      final client =
          TapnoteClient(address, key: saved.key, transport: widget.transport);
      if (await client.isRunning()) {
        found = client;
        break;
      }
    }
    _addressField.text = (found?.address ?? candidates.first).toString();
    if (found == null) {
      _update(() => _link = _Link.unreachable);
      return;
    }
    _client = found;
    if (saved.key == null) {
      _update(() => _link = _Link.unpaired);
      return;
    }
    try {
      await found.project();
      _update(() => _link = _Link.ok);
      unawaited(_loadFlow());
    } on TapnoteException catch (e) {
      _update(
          () => _link = e.needsPairing ? _Link.unpaired : _Link.unreachable);
    }
  }

  Future<void> _loadFlow() async {
    try {
      final flow = await _client!.flow();
      _update(() => _flow = flow);
    } on TapnoteException {
      // The page picker stays empty.
    }
  }

  Future<void> _pair() async {
    final address = TapnoteAddress.tryParse(_addressField.text);
    if (address == null) {
      _update(() => _error = 'Type an address such as 127.0.0.1:4711.');
      return;
    }
    final code = _code.text.replaceAll(RegExp(r'\s'), '');
    if (!RegExp(r'^\d{6}$').hasMatch(code)) {
      _update(() => _error =
          'The code has 6 digits. Run `tapnote pair` on your computer to get one.');
      return;
    }
    _update(() {
      _sending = true;
      _error = null;
    });
    final client = TapnoteClient(address, transport: widget.transport);
    try {
      final name =
          _name.text.trim().isEmpty ? _defaultName() : _name.text.trim();
      final key =
          await client.pair(code: code, name: name, platform: _platform);
      await _store.save(address: address.toString(), key: key);
      _client = client;
      _code.clear();
      _update(() {
        _link = _Link.ok;
        _mode = _Mode.idle;
      });
      _showToast('Paired. Tap the bubble, then a widget.');
      unawaited(_loadFlow());
    } on TapnoteException catch (e) {
      _update(() => _error = e.message);
    } finally {
      _update(() => _sending = false);
    }
  }

  void _onVisit(String from, String to) {
    final client = _client;
    if (client == null || _link != _Link.ok) return;
    final recent =
        DateTime.now().difference(_lastTapAt) < const Duration(seconds: 2);
    if (!recent) {
      return; // system back or a programmatic move: nothing the developer pointed at
    }
    final label = _lastTapLabel;
    client
        .visit(from: from, to: to, trigger: label == null ? null : 'tap $label')
        .catchError((_) {});
  }

  /* --------------------------------------------------------------- picking */

  RenderBox? get _appBox {
    final render = _boundary.currentContext?.findRenderObject();
    return render is RenderBox && render.hasSize ? render : null;
  }

  void _togglePick() {
    if (_link != _Link.ok) {
      _openPairing();
      return;
    }
    _update(() {
      _mode = _mode == _Mode.picking ? _Mode.idle : _Mode.picking;
      _hover = null;
    });
  }

  void _openPairing() {
    _update(() {
      _mode = _Mode.pairing;
      _error = _link == _Link.unreachable
          ? 'tapnote is not answering at ${_addressField.text}. Start it on your computer, or fix the address.'
          : null;
    });
  }

  PickedWidget? _inspect(Offset position) {
    final box = _appBox;
    if (box == null) return null;
    _project ??= ProjectFiles.detect();
    return inspectAt(box, position, _project!);
  }

  void _hoverAt(Offset position) {
    final found = _inspect(position);
    if (found?.rect != _hover?.rect) _update(() => _hover = found);
  }

  Future<void> _pickAt(Offset position) async {
    final picked = _inspect(position);
    if (picked == null) return;
    String? routeName;
    final box = _appBox;
    if (box != null) {
      final element = elementAt(box, position);
      try {
        routeName =
            element == null ? null : ModalRoute.of(element)?.settings.name;
      } catch (_) {}
    }
    final page = (routeName != null && routeName.startsWith('/')
            ? _flow.pageForPath(routeName)
            : null) ??
        _flow.pageForFiles(picked.files.map((f) => _project?.short(f) ?? f));
    _update(() {
      _picked = picked;
      _hover = null;
      _shot = null;
      _page = page?.id;
      _linkTo = null;
      _error = null;
      _mode = _Mode.composing;
    });
    unawaited(_capture(picked.rect));
    WidgetsBinding.instance
        .addPostFrameCallback((_) => _noteFocus.requestFocus());
  }

  /// A picture of the picked widget with a little room around it, at most 1200 px wide or high.
  Future<void> _capture(Rect rect) async {
    final render = _boundary.currentContext?.findRenderObject();
    if (render is! RenderRepaintBoundary || !render.hasSize) return;
    try {
      final ratio = View.of(context).devicePixelRatio;
      final whole = await render.toImage(pixelRatio: ratio);
      final origin = render.localToGlobal(Offset.zero);
      final bounds = Offset.zero & render.size;
      final area = rect.shift(-origin).inflate(12).intersect(bounds);
      if (area.isEmpty) return;
      final src = Rect.fromLTRB(area.left * ratio, area.top * ratio,
          area.right * ratio, area.bottom * ratio);
      final scale = (1200 / (src.width > src.height ? src.width : src.height))
          .clamp(0.0, 1.0);
      final w = (src.width * scale).round().clamp(1, 1200);
      final h = (src.height * scale).round().clamp(1, 1200);
      final recorder = ui.PictureRecorder();
      Canvas(recorder).drawImageRect(
        whole,
        src,
        Rect.fromLTWH(0, 0, w.toDouble(), h.toDouble()),
        Paint()..filterQuality = FilterQuality.medium,
      );
      final cropped = await recorder.endRecording().toImage(w, h);
      final data = await cropped.toByteData(format: ui.ImageByteFormat.png);
      whole.dispose();
      cropped.dispose();
      if (data != null && _picked?.rect == rect) {
        _update(() => _shot = data.buffer.asUint8List());
      }
    } catch (_) {
      // The note goes without a picture.
    }
  }

  Future<void> _send({required bool next}) async {
    final client = _client;
    final picked = _picked;
    final text = _note.text.trim();
    if (client == null || picked == null || _sending) return;
    if (text.isEmpty) {
      _update(() => _error = 'Write what should happen.');
      return;
    }
    _update(() {
      _sending = true;
      _error = null;
    });
    try {
      final loc = picked.location;
      final id = await client.addNote(
        text: text,
        next: next,
        linkTo: _linkTo,
        screenshot: _shot == null
            ? null
            : 'data:image/png;base64,${base64Encode(_shot!)}',
        target: TapnoteTarget(
          page: _page,
          component: picked.component,
          file: loc?.file,
          line: loc?.line,
          column: loc?.column,
          selector: picked.selector,
          platform: _platform,
        ),
      );
      _note.clear();
      _update(() {
        _mode = _Mode.idle;
        _picked = null;
        _shot = null;
      });
      _showToast(next
          ? 'Note #$id is next in the queue.'
          : 'Note #$id added to the queue.');
    } on TapnoteException catch (e) {
      if (e.needsPairing) {
        await _store.forgetKey();
        _update(() => _link = _Link.unpaired);
      }
      _update(() => _error = e.needsPairing
          ? 'This device is not paired any more. Pair it again.'
          : e.message);
    } finally {
      _update(() => _sending = false);
    }
  }

  void _cancel() {
    _update(() {
      _mode = _Mode.idle;
      _picked = null;
      _hover = null;
      _shot = null;
      _error = null;
    });
  }

  void _showToast(String text) {
    _toastTimer?.cancel();
    _update(() => _toast = text);
    _toastTimer = Timer(
        const Duration(milliseconds: 2600), () => _update(() => _toast = null));
  }

  /* ----------------------------------------------------------------- input */

  bool _onKey(KeyEvent event) {
    if (event is! KeyDownEvent) return false;
    final keys = HardwareKeyboard.instance;
    if (event.logicalKey == LogicalKeyboardKey.keyT &&
        keys.isAltPressed &&
        keys.isShiftPressed) {
      _togglePick();
      return true;
    }
    if (event.logicalKey == LogicalKeyboardKey.escape && _mode != _Mode.idle) {
      _cancel();
      return true;
    }
    if (event.logicalKey == LogicalKeyboardKey.enter &&
        _mode == _Mode.composing &&
        (keys.isControlPressed || keys.isMetaPressed)) {
      unawaited(_send(next: false));
      return true;
    }
    return false;
  }

  void _onPointerDown(PointerDownEvent event) {
    // Alt + right-click picks right away on a desktop, like in the browser.
    if (event.kind == PointerDeviceKind.mouse &&
        event.buttons == kSecondaryMouseButton &&
        HardwareKeyboard.instance.isAltPressed &&
        _link == _Link.ok) {
      unawaited(_pickAt(event.position));
      return;
    }
    if (event.kind != PointerDeviceKind.touch) return;
    _touches[event.pointer] = event.position;
    _twoFingerTimer?.cancel();
    if (_touches.length == 2 && _mode == _Mode.idle) {
      _twoFingerTimer = Timer(const Duration(milliseconds: 700), () {
        _touches.clear();
        HapticFeedback.mediumImpact();
        _togglePick();
      });
    }
  }

  void _onPointerMove(PointerMoveEvent event) {
    final start = _touches[event.pointer];
    if (start != null && (event.position - start).distance > 24) {
      _twoFingerTimer?.cancel();
    }
  }

  void _onPointerUp(PointerUpEvent event) {
    _touches.remove(event.pointer);
    _twoFingerTimer?.cancel();
    if (_link == _Link.ok && _mode == _Mode.idle) {
      final box = _appBox;
      _lastTapLabel = box == null ? null : labelAt(box, event.position);
      _lastTapAt = DateTime.now();
    }
  }

  void _onPointerCancel(PointerCancelEvent event) {
    _touches.remove(event.pointer);
    _twoFingerTimer?.cancel();
  }

  /* ---------------------------------------------------------------- build */

  @override
  Widget build(BuildContext context) {
    if (!_enabled) return widget.child;
    final app = Listener(
      onPointerDown: _onPointerDown,
      onPointerMove: _onPointerMove,
      onPointerUp: _onPointerUp,
      onPointerCancel: _onPointerCancel,
      child: RepaintBoundary(key: _boundary, child: widget.child),
    );
    if (_ui.mounted) _ui.markNeedsBuild();
    return Directionality(
      textDirection: Directionality.maybeOf(context) ?? TextDirection.ltr,
      child: Stack(
        fit: StackFit.expand,
        children: [
          app,
          Overlay(initialEntries: [_ui]),
        ],
      ),
    );
  }

  Widget _buildUi(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final padding = MediaQuery.paddingOf(context);
    final bubble =
        _bubble ?? Offset(size.width - 64, size.height - padding.bottom - 140);
    return Localizations(
      locale: const Locale('en'),
      delegates: const [
        DefaultMaterialLocalizations.delegate,
        DefaultWidgetsLocalizations.delegate
      ],
      child: Theme(
        data: ThemeData.dark(useMaterial3: true).copyWith(
          colorScheme:
              const ColorScheme.dark(primary: _C.accent, surface: _C.panel),
          textSelectionTheme:
              const TextSelectionThemeData(cursorColor: _C.accent),
        ),
        child: Stack(
          children: [
            if (_mode == _Mode.picking) Positioned.fill(child: _pickLayer()),
            if (_hover != null && _mode == _Mode.picking)
              _outline(_hover!.rect, _hover!),
            if (_picked != null && _mode == _Mode.composing)
              _outline(_picked!.rect, null),
            if (_mode == _Mode.composing || _mode == _Mode.pairing)
              Positioned.fill(
                  child: GestureDetector(
                      onTap: () {},
                      child: const ColoredBox(color: Color(0x66000000)))),
            if (_mode == _Mode.composing && _picked != null)
              _panel(context, _composer()),
            if (_mode == _Mode.pairing) _panel(context, _pairer()),
            if (_mode == _Mode.idle || _mode == _Mode.picking)
              Positioned(
                left: bubble.dx.clamp(0, size.width - 48),
                top: bubble.dy.clamp(padding.top, size.height - 48),
                child: _bubbleButton(size),
              ),
            if (_mode == _Mode.picking)
              Positioned(
                top: padding.top + 12,
                left: 0,
                right: 0,
                child: IgnorePointer(
                    child: Center(
                        child: _pill(
                            'Tap a widget to leave a note · Esc to stop'))),
              ),
            if (_toast != null)
              Positioned(
                bottom: padding.bottom + 24,
                left: 0,
                right: 0,
                child: IgnorePointer(child: Center(child: _pill(_toast!))),
              ),
          ],
        ),
      ),
    );
  }

  Widget _pickLayer() => MouseRegion(
        cursor: SystemMouseCursors.precise,
        onHover: (e) => _hoverAt(e.position),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTapUp: (d) => _pickAt(d.globalPosition),
          onPanUpdate: (d) => _hoverAt(d.globalPosition),
          onPanEnd: (_) {
            final hover = _hover;
            if (hover != null) _pickAt(hover.rect.center);
          },
        ),
      );

  Widget _outline(Rect rect, PickedWidget? label) => Positioned.fromRect(
        rect: rect.inflate(2),
        child: IgnorePointer(
          child: Stack(
            clipBehavior: Clip.none,
            children: [
              Positioned.fill(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: _C.accent.withValues(alpha: 0.10),
                    border: Border.all(color: _C.accent, width: 2),
                    borderRadius: BorderRadius.circular(4),
                  ),
                ),
              ),
              if (label != null)
                Positioned(
                  left: 0,
                  top: rect.top > 28 ? -24 : rect.height + 6,
                  child: Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(
                        color: _C.accent,
                        borderRadius: BorderRadius.circular(4)),
                    child: Text(
                      label.component,
                      style: const TextStyle(
                          color: _C.ink,
                          fontSize: 11,
                          fontWeight: FontWeight.w700),
                    ),
                  ),
                ),
            ],
          ),
        ),
      );

  Widget _bubbleButton(Size size) {
    final dot = switch (_link) {
      _Link.ok => _C.green,
      _Link.unreachable => _C.red,
      _Link.unpaired || _Link.unknown => _C.muted,
    };
    final picking = _mode == _Mode.picking;
    return Semantics(
      button: true,
      label: picking ? 'Stop picking' : 'tapnote: pick a widget',
      child: GestureDetector(
        onTap: _togglePick,
        onLongPress: _openPairing,
        onPanUpdate: (d) => _update(() {
          final current = _bubble ?? Offset(size.width - 64, size.height - 140);
          _bubble = current + d.delta;
        }),
        child: SizedBox(
          width: 48,
          height: 48,
          child: Stack(
            children: [
              Container(
                width: 44,
                height: 44,
                margin: const EdgeInsets.all(2),
                decoration: BoxDecoration(
                  color: picking ? _C.text : _C.accent,
                  borderRadius: BorderRadius.circular(14),
                  boxShadow: const [
                    BoxShadow(color: _C.accentDark, offset: Offset(0, 3)),
                    BoxShadow(
                        color: Color(0x66000000),
                        blurRadius: 12,
                        offset: Offset(0, 6)),
                  ],
                ),
                child: Center(
                  child: Text(
                    picking ? '×' : 'T',
                    style: const TextStyle(
                        color: _C.ink,
                        fontSize: 20,
                        fontWeight: FontWeight.w800,
                        height: 1),
                  ),
                ),
              ),
              Positioned(
                right: 2,
                top: 2,
                child: Container(
                  width: 11,
                  height: 11,
                  decoration: BoxDecoration(
                    color: dot,
                    shape: BoxShape.circle,
                    border: Border.all(color: _C.panel, width: 2),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _pill(String text) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        decoration: BoxDecoration(
          color: _C.panel,
          border: Border.all(color: _C.line2),
          borderRadius: BorderRadius.circular(99),
          boxShadow: const [
            BoxShadow(color: Color(0x66000000), blurRadius: 16)
          ],
        ),
        child: Text(text,
            style: const TextStyle(
                color: _C.text, fontSize: 13, decoration: TextDecoration.none)),
      );

  Widget _panel(BuildContext context, Widget child) {
    final insets = MediaQuery.viewInsetsOf(context).bottom;
    final padding = MediaQuery.paddingOf(context);
    return Positioned(
      left: 0,
      right: 0,
      bottom: insets > 0 ? insets : padding.bottom,
      child: SafeArea(
        top: false,
        bottom: false,
        child: Center(
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxWidth: 520,
              maxHeight: (MediaQuery.sizeOf(context).height -
                      insets -
                      padding.top -
                      24)
                  .clamp(200, 720),
            ),
            child: Material(
              color: _C.panel,
              elevation: 12,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(14),
                side: const BorderSide(color: _C.line2),
              ),
              clipBehavior: Clip.antiAlias,
              child: SingleChildScrollView(
                  padding: const EdgeInsets.all(16), child: child),
            ),
          ),
        ),
      ),
    );
  }

  InputDecoration _field(String hint) => InputDecoration(
        hintText: hint,
        hintStyle: const TextStyle(color: _C.muted),
        isDense: true,
        filled: true,
        fillColor: _C.panel2,
        border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(8),
            borderSide: const BorderSide(color: _C.line)),
        enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(8),
            borderSide: const BorderSide(color: _C.line)),
        focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(8),
            borderSide: const BorderSide(color: _C.accent)),
      );

  Widget _composer() {
    final picked = _picked!;
    final loc = picked.location;
    final where = loc == null
        ? null
        : '${_project?.short(loc.file) ?? loc.file}:${loc.line}';
    final pages = _flow.pages;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          children: [
            Flexible(
              child: Text(
                '<${picked.component}>',
                style: const TextStyle(
                    color: _C.accent,
                    fontWeight: FontWeight.w700,
                    fontFamily: 'monospace'),
                overflow: TextOverflow.ellipsis,
              ),
            ),
            const SizedBox(width: 8),
            if (where != null)
              Expanded(
                child: Text(where,
                    style: _C.mono,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.right),
              ),
          ],
        ),
        if (loc == null)
          const Padding(
            padding: EdgeInsets.only(top: 4),
            child: Text(
              'No source line: run a debug build with widget creation tracking (the default).',
              style: TextStyle(color: _C.muted, fontSize: 12),
            ),
          ),
        if (_shot != null)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(8),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 110),
                child: Image.memory(_shot!,
                    fit: BoxFit.contain, alignment: Alignment.centerLeft),
              ),
            ),
          ),
        const SizedBox(height: 12),
        TextField(
          controller: _note,
          focusNode: _noteFocus,
          minLines: 3,
          maxLines: 8,
          maxLength: 4000,
          style: const TextStyle(color: _C.text, fontSize: 14),
          decoration:
              _field('What should happen here?').copyWith(counterText: ''),
        ),
        if (pages.isNotEmpty) ...[
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                  child: _pageMenu(
                      'Page', _page, (v) => _update(() => _page = v))),
              const SizedBox(width: 8),
              Expanded(
                  child: _pageMenu('Connect to page', _linkTo,
                      (v) => _update(() => _linkTo = v))),
            ],
          ),
        ],
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Text(_error!,
                style: const TextStyle(color: _C.red, fontSize: 13)),
          ),
        const SizedBox(height: 14),
        Wrap(
          alignment: WrapAlignment.end,
          spacing: 8,
          runSpacing: 8,
          children: [
            TextButton(
                onPressed: _sending ? null : _cancel,
                child: const Text('Cancel')),
            OutlinedButton(
              onPressed: _sending ? null : () => _send(next: true),
              style: OutlinedButton.styleFrom(
                  foregroundColor: _C.text,
                  side: const BorderSide(color: _C.line2)),
              child: const Text('Send now'),
            ),
            FilledButton(
              onPressed: _sending ? null : () => _send(next: false),
              style: FilledButton.styleFrom(
                  backgroundColor: _C.accent, foregroundColor: _C.ink),
              child: const Text('Add to queue'),
            ),
          ],
        ),
      ],
    );
  }

  Widget _pageMenu(
      String label, String? value, ValueChanged<String?> onChanged) {
    return DropdownButtonFormField<String?>(
      initialValue: _flow.byId(value) == null ? null : value,
      isExpanded: true,
      decoration: _field(label).copyWith(
          labelText: label, labelStyle: const TextStyle(color: _C.muted)),
      dropdownColor: _C.panel2,
      items: [
        const DropdownMenuItem<String?>(
            value: null, child: Text('—', style: TextStyle(color: _C.muted))),
        for (final page in _flow.pages)
          DropdownMenuItem<String?>(
              value: page.id,
              child: Text(page.name, overflow: TextOverflow.ellipsis)),
      ],
      onChanged: onChanged,
    );
  }

  Widget _pairer() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        const Text('Pair with tapnote',
            style: TextStyle(
                color: _C.text, fontSize: 16, fontWeight: FontWeight.w700)),
        const SizedBox(height: 6),
        const Text.rich(
          TextSpan(
            style: TextStyle(color: _C.muted, fontSize: 13, height: 1.4),
            children: [
              TextSpan(text: 'On your computer, run '),
              TextSpan(
                  text: 'tapnote pair',
                  style: TextStyle(color: _C.text, fontFamily: 'monospace')),
              TextSpan(
                  text:
                      ' in the project and type the code here. You only do this once per device.'),
            ],
          ),
        ),
        const SizedBox(height: 14),
        TextField(
          controller: _code,
          autofocus: true,
          keyboardType: TextInputType.number,
          maxLength: 7,
          style: const TextStyle(
              color: _C.text,
              fontSize: 22,
              letterSpacing: 6,
              fontFamily: 'monospace'),
          decoration: _field('123 456')
              .copyWith(counterText: '', labelText: 'Pairing code'),
          onSubmitted: (_) => _pair(),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _addressField,
          keyboardType: TextInputType.url,
          style: const TextStyle(
              color: _C.text, fontFamily: 'monospace', fontSize: 13),
          decoration:
              _field('127.0.0.1:4711').copyWith(labelText: 'tapnote address'),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _name,
          style: const TextStyle(color: _C.text, fontSize: 13),
          decoration:
              _field('My phone').copyWith(labelText: 'Name of this device'),
        ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Text(_error!,
                style: const TextStyle(color: _C.red, fontSize: 13)),
          ),
        const SizedBox(height: 14),
        Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            TextButton(
                onPressed: _sending ? null : _cancel,
                child: const Text('Cancel')),
            const SizedBox(width: 8),
            FilledButton(
              onPressed: _sending ? null : _pair,
              style: FilledButton.styleFrom(
                  backgroundColor: _C.accent, foregroundColor: _C.ink),
              child: const Text('Pair'),
            ),
          ],
        ),
      ],
    );
  }
}

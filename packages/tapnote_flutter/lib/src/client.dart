import 'dart:convert';

import 'flow.dart';
import 'transport.dart';
import 'transport_io.dart' if (dart.library.js_interop) 'transport_web.dart'
    as transport;

/// An error answer from the daemon, or no answer at all ([status] 0).
class TapnoteException implements Exception {
  const TapnoteException(this.status, this.code, this.message);
  final int status;
  final String code;
  final String message;

  /// The device key is unknown or was revoked: pair again.
  bool get needsPairing => status == 401;
  bool get unreachable => status == 0;

  @override
  String toString() => message;
}

/// Where the daemon is, as the developer types it: `127.0.0.1:4711`, `10.0.2.2:4711` or `192.168.1.20:4711`.
class TapnoteAddress {
  const TapnoteAddress(this.host, this.port);
  final String host;
  final int port;

  static const defaultPort = 4711;

  /// Parses `host`, `host:port` or `http://host:port/`. Returns null when it is not an address.
  static TapnoteAddress? tryParse(String text) {
    var value = text
        .trim()
        .replaceFirst(RegExp(r'^https?://', caseSensitive: false), '');
    value = value.replaceFirst(RegExp(r'/.*$'), '');
    if (value.isEmpty) return null;
    final match =
        RegExp(r'^([A-Za-z0-9.\-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$')
            .firstMatch(value);
    if (match == null) return null;
    final port =
        match.group(2) == null ? defaultPort : int.parse(match.group(2)!);
    if (port < 1 || port > 65535) return null;
    return TapnoteAddress(match.group(1)!, port);
  }

  /// The Android emulator reaches the computer's 127.0.0.1 as 10.0.2.2 (Genymotion: 10.0.3.2).
  bool get isEmulatorAlias => host == '10.0.2.2' || host == '10.0.3.2';

  /// The daemon only answers requests addressed to itself, so the emulator says "127.0.0.1".
  String get hostHeader => isEmulatorAlias ? '127.0.0.1:$port' : '$host:$port';

  Uri uri(String path) => Uri(
      scheme: 'http',
      host: host.replaceAll(RegExp(r'[\[\]]'), ''),
      port: port,
      path: path);

  @override
  String toString() => '$host:$port';

  @override
  bool operator ==(Object other) =>
      other is TapnoteAddress && other.host == host && other.port == port;

  @override
  int get hashCode => Object.hash(host, port);
}

/// What the developer pointed at. The fields match the daemon's note target.
class TapnoteTarget {
  const TapnoteTarget(
      {this.page,
      this.component,
      this.file,
      this.line,
      this.column,
      this.selector,
      this.platform});
  final String? page;
  final String? component;
  final String? file;
  final int? line;
  final int? column;
  final String? selector;
  final String? platform;

  Map<String, Object?> toJson() => {
        if (page != null) 'page': page,
        if (component != null) 'component': component,
        if (file != null)
          'source': {
            'file': file,
            if (line != null && line! > 0) 'line': line,
            if (column != null && column! > 0) 'column': column,
          },
        if (selector != null) 'selector': selector,
        if (platform != null) 'platform': platform,
      };
}

/// Talks to the tapnote daemon with a paired device's key.
class TapnoteClient {
  TapnoteClient(this.address, {this.key, Transport? transport})
      : _send = transport ?? defaultTransport;

  final TapnoteAddress address;
  String? key;
  final Transport _send;

  Future<Map<String, Object?>> _request(String method, String path,
      [Object? body]) async {
    RawResponse res;
    try {
      res = await _send(
        method,
        address.uri(path),
        hostHeader: address.hostHeader,
        headers: {if (key != null) 'authorization': 'Bearer $key'},
        body: body == null ? null : jsonEncode(body),
      );
    } on TransportException catch (e) {
      throw TapnoteException(0, 'UNREACHABLE', e.message);
    }
    Map<String, Object?> data = const {};
    try {
      final decoded = jsonDecode(res.body);
      if (decoded is Map<String, Object?>) data = decoded;
    } on FormatException {
      // not JSON: handled below
    }
    if (res.status >= 400 || data.isEmpty) {
      final error = data['error'];
      final map = error is Map ? error : const {};
      throw TapnoteException(
        res.status,
        (map['code'] as String?) ?? 'HTTP_ERROR',
        (map['message'] as String?) ??
            'tapnote answered with HTTP ${res.status}.',
      );
    }
    return data;
  }

  /// True when a tapnote daemon answers at [address].
  Future<bool> isRunning() async {
    try {
      return (await _request('GET', '/api/health'))['name'] == 'tapnote';
    } on TapnoteException {
      return false;
    }
  }

  /// Trades a pairing code from `tapnote pair` for a device key, and keeps it in [key].
  Future<String> pair(
      {required String code, required String name, String? platform}) async {
    final data = await _request('POST', '/api/pair', {
      'code': code,
      'name': name,
      if (platform != null) 'platform': platform,
    });
    return key = data['key']! as String;
  }

  /// Checks the key. Returns the project name.
  Future<String> project() async =>
      (await _request('GET', '/api/device'))['project'] as String? ?? '';

  Future<TapnoteFlow> flow() async =>
      TapnoteFlow.fromJson((await _request('GET', '/api/flow'))['flow']);

  /// Adds a note. [next] puts it at the front of the queue. Returns the note's number.
  Future<int> addNote({
    required String text,
    TapnoteTarget? target,
    String? linkTo,
    bool next = false,
    String? screenshot,
  }) async {
    final data = await _request('POST', '/api/notes', {
      'text': text,
      if (target != null) 'target': target.toJson(),
      if (linkTo != null) 'linkTo': linkTo,
      'priority': next ? 'next' : 'normal',
      if (screenshot != null) 'screenshot': screenshot,
    });
    return ((data['note'] as Map?)?['id'] as num?)?.toInt() ?? 0;
  }

  /// Reports a move from one screen to another, so the flow can record the link.
  Future<void> visit(
      {required String from, required String to, String? trigger}) async {
    await _request('POST', '/api/flow/visit', {
      'from': from,
      'to': to,
      if (trigger != null && trigger.isNotEmpty) 'trigger': trigger,
    });
  }
}

/// The default transport (dart:io, or a stub on the web).
const Transport defaultTransport = transport.send;

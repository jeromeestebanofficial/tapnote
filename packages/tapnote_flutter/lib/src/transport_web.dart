import 'transport.dart';

/// Flutter web apps run in the browser: use the web adapter (`@tapnote/web`) there.
Future<RawResponse> send(
  String method,
  Uri uri, {
  required String hostHeader,
  Map<String, String> headers = const {},
  String? body,
}) async =>
    throw const TransportException(
        'tapnote_flutter does not run on the web. Use @tapnote/web.');

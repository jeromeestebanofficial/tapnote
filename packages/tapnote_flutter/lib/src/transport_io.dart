import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'transport.dart';

final HttpClient _http = HttpClient()
  ..connectionTimeout = const Duration(seconds: 3)
  ..findProxy = (_) =>
      'DIRECT'; // the daemon is on this machine or the LAN, never behind a proxy

Future<RawResponse> send(
  String method,
  Uri uri, {
  required String hostHeader,
  Map<String, String> headers = const {},
  String? body,
}) async {
  try {
    final request = await _http.openUrl(method, uri);
    request.headers.set(HttpHeaders.hostHeader, hostHeader);
    headers.forEach(request.headers.set);
    if (body != null) {
      request.headers.contentType = ContentType.json;
      request.add(utf8.encode(body));
    }
    final response = await request.close().timeout(const Duration(seconds: 20));
    final text = await response.transform(utf8.decoder).join();
    return RawResponse(response.statusCode, text);
  } on SocketException catch (e) {
    throw TransportException(
        'Could not reach tapnote at ${uri.host}:${uri.port} (${e.osError?.message ?? e.message}).');
  } on TimeoutException {
    throw TransportException(
        'tapnote at ${uri.host}:${uri.port} did not answer.');
  } on HttpException catch (e) {
    throw TransportException('Could not talk to tapnote: ${e.message}');
  }
}

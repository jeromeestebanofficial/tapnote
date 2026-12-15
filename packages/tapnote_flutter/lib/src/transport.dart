/// A plain HTTP response from the daemon.
class RawResponse {
  const RawResponse(this.status, this.body);
  final int status;
  final String body;
}

/// Sent when the daemon could not be reached at all.
class TransportException implements Exception {
  const TransportException(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Sends one request. [hostHeader] is sent as the `Host` header.
typedef Transport = Future<RawResponse> Function(
  String method,
  Uri uri, {
  required String hostHeader,
  Map<String, String> headers,
  String? body,
});

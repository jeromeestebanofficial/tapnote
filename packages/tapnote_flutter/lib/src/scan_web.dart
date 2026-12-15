import 'dart:js_interop';
import 'package:web/web.dart' as web;

const _local = {'localhost', '127.0.0.1', '[::1]'};
bool get requested =>
    _local.contains(web.window.location.hostname) &&
    !identical(web.window.parent, web.window) &&
    Uri.base.queryParameters['tapnote-flow-scan'] == '1';

void Function() listen(int port, List<String> routes,
    Future<Map<String, Object>> Function(String) capture) {
  final parent = web.window.parent!;
  var busy = false;
  Future<void> receive(web.MessageEvent e) async {
    if (!identical(e.source, parent) ||
        !_local.any((h) => e.origin == 'http://$h:$port')) {
      return;
    }
    final data = e.data.dartify();
    if (data is! Map ||
        data['type'] != 'tapnote:scan' ||
        data['id'] is! String) {
      return;
    }
    final route = data['route'];
    void reply(Map<String, Object> result) {
      parent.postMessage(
          {'type': 'tapnote:scan-result', 'id': data['id'], ...result}.jsify(),
          e.origin.toJS);
    }

    if (route == null) {
      reply({'routes': routes});
      return;
    }
    if (busy || route is! String || !routes.contains(route)) return;
    busy = true;
    try {
      reply(await capture(route));
    } catch (_) {
      reply({'error': 'Preview unavailable'});
    } finally {
      busy = false;
    }
  }

  final listener = ((web.MessageEvent e) {
    receive(e);
  }).toJS;
  web.window.addEventListener('message', listener);
  return () => web.window.removeEventListener('message', listener);
}

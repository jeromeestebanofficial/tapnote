import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:tapnote_flutter/tapnote_flutter.dart';

void main() {
  group('TapnoteAddress', () {
    test('parses what the developer types', () {
      expect(TapnoteAddress.tryParse('127.0.0.1:4799').toString(),
          '127.0.0.1:4799');
      expect(TapnoteAddress.tryParse('http://192.168.1.20:4711/').toString(),
          '192.168.1.20:4711');
      expect(TapnoteAddress.tryParse('localhost')?.port, 4711);
      expect(TapnoteAddress.tryParse(''), isNull);
      expect(TapnoteAddress.tryParse('a b'), isNull);
      expect(TapnoteAddress.tryParse('host:99999'), isNull);
    });

    test(
        'tells the daemon it is addressed as localhost from the Android emulator',
        () {
      expect(
          const TapnoteAddress('10.0.2.2', 4711).hostHeader, '127.0.0.1:4711');
      expect(const TapnoteAddress('192.168.1.20', 4711).hostHeader,
          '192.168.1.20:4711');
    });
  });

  group('TapnoteFlow', () {
    final flow = TapnoteFlow.fromJson({
      'version': 1,
      'pages': [
        {
          'id': 'order',
          'name': 'Order',
          'route': '/order/:id',
          'source': 'lib/screens/order.dart'
        },
        {'id': 'new-order', 'name': 'New order', 'route': '/order/new'},
        {'id': 'home', 'name': 'Home', 'route': '/', 'source': 'lib/home.dart'},
      ],
      'links': [],
    });

    test('matches routes like the daemon, static parts first', () {
      expect(flow.pageForPath('/order/42?x=1')?.id, 'order');
      expect(flow.pageForPath('/order/new')?.id, 'new-order');
      expect(flow.pageForPath('/')?.id, 'home');
      expect(flow.pageForPath('/nope'), isNull);
    });

    test('finds the page from the files of the widgets around the picked one',
        () {
      expect(
          flow.pageForFiles(
              ['lib/widgets/button.dart', 'lib/screens/order.dart'])?.id,
          'order');
      expect(flow.pageForFiles([r'C:\app\lib\home.dart'])?.id, 'home');
      expect(flow.pageForFiles(['lib/other.dart']), isNull);
    });
  });

  group('TapnoteClient', () {
    test('sends notes with the device key and the right Host header', () async {
      final sent = <Map<String, Object?>>[];
      Future<RawResponse> fake(String method, Uri uri,
          {required String hostHeader,
          Map<String, String> headers = const {},
          String? body}) async {
        sent.add({
          'method': method,
          'uri': uri.toString(),
          'host': hostHeader,
          'headers': headers,
          'body': body
        });
        return const RawResponse(201, '{"note":{"id":7}}');
      }

      final client = TapnoteClient(const TapnoteAddress('10.0.2.2', 4799),
          key: 'tnd_k', transport: fake);
      final id = await client.addNote(
        text: 'Make it green',
        next: true,
        target: const TapnoteTarget(
            component: 'PayButton',
            file: 'C:/app/lib/pay.dart',
            line: 12,
            column: 5),
      );
      expect(id, 7);
      expect(sent.single['uri'], 'http://10.0.2.2:4799/api/notes');
      expect(sent.single['host'], '127.0.0.1:4799');
      expect((sent.single['headers']! as Map)['authorization'], 'Bearer tnd_k');
      final body =
          jsonDecode(sent.single['body']! as String) as Map<String, Object?>;
      expect(body['priority'], 'next');
      expect(body['target'], {
        'component': 'PayButton',
        'source': {'file': 'C:/app/lib/pay.dart', 'line': 12, 'column': 5},
      });
    });

    test('reports errors, a revoked key and an unreachable daemon', () async {
      Future<RawResponse> revoked(String m, Uri u,
              {required String hostHeader,
              Map<String, String> headers = const {},
              String? body}) async =>
          const RawResponse(401,
              '{"error":{"code":"UNAUTHORIZED","message":"Unknown device key."}}');
      final e1 = await TapnoteClient(const TapnoteAddress('127.0.0.1', 1),
              transport: revoked)
          .flow()
          .then<Object?>((_) => null, onError: (Object e) => e);
      expect(
          e1,
          isA<TapnoteException>()
              .having((e) => e.needsPairing, 'needsPairing', true));

      Future<RawResponse> down(String m, Uri u,
              {required String hostHeader,
              Map<String, String> headers = const {},
              String? body}) async =>
          throw const TransportException('refused');
      final client =
          TapnoteClient(const TapnoteAddress('127.0.0.1', 1), transport: down);
      expect(await client.isRunning(), isFalse);
      final e2 = await client
          .flow()
          .then<Object?>((_) => null, onError: (Object e) => e);
      expect(
          e2,
          isA<TapnoteException>()
              .having((e) => e.unreachable, 'unreachable', true));
    });
  });
}

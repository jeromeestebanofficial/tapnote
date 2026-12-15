// ignore_for_file: deprecated_member_use
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:tapnote_flutter/tapnote_flutter.dart';

/// A fake daemon: one open pairing code, one device key, and the notes it got.
class FakeDaemon {
  final notes = <Map<String, Object?>>[];
  String code = '123456';
  String? key;
  final flow = {
    'version': 1,
    'pages': [
      {'id': 'checkout', 'name': 'Checkout', 'route': '/checkout'},
      {'id': 'done', 'name': 'Done', 'route': '/done'},
    ],
    'links': [],
  };

  Future<RawResponse> call(String method, Uri uri,
      {required String hostHeader,
      Map<String, String> headers = const {},
      String? body}) async {
    final auth = headers['authorization'];
    final ok = key != null && auth == 'Bearer $key';
    final json = body == null
        ? const <String, Object?>{}
        : jsonDecode(body) as Map<String, Object?>;
    switch ('$method ${uri.path}') {
      case 'GET /api/health':
        return const RawResponse(
            200, '{"ok":true,"name":"tapnote","version":"test"}');
      case 'POST /api/pair':
        if (json['code'] != code) {
          return const RawResponse(403,
              '{"error":{"code":"FORBIDDEN","message":"Wrong pairing code."}}');
        }
        key = 'tnd_0000000a_${'1' * 48}';
        return RawResponse(
            201,
            jsonEncode({
              'key': key,
              'device': {'id': '0000000a', 'name': json['name']}
            }));
      case 'GET /api/device' when ok:
        return const RawResponse(200, '{"project":"demo"}');
      case 'GET /api/flow' when ok:
        return RawResponse(200, jsonEncode({'flow': flow}));
      case 'POST /api/notes' when ok:
        notes.add(json);
        return RawResponse(
            201,
            jsonEncode({
              'note': {'id': notes.length}
            }));
    }
    return const RawResponse(401,
        '{"error":{"code":"UNAUTHORIZED","message":"Missing or wrong tapnote token."}}');
  }
}

class PayScreen extends StatelessWidget {
  const PayScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
        body: Center(
            child:
                ElevatedButton(onPressed: () {}, child: const Text('Pay now'))),
      );
}

Widget app(FakeDaemon daemon) => MaterialApp(
      builder: (context, child) =>
          Tapnote(transport: daemon.call, child: child!),
      initialRoute: '/checkout',
      routes: {'/checkout': (_) => const PayScreen()},
    );

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  testWidgets(
      'pairs, then sends a note about the tapped widget with its source line',
      (tester) async {
    final daemon = FakeDaemon();
    await tester.pumpWidget(app(daemon));
    await tester.pumpAndSettle();

    // Not paired yet: the bubble opens the pairing panel.
    await tester.tap(find.text('T'));
    await tester.pumpAndSettle();
    expect(find.text('Pair with tapnote'), findsOneWidget);
    await tester.enterText(
        find.widgetWithText(TextField, 'Pairing code'), '999 999');
    await tester.tap(find.widgetWithText(FilledButton, 'Pair'));
    await tester.pumpAndSettle();
    expect(find.text('Wrong pairing code.'), findsOneWidget);
    await tester.enterText(
        find.widgetWithText(TextField, 'Pairing code'), '123 456');
    await tester.tap(find.widgetWithText(FilledButton, 'Pair'));
    await tester.pumpAndSettle();
    expect(daemon.key, isNotNull);
    expect((await SharedPreferences.getInstance()).getString('tapnote.key'),
        daemon.key);

    // Pick mode, then tap the button's label.
    await tester.tap(find.text('T'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Tap a widget'), findsOneWidget);
    await tester.tapAt(tester.getCenter(find.text('Pay now')));
    await tester.pumpAndSettle();
    expect(find.text('What should happen here?'), findsOneWidget);
    expect(find.text('<Text>'), findsOneWidget);
    expect(find.textContaining('tapnote_test.dart:'), findsOneWidget);

    await tester.enterText(
        find.widgetWithText(TextField, 'What should happen here?'),
        'Make it green');
    await tester.tap(find.widgetWithText(FilledButton, 'Add to queue'));
    await tester.pumpAndSettle();
    expect(daemon.notes, hasLength(1));
    final note = daemon.notes.single;
    expect(note['text'], 'Make it green');
    expect(note['priority'], 'normal');
    final target = note['target']! as Map<String, Object?>;
    expect(target['component'], 'Text');
    expect(target['page'], 'checkout'); // from the route name
    expect(target['platform'], startsWith('flutter-'));
    expect(target['selector'], contains('PayScreen'));
    final source = target['source']! as Map<String, Object?>;
    expect(source['file'], endsWith('test/tapnote_test.dart'));
    expect(source['line'], greaterThan(0));
    expect(find.textContaining('Note #1'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
  });

  testWidgets('keeps the key, and asks to pair again when it was revoked',
      (tester) async {
    final daemon = FakeDaemon()..key = 'tnd_0000000a_${'1' * 48}';
    SharedPreferences.setMockInitialValues(
        {'tapnote.key': daemon.key!, 'tapnote.address': '127.0.0.1:4711'});
    await tester.pumpWidget(app(daemon));
    await tester.pumpAndSettle();
    await tester.tap(find.text('T'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Tap a widget'),
        findsOneWidget); // paired: straight to picking
    await tester.tapAt(tester.getCenter(find.text('Pay now')));
    await tester.pumpAndSettle();
    daemon.key = 'tnd_0000000b_${'2' * 48}'; // revoked
    await tester.enterText(
        find.widgetWithText(TextField, 'What should happen here?'), 'x');
    await tester.tap(find.widgetWithText(OutlinedButton, 'Send now'));
    await tester.pumpAndSettle();
    expect(find.textContaining('not paired any more'), findsOneWidget);
    expect((await SharedPreferences.getInstance()).getString('tapnote.key'),
        isNull);
  });

  testWidgets('does nothing when disabled (profile and release builds)',
      (tester) async {
    await tester.pumpWidget(MaterialApp(
      builder: (context, child) => Tapnote(enabled: false, child: child!),
      home: const PayScreen(),
    ));
    expect(find.text('T'), findsNothing);
    expect(find.text('Pay now'), findsOneWidget);
  });
}

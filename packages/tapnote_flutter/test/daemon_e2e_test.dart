// ignore_for_file: deprecated_member_use
// Runs against a real tapnote daemon, with the real HTTP transport. Skipped unless both are set:
//   TAPNOTE_E2E_ADDRESS=127.0.0.1:4799 TAPNOTE_E2E_CODE=<code from `tapnote pair`> flutter test test/daemon_e2e_test.dart
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:tapnote_flutter/tapnote_flutter.dart';

final _address = Platform.environment['TAPNOTE_E2E_ADDRESS'];
final _code = Platform.environment['TAPNOTE_E2E_CODE'];

/// Lets real network calls finish: they run outside the test's fake clock.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 20; i++) {
    await tester
        .runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
    await tester.pump();
  }
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('pairs with a real daemon and sends a note with a screenshot',
      (tester) async {
    HttpOverrides.global = null; // flutter_test blocks real HTTP by default
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(MaterialApp(
      builder: (context, child) => Tapnote(address: _address, child: child!),
      home: Scaffold(
          body: Center(
              child: FilledButton(
                  onPressed: () {}, child: const Text('Checkout')))),
    ));
    await settle(tester);

    await tester.tap(find.text('T'));
    await tester.pumpAndSettle();
    await tester.enterText(
        find.widgetWithText(TextField, 'Pairing code'), _code!);
    await tester.tap(find.widgetWithText(FilledButton, 'Pair'));
    await settle(tester);
    expect(find.text('Pair with tapnote'), findsNothing);

    await tester.tap(find.text('T'));
    await tester.pumpAndSettle();
    await tester.tapAt(tester.getCenter(find.text('Checkout')));
    await settle(tester);
    await tester.enterText(
        find.widgetWithText(TextField, 'What should happen here?'),
        'e2e: open the cart');
    await tester.tap(find.widgetWithText(FilledButton, 'Add to queue'));
    await settle(tester);
    expect(find.textContaining('added to the queue'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(
        seconds: 30)); // the toast and the HTTP client's idle timer
  }, skip: _address == null || _code == null);
}

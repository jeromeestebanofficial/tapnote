# tapnote_flutter

tapnote for Flutter apps. In a debug build, point at any widget in your running app, say what should change, and your AI coding agent (Claude Code, Codex) gets the note with the widget's **source file and line**, the page and a **screenshot**.

It does nothing in profile and release builds.

## Flutter web in Live app

Add the package as described in [Setup](#setup). For a debug web app using GoRouter, wrap the app with the inspector bridge. Pass the same router instance to both widgets.

```dart
final app = MaterialApp.router(routerConfig: router);
if (!kDebugMode || !kIsWeb) return app;
return TapnoteLive(
  package: 'my_app', // name in pubspec.yaml
  sourceRoot: 'lib', // relative to the folder containing .tapnote
  port: const int.fromEnvironment('TAPNOTE_PORT', defaultValue: 4711),
  router: router.routerDelegate,
  path: () => router.state.uri.path,
  child: app,
);
```

Import `kDebugMode` and `kIsWeb` from `package:flutter/foundation.dart`. Choose **Live app → Run project** to start the managed preview. For a manual launch, match the port to your daemon. Start Flutter with a fixed local address, for example `flutter run -d web-server --web-hostname=127.0.0.1 --web-port=51874`, plus any app-specific defines. Add that exact origin to the project's `allowedOrigins` and refresh the dashboard.

Open **Live app → Web**, load the Flutter address and wait for **Connected**. Use **Pick element** or right-click a widget. Check its Dart location and submit a note. **Record flow** captures transitions between routes in the project's flow. This bridge works only inside the local dashboard and supplies widget metadata without an automatic canvas screenshot. The standalone mobile setup below uses a separate pairing flow.

## Setup

1. In your project, set up tapnote and start it (see the [main README](https://github.com/jeromeestebanofficial/tapnote#readme)):

   ```bash
   tapnote init
   tapnote start --open
   ```

2. Add the local package to the existing `dependencies` in `pubspec.yaml`. Adjust the path relative to your app, then run `flutter pub get`.

   ```yaml
   dependencies:
     tapnote_flutter:
       path: ../tapnote/packages/tapnote_flutter
   ```

   It goes in `dependencies` because `lib/` imports it. Outside debug builds `Tapnote` only returns its child.

3. Wrap your app:

   ```dart
   import 'package:tapnote_flutter/tapnote_flutter.dart';

   MaterialApp(
     builder: (context, child) => Tapnote(child: child!),
     navigatorObservers: [TapnoteNavigatorObserver()], // optional: records moves between screens
     home: const HomeScreen(),
   )
   ```

   Already have a `builder`? Wrap its result: `builder: (c, child) => Tapnote(child: myBuilder(c, child))`.

4. Pair once per device. On your computer run `tapnote pair` (or click **Devices** in the Inbox), then tap the yellow bubble in the app and type the code.

## Use

- **Tap the bubble**, then tap a widget. Or **long-press with two fingers** anywhere. On a desktop, **Alt + Shift + T**, or **Alt + right-click** a widget.
- Write what should happen. **Add to queue** (Ctrl + Enter) or **Send now** (front of the queue).
- Drag the bubble out of the way. Long-press it to pair again or change the address.

The note gets the nearest widget created in your own code (not inside Flutter or a package), its `file:line:column`, a widget path such as `PayScreen > Column > ElevatedButton`, the page from `.tapnote/flow.json` (by route name, or by the page's `source` file) and a cropped screenshot.

## Where is tapnote?

| Running on | Address | |
|---|---|---|
| Windows, macOS or Linux desktop | `127.0.0.1:4711` | found by itself |
| iOS simulator | `127.0.0.1:4711` | found by itself |
| Android emulator | `10.0.2.2:4711` | found by itself |
| Android phone on USB | `127.0.0.1:4711` | run `tapnote android` (adb reverse) after plugging it in |
| Any phone on the same Wi-Fi | `192.168.x.x:4711` | start tapnote with `tapnote start --lan`; `tapnote pair` shows the address |

You can also set it with `Tapnote(address: '...')` or `--dart-define=TAPNOTE_ADDRESS=...`. The app remembers the last address that worked.

**LAN mode** sends notes over plain HTTP on your network. Only paired devices can use it, and a device key can only add notes and read the flow. Use it on networks you trust. `tapnote devices` lists paired devices; `tapnote devices --revoke <id>` removes one.

## Notes

- Source lines come from Flutter's widget creation tracking, which is on by default in debug builds (`flutter run`). With `--no-track-widget-creation` you get the widget path but no line.
- Flutter web apps can use `TapnoteLive` for picking and `TapnoteScan` from `package:tapnote_flutter/scan.dart` for an isolated debug gallery. Pass your pubspec package name and keep widget creation tracking enabled. Scan routes matches visible controls to their Dart callbacks. The optional `linkFor` override handles conditional destinations and takes precedence over detection.
- Moves between screens are recorded only for routes with names that start with `/` (named routes, go_router), and only right after a tap, like the web adapter.

## Development

```bash
flutter test                         # unit and widget tests
# against a real daemon (start one with `tapnote start --port 4799`, then `tapnote pair`):
TAPNOTE_E2E_ADDRESS=127.0.0.1:4799 TAPNOTE_E2E_CODE=123456 flutter test test/daemon_e2e_test.dart
```

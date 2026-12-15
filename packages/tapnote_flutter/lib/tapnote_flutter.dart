/// tapnote for Flutter apps.
///
/// ```dart
/// MaterialApp(
///   builder: (context, child) => Tapnote(child: child!),
///   home: const HomeScreen(),
/// )
/// ```
///
/// In a debug build, tap the yellow bubble (or long-press with two fingers, or press Alt+Shift+T
/// on a desktop) and then tap a widget to leave a note for your AI coding agent. In profile and
/// release builds `Tapnote` only returns its child.
library;

export 'src/client.dart'
    show TapnoteAddress, TapnoteClient, TapnoteException, TapnoteTarget;
export 'src/flow.dart' show TapnoteFlow, TapnotePage;
export 'src/live.dart' show TapnoteLive;
export 'src/navigator.dart' show TapnoteNavigatorObserver;
export 'src/tapnote.dart' show Tapnote;
export 'src/transport.dart' show RawResponse, Transport, TransportException;

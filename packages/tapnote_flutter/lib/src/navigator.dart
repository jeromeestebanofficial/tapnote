import 'package:flutter/widgets.dart';

/// Records moves between screens as links of the flow (Flow tab in the Inbox), with the tapped
/// label as trigger, like the web adapter. Add it to your app's navigator:
///
/// ```dart
/// MaterialApp(navigatorObservers: [TapnoteNavigatorObserver()], ...)
/// ```
///
/// Only routes with a name that starts with `/` (named routes, go_router) can be matched to pages.
/// Moves with no tap just before them (system back) are skipped. Does nothing in release builds.
class TapnoteNavigatorObserver extends NavigatorObserver {
  /// Set by the `Tapnote` widget: reports a visit to the daemon.
  static void Function(String from, String to)? onVisit;

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      _report(previousRoute, route);

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) =>
      _report(oldRoute, newRoute);

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      _report(route, previousRoute);

  void _report(Route<dynamic>? from, Route<dynamic>? to) {
    final a = from?.settings.name;
    final b = to?.settings.name;
    if (a == null ||
        b == null ||
        a == b ||
        !a.startsWith('/') ||
        !b.startsWith('/')) {
      return;
    }
    onVisit?.call(a, b);
  }
}

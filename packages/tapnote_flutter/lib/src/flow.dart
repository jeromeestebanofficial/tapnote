/// A page of `.tapnote/flow.json`.
class TapnotePage {
  const TapnotePage(
      {required this.id, required this.name, this.route, this.source});
  final String id;
  final String name;
  final String? route;
  final String? source;

  factory TapnotePage.fromJson(Map<String, Object?> json) => TapnotePage(
        id: json['id']! as String,
        name: (json['name'] as String?) ?? json['id']! as String,
        route: json['route'] as String?,
        source: json['source'] as String?,
      );
}

/// The pages of the project's flow, to tell which page a widget is on.
class TapnoteFlow {
  const TapnoteFlow(this.pages);
  final List<TapnotePage> pages;

  static const empty = TapnoteFlow([]);

  factory TapnoteFlow.fromJson(Object? json) {
    final pages = json is Map ? json['pages'] : null;
    if (pages is! List) return empty;
    return TapnoteFlow([
      for (final p in pages)
        if (p is Map<String, Object?> && p['id'] is String)
          TapnotePage.fromJson(p),
    ]);
  }

  /// The page whose route matches an address such as `/order/42?x=1`, like the daemon's
  /// `pageForPath`: a route without parameters wins over one with them.
  TapnotePage? pageForPath(String address) {
    var path = address.split(RegExp('[?#]')).first;
    if (path.isEmpty) path = '/';
    TapnotePage? best;
    var bestScore = -1;
    for (final page in pages) {
      final route = page.route;
      if (route == null) continue;
      final (re, score) = _routePattern(route);
      if (re.hasMatch(path) && score > bestScore) {
        best = page;
        bestScore = score;
      }
    }
    return best;
  }

  /// The page whose `source` file is one of [files] (nearest widget first), such as
  /// `lib/screens/home_screen.dart`. Works for apps that push screens without route names.
  TapnotePage? pageForFiles(Iterable<String> files) {
    for (final file in files) {
      final normalized = file.replaceAll(r'\', '/');
      for (final page in pages) {
        final source = page.source?.replaceAll(r'\', '/');
        if (source == null || source.isEmpty) continue;
        if (normalized == source || normalized.endsWith('/$source')) {
          return page;
        }
      }
    }
    return null;
  }

  TapnotePage? byId(String? id) {
    for (final page in pages) {
      if (page.id == id) return page;
    }
    return null;
  }
}

(RegExp, int) _routePattern(String route) {
  var score = 0;
  final body = StringBuffer();
  for (final part in route.split('/').where((p) => p.isNotEmpty)) {
    if (part.startsWith(':') && part.endsWith('*')) {
      body.write('(?:/.*)?');
    } else if (part.startsWith(':')) {
      score += 1;
      body.write('/[^/]+');
    } else {
      score += 10;
      body.write('/${RegExp.escape(part)}');
    }
  }
  return (RegExp('^$body/?\$', caseSensitive: false), score);
}

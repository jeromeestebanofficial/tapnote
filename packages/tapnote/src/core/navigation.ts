import type { z } from 'zod';
import type { ScanMap } from './flow.js';
import {
  dartSources,
  literalAt,
  mask,
  matchBracket,
  resolveNesting,
  scanDartRoutes,
  topLevel,
} from './scan.js';

type Input = z.infer<typeof ScanMap>;
type Widget = NonNullable<Input['captures'][number]['widgets']>[number];

function unique(map: Map<string, string>, key: string, value: string) {
  map.set(key, map.has(key) && map.get(key) !== value ? '' : value);
}

function source(text: string) {
  const code = mask(text, true);
  const lines = [0];
  for (const m of code.matchAll(/\n/g)) lines.push(m.index + 1);
  return { text, code, lines };
}

// Require the creation line and constructor type to agree. Columns disambiguate
// neighboring constructors on one line, including named constructors.
function constructorAt({ lines, code }: ReturnType<typeof source>, w: Widget) {
  const start = lines[w.line - 1];
  if (start === undefined) return;
  const row = code.slice(start, lines[w.line]);
  const hits = [...row.matchAll(/\b(_?[A-Z]\w*)(?:\.\w+)?(?:<[^()]*?>)?\s*\(/g)].filter(
    (m) => m[1] === w.name,
  );
  const hit = hits.length === 1 ? hits[0] : hits.find((m) => m.index === w.column - 1);
  if (!hit) return;
  const open = start + hit.index + hit[0].length - 1;
  const end = matchBracket(code, open);
  if (end < 0 || end - open > 30000) return;
  return { open, end };
}

export async function inferNavigation(root: string, input: Input) {
  if (!input.captures.some((c) => c.widgets?.length)) return 0;
  const files = new Map<string, ReturnType<typeof source> | null>();
  const named = new Map<string, string>(),
    redirects = new Map<string, string>(),
    screens = new Map<string, string>(),
    constants = new Map<string, string>();
  for (const [file, text] of await dartSources(root)) {
    const key = file.split('lib/').at(-1) ?? file;
    const src = source(text);
    files.set(key, files.has(key) ? null : src);
    const declarations = scanDartRoutes(text);
    for (const raw of declarations) {
      if (!raw.notPage || !raw.path?.startsWith('/')) continue;
      const arrow = /\bredirect\s*:\s*\([^)]*\)\s*=>\s*(?=['"])/.exec(src.code.slice(raw.start, raw.end));
      if (!arrow) continue;
      const to = literalAt(text, raw.start + arrow.index + arrow[0].length);
      if (to?.startsWith('/')) unique(redirects, raw.path, to);
    }
    for (const { raw, route } of resolveNesting(declarations)) {
      if (raw.name) unique(named, raw.name, route);
      if (raw.component) unique(screens, raw.component, route);
    }
    for (const m of src.code.matchAll(/\bconst\s+(?:String\s+)?(\w+)\s*=\s*(?=['"])/g)) {
      const value = literalAt(text, m.index + m[0].length);
      if (m[1] && value) unique(constants, m[1], value);
    }
  }

  function destination(
    src: ReturnType<typeof source>,
    start: number,
    end: number,
    follow = true,
  ): string | undefined {
    const body = src.code.slice(start, end);
    const calls = [
      ...body.matchAll(
        /(?:\.\s*(goNamed|pushNamed|replaceNamed|go|pushReplacementNamed|pushReplacement|push|replace)\s*\(|\bNavigator\.(pushNamed|pushReplacementNamed)\s*\(\s*\w+\s*,)\s*/g,
      ),
    ];
    if (calls.length === 1 && calls[0]) {
      const call = calls[0],
        at = start + call.index + call[0].length;
      const arg = src.code.slice(at, end);
      const value = /^(['"])\s*\1\s*[,)]/.test(arg)
        ? literalAt(src.text, at)
        : constants.get(/^(?:\w+\.)?(\w+)\s*[,)]/.exec(arg)?.[1] ?? '');
      if (value) {
        if ((call[1] ?? call[2])?.endsWith('Named'))
          return named.get(value) ?? (value.startsWith('/') ? value : undefined);
        // A whole interpolated path segment maps to a parameter, not a guessed ID.
        const path = value.split(/[?#]/)[0]?.replace(/\/\$(?:\{[\w.]+\}|\w+)(?=\/|$)/g, '/:value');
        if (path && /^\/(?!\/)[\w/.:*-]*$/.test(path)) return redirects.get(path) || path;
      }
    }
    if (calls.length > 1) return;
    const builder =
      /\bMaterialPageRoute(?:<\w+>)?\s*\(\s*builder:\s*\([^)]*\)\s*=>\s*(?:const\s+)?(\w+)\s*\(/.exec(body);
    if (builder?.[1]) return screens.get(builder[1]);
    if (!follow || calls.length) return;
    const helper =
      /^\s*(?:\([^)]*\)\s*=>\s*(?:await\s+)?)?(?:this\.)?([a-z_]\w*)\s*(?:\([^;{}]*\))?\s*$/.exec(body)?.[1];
    if (!helper) return;
    const defs = [
      ...src.code.matchAll(new RegExp(`\\b${helper}\\s*\\([^(){};]*\\)\\s*(?:async\\s*)?(?=\\{|=>)`, 'g')),
    ];
    const def = defs[0];
    if (!def || defs.length !== 1) return;
    const from = def.index + def[0].length;
    const to = src.code[from] === '{' ? matchBracket(src.code, from) : src.code.indexOf(';', from);
    if (to > from) return destination(src, from, to, false);
  }

  let count = 0;
  for (const page of input.captures) {
    const taken = [...page.links];
    for (const w of page.widgets ?? []) {
      if (page.links.length >= 100) break;
      const src = files.get(w.file);
      if (!src) continue;
      const range = constructorAt(src, w);
      if (!range) continue;
      const { open, end } = range;
      const top = topLevel(src.code, open + 1, end);
      const targets = new Set<string>();
      let label = '';
      for (const m of src.code
        .slice(open + 1, end)
        .matchAll(
          /\b(on[A-Z]\w*|action|callback|navigate|label|title|text|tooltip|semanticLabel|route|routeName|path|destination|href|to)\s*:\s*/g,
        )) {
        const index = open + 1 + m.index;
        if (!top(index)) continue;
        const at = index + m[0].length;
        let stop = at;
        while (stop < end && !(src.code[stop] === ',' && top(stop))) stop++;
        const key = m[1] ?? '';
        if (['label', 'title', 'text', 'tooltip', 'semanticLabel'].includes(key)) {
          const value = literalAt(src.text, at);
          if (value) label = value.split('$')[0]?.trim() || w.name;
          continue;
        }
        if (['route', 'routeName', 'path', 'destination', 'href', 'to'].includes(key)) {
          const path = literalAt(src.text, at);
          if (path && /^\/(?!\/)[\w/.-]*$/.test(path)) targets.add(redirects.get(path) || path);
          else if (path && key === 'routeName' && named.get(path)) targets.add(named.get(path) ?? '');
          continue;
        }
        const target = destination(src, at, stop);
        if (target) targets.add(target);
      }
      const route = [...targets][0];
      if (!route || targets.size !== 1 || route === page.route) continue;
      if (
        taken.some(
          (pin) => Math.abs(pin.anchor.x - w.anchor.x) < 0.005 && Math.abs(pin.anchor.y - w.anchor.y) < 0.008,
        )
      )
        continue;
      const pin = {
        route,
        anchor: w.anchor,
        inferred: true,
        label: (label.trim() || w.label.trim() || w.name).slice(0, 90),
      };
      page.links.push(pin);
      taken.push(pin);
      count++;
    }
  }
  return count;
}

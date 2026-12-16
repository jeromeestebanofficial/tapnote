import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import type { Flow, Page } from './schema.js';

/**
 * Route scanning: finds the pages of an app in its source code, without running it.
 * It reads the files as text (no parser), so it finds routes written as literals and
 * skips the rest. Supported: Next.js `app/` and `pages/`, React Router (JSX `<Route>` and
 * route objects, also Vue Router objects) and Flutter `go_router` (`GoRoute`).
 */

export type RouteKind = 'next-app' | 'next-pages' | 'react-router' | 'vue-router' | 'go_router';

export interface FoundRoute {
  /** `/orders/:id` style. */
  route: string;
  name: string;
  /** Project-relative, `/` separators, with `:line` when it points into a router file. */
  source: string;
  kind: RouteKind;
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.tapnote',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.dart_tool',
  '.turbo',
  '.vercel',
  'dist',
  'build',
  'out',
  'coverage',
  'android',
  'ios',
  'macos',
  'windows',
  'linux',
  '__tests__',
  '__mocks__',
]);
const SKIP_FILE = /\.(test|spec|stories|story)\.[^.]+$|\.d\.ts$/;
const JS_EXT = ['.tsx', '.jsx', '.ts', '.js', '.mjs', '.mts'];
const PAGE_EXT = [...JS_EXT, '.mdx', '.md'];
const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 1_000_000;

/* ------------------------------------------------------------ walking */

async function walk(root: string, dir: string, out: string[], skip: Set<string>): Promise<void> {
  if (out.length >= MAX_FILES) return;
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skip.has(entry.name) && !entry.name.startsWith('.')) await walk(root, full, out, skip);
    } else if (entry.isFile() && !SKIP_FILE.test(entry.name)) {
      out.push(full);
    }
  }
}

async function readText(file: string): Promise<string | undefined> {
  try {
    if ((await stat(file)).size > MAX_FILE_BYTES) return undefined;
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

const rel = (root: string, file: string) => relative(root, file).split(sep).join('/');

/** Only regular project files from the route walk, never paths supplied by a preview. */
export async function webSources(root: string) {
  const files: string[] = [];
  await walk(root, root, files, SKIP_DIRS);
  const sources = new Map<string, string>();
  let remaining = 16_000_000;
  for (const file of files) {
    if (!JS_EXT.includes(extname(file))) continue;
    const text = await readText(file);
    if (!text) continue;
    remaining -= text.length;
    if (remaining < 0) break;
    sources.set(rel(root, file), text);
  }
  return sources;
}

/* ------------------------------------------------------------- naming */

/** `OrderDetailsPage` → `Order details`. */
export function nameFromComponent(component: string): string | undefined {
  component = component.replace(/^_+/, '');
  const base = component.replace(/(Page|Screen|Route|View)$/, '') || component;
  const words = base
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (!words.length) return undefined;
  const text = words.join(' ').toLowerCase();
  return text[0]?.toUpperCase() + text.slice(1);
}

/** `/orders/:id` → `Orders id`, `/` → `Home`. */
export function nameFromRoute(route: string): string {
  const words = route
    .split('/')
    .map((s) => s.replace(/^:/, '').replace(/\*$/, ''))
    .filter(Boolean)
    .flatMap((s) => s.split(/[-_]+/));
  if (!words.length) return 'Home';
  const text = words.join(' ').toLowerCase();
  return text[0]?.toUpperCase() + text.slice(1);
}

export function joinRoute(parent: string, child: string): string {
  const path = child.startsWith('/') ? child : `${parent.replace(/\/+$/, '')}/${child}`;
  const clean = `/${path.split('/').filter(Boolean).join('/')}`;
  return clean;
}

/* ------------------------------------------------------- text masking */

/**
 * Replaces the inside of strings and comments with spaces, so brackets can be matched
 * on the result. Quote characters stay, positions stay. A single-line string ends at a
 * newline, so a stray apostrophe (JSX text such as `Don't`) only spoils one line.
 */
export function mask(text: string, dart = false): string {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (dart && (text.startsWith("'''", i) || text.startsWith('"""', i))) {
      const quote = text.slice(i, i + 3);
      const end = text.indexOf(quote, i + 3);
      const stop = end === -1 ? text.length : end + 3;
      blank(i + 3, stop - 3);
      i = stop;
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\') j++;
        else if (text[j] === '\n' && c !== '`') break;
        j++;
      }
      blank(i + 1, Math.min(j, text.length));
      i = j + 1;
    } else {
      i++;
    }
  }
  return out.join('');
}

const OPEN = '([{';
const CLOSE = ')]}';

/** Index of the bracket that closes the one at `start`, or -1. */
export function matchBracket(masked: string, start: number): number {
  let depth = 0;
  for (let i = start; i < masked.length; i++) {
    const c = masked[i] as string;
    if (OPEN.includes(c)) depth++;
    else if (CLOSE.includes(c) && --depth === 0) return i;
  }
  return -1;
}

/** Positions in `[from, to)` that are at bracket depth 0 (not inside nested brackets). */
export function topLevel(masked: string, from: number, to: number): (i: number) => boolean {
  const depthAt = new Int32Array(to - from);
  let depth = 0;
  for (let i = from; i < to; i++) {
    const c = masked[i] as string;
    if (CLOSE.includes(c)) depth--;
    depthAt[i - from] = depth;
    if (OPEN.includes(c)) depth++;
  }
  return (i) => i >= from && i < to && depthAt[i - from] === 0;
}

/** Reads a string literal starting at `at` (after spaces), from the original text. */
export function literalAt(text: string, at: number): string | undefined {
  const m = /^\s*(?:r)?(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/.exec(text.slice(at, at + 400));
  if (!m || (m[1] === '`' && m[2]?.includes('${'))) return undefined;
  return m[2];
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Finds `key:` at the top level of `[from, to)` and returns the index right after the colon. */
function findKey(masked: string, key: string, from: number, to: number, top: (i: number) => boolean) {
  const re = new RegExp(`(?<![\\w$.])${key}\\s*:`, 'g');
  re.lastIndex = from;
  for (let m = re.exec(masked); m && m.index < to; m = re.exec(masked)) {
    if (top(m.index)) return m.index + m[0].length;
  }
  return -1;
}

/* ------------------------------------------------------------ routes */

interface RawRoute {
  start: number;
  end: number;
  path?: string;
  index?: boolean;
  component?: string;
  name?: string;
  /** Only passes nesting through, such as a go_router route that only redirects. */
  notPage?: boolean;
}

/** Turns raw (possibly nested) routes into full routes; pathless ones only pass nesting through. */
export function resolveNesting(raws: RawRoute[]): { raw: RawRoute; route: string; leaf: boolean }[] {
  const sorted = [...raws].sort((a, b) => a.start - b.start);
  const result: { raw: RawRoute; route: string; leaf: boolean }[] = [];
  const full = new Map<RawRoute, string>();
  for (const raw of sorted) {
    const parent = sorted
      .filter((p) => p !== raw && p.start < raw.start && p.end >= raw.end)
      .sort((a, b) => b.start - a.start)[0];
    const base = parent ? (full.get(parent) ?? '/') : '/';
    const route = raw.path !== undefined ? joinRoute(base, raw.path) : base;
    full.set(raw, route);
    if ((raw.path === undefined && !raw.index) || raw.notPage) continue;
    const leaf = !sorted.some((c) => c !== raw && c.start > raw.start && c.end <= raw.end);
    result.push({ raw, route, leaf });
  }
  return result;
}

/** Resolves `import Foo from './pages/Foo'` (or `{ Foo }`, or `lazy(() => import(...))`) to a file. */
function importedFile(text: string, file: string, component: string): string | undefined {
  const esc = component.replace(/[$]/g, '\\$');
  const patterns = [
    new RegExp(`import\\s+${esc}\\s*(?:,\\s*\\{[^}]*\\})?\\s*from\\s*['"]([^'"]+)['"]`),
    new RegExp(`import\\s*\\{[^}]*\\b${esc}\\b[^}]*\\}\\s*from\\s*['"]([^'"]+)['"]`),
    new RegExp(`\\b${esc}\\s*=\\s*(?:React\\.)?lazy\\(\\s*\\(\\)\\s*=>\\s*import\\(\\s*['"]([^'"]+)['"]`),
  ];
  for (const re of patterns) {
    const spec = re.exec(text)?.[1];
    if (!spec?.startsWith('.')) continue;
    const base = resolve(dirname(file), spec);
    const candidates = [
      base,
      ...JS_EXT.map((e) => base + e),
      ...JS_EXT.map((e) => join(base, `index${e}`)),
      ...JS_EXT.map((e) => base.replace(/\.js$/, e)),
    ];
    for (const c of candidates) {
      if (extname(c) && existsSync(c)) return c;
    }
  }
  return undefined;
}

const ROUTER_IMPORT =
  /from\s+['"](react-router|react-router-dom|@remix-run\/react|vue-router)['"]|createBrowserRouter|createHashRouter|createMemoryRouter|createRouter\s*\(/;

/** Routes in one JS/TS file: JSX `<Route>` elements and `{ path: ... }` route objects. */
export function scanJsRoutes(text: string): RawRoute[] {
  if (!ROUTER_IMPORT.test(text)) return [];
  const masked = mask(text);
  const raws: RawRoute[] = [];

  // JSX <Route ...> ... </Route>
  const stack: RawRoute[] = [];
  const tagRe = /<(\/?)Route\b(?!s)/g;
  for (let m = tagRe.exec(masked); m; m = tagRe.exec(masked)) {
    if (m[1]) {
      const open = stack.pop();
      if (open) open.end = m.index;
      continue;
    }
    // find the end of the opening tag, skipping {...}
    let depth = 0;
    let end = -1;
    for (let i = m.index + m[0].length; i < masked.length; i++) {
      const c = masked[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) {
        end = i;
        break;
      }
    }
    if (end === -1) break;
    const attrs = masked.slice(m.index, end);
    const top = topLevel(masked, m.index, end);
    const raw: RawRoute = { start: m.index, end };
    const pathAttr = /\bpath\s*=\s*\{?/g;
    for (let a = pathAttr.exec(attrs); a; a = pathAttr.exec(attrs)) {
      const at = m.index + a.index;
      if (!top(at)) continue;
      raw.path = literalAt(text, at + a[0].length);
      break;
    }
    const indexAttr = /(?<![\w-])index(?![\w-])(\s*=\s*\{\s*false\s*\})?/g;
    for (let a = indexAttr.exec(attrs); a; a = indexAttr.exec(attrs)) {
      if (top(m.index + a.index)) {
        raw.index = !a[1];
        break;
      }
    }
    raw.component =
      /\belement\s*=\s*\{\s*<\s*([A-Z][\w$]*)/.exec(text.slice(m.index, end))?.[1] ??
      /\b[Cc]omponent\s*=\s*\{\s*([A-Z][\w$]*)/.exec(text.slice(m.index, end))?.[1];
    if (masked[end - 1] === '/') raw.end = end;
    else stack.push(raw);
    raws.push(raw);
  }
  for (const open of stack) open.end = masked.length;

  // Route objects: { path: '...', element: <X />, children: [...] }, directly inside an array
  const inArray = new Set<number>();
  const open: string[] = [];
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i] as string;
    if (OPEN.includes(c)) {
      if (c === '{' && open.at(-1) === '[') inArray.add(i);
      open.push(c);
    } else if (CLOSE.includes(c)) open.pop();
  }
  const objRe = /\{/g;
  for (let m = objRe.exec(masked); m; m = objRe.exec(masked)) {
    if (!inArray.has(m.index)) continue;
    const end = matchBracket(masked, m.index);
    if (end === -1) continue;
    const top = topLevel(masked, m.index + 1, end);
    const pathAt = findKey(masked, 'path', m.index + 1, end, top);
    const indexAt = findKey(masked, 'index', m.index + 1, end, top);
    const isIndex = indexAt !== -1 && /^\s*true\b/.test(masked.slice(indexAt));
    if (pathAt === -1 && !isIndex) continue; // pathless layouts only pass nesting through
    const path = pathAt === -1 ? undefined : literalAt(text, pathAt);
    if (pathAt !== -1 && path === undefined) continue;
    const raw: RawRoute = { start: m.index, end, path, index: isIndex };
    const elAt = findKey(masked, 'element', m.index + 1, end, top);
    if (elAt !== -1) raw.component = /^\s*<\s*([A-Z][\w$]*)/.exec(text.slice(elAt, elAt + 200))?.[1];
    const compAt = findKey(masked, '[Cc]omponent', m.index + 1, end, top);
    if (!raw.component && compAt !== -1)
      raw.component = /^\s*([A-Z][\w$]*)/.exec(text.slice(compAt, compAt + 200))?.[1];
    const nameAt = findKey(masked, 'name', m.index + 1, end, top);
    if (nameAt !== -1) raw.name = literalAt(text, nameAt);
    raws.push(raw);
  }
  return raws;
}

const DART_WRAPPERS =
  /^_?(MaterialPage|CupertinoPage|CustomTransitionPage|NoTransitionPage|Page|Builder|LayoutBuilder|Consumer|ProviderScope|BlocProvider|MultiBlocProvider|ChangeNotifierProvider|MultiProvider|Provider|GoRouterState|BuildContext|ValueKey|Key|UniqueKey|Uri|String|Text)$/;

/** The widget a builder makes: a `...Screen`/`Page`/`View` if there is one, else the first non-wrapper. */
function dartWidget(body: string): string | undefined {
  const ctors = [...body.matchAll(/(?<![\w$.])(_?[A-Z]\w*)\s*(?:\.\w+)?\s*(?:<[^<>()]*>)?\s*\(/g)]
    .map((c) => c[1] as string)
    .filter((c) => !DART_WRAPPERS.test(c));
  return ctors.find((c) => /(Screen|Page|View)$/.test(c)) ?? ctors[0];
}

/**
 * `GoRoute(path: '/x', builder: ...)`, and in go_router files any other constructor call with a
 * literal `path: '/x'` and a `builder` or `pageBuilder` (apps often keep their pages in a list of
 * their own objects and turn them into GoRoutes in a loop).
 */
export function scanDartRoutes(text: string): RawRoute[] {
  if (!/\bGoRoute\b|go_router/.test(text)) return [];
  const masked = mask(text, true);
  const raws: RawRoute[] = [];
  const re = /(?<![\w$.])(_?[A-Z]\w*)\s*(?:\.\w+)?\s*\(/g;
  for (let m = re.exec(masked); m; m = re.exec(masked)) {
    const isGoRoute = m[1] === 'GoRoute';
    const open = m.index + m[0].length - 1;
    const end = matchBracket(masked, open);
    if (end === -1) continue;
    const top = topLevel(masked, open + 1, end);
    const pathAt = findKey(masked, 'path', open + 1, end, top);
    const path = pathAt === -1 ? undefined : literalAt(text, pathAt);
    if (path === undefined) continue;
    let builder = -1;
    for (const key of ['builder', 'pageBuilder']) {
      builder = findKey(masked, key, open + 1, end, top);
      if (builder !== -1) break;
    }
    if (!isGoRoute && (builder === -1 || !path.startsWith('/'))) continue;
    const raw: RawRoute = { start: m.index, end, path };
    const nameAt = findKey(masked, 'name', open + 1, end, top);
    if (nameAt !== -1) raw.name = literalAt(text, nameAt);
    if (builder !== -1) {
      let stop = builder;
      while (stop < end && !(masked[stop] === ',' && top(stop))) stop++;
      raw.component = dartWidget(masked.slice(builder, stop));
    } else if (findKey(masked, 'redirect', open + 1, end, top) !== -1) {
      raw.notPage = true; // only sends the user elsewhere
    }
    raws.push(raw);
  }
  return raws;
}

/* ------------------------------------------------------------- Next.js */

function nextSegment(segment: string): string | null | undefined {
  // undefined: drop the segment (route group); null: the folder is not routable
  if (/^\(.*\)$/.test(segment)) return /^\(\.+\)/.test(segment) ? null : undefined;
  if (segment.startsWith('@') || segment.startsWith('_')) return null;
  const optCatch = /^\[\[\.\.\.(.+)\]\]$/.exec(segment);
  if (optCatch) return `:${optCatch[1]}*`;
  const catchAll = /^\[\.\.\.(.+)\]$/.exec(segment);
  if (catchAll) return `:${catchAll[1]}*`;
  const param = /^\[(.+)\]$/.exec(segment);
  if (param) return `:${param[1]}`;
  return segment;
}

export function nextAppRoute(relToApp: string): string | undefined {
  const parts = relToApp.split('/');
  const file = parts.pop() ?? '';
  if (!/^page\.(tsx|jsx|ts|js|mdx|md)$/.test(file)) return undefined;
  const segments: string[] = [];
  for (const part of parts) {
    const s = nextSegment(part);
    if (s === null) return undefined;
    if (s !== undefined) segments.push(s);
  }
  return `/${segments.join('/')}`;
}

export function nextPagesRoute(relToPages: string): string | undefined {
  if (!PAGE_EXT.includes(extname(relToPages))) return undefined;
  const parts = relToPages.replace(/\.[^.]+$/, '').split('/');
  if (parts[0] === 'api' || parts.some((p) => p.startsWith('_'))) return undefined;
  if (parts.at(-1) === 'index') parts.pop();
  const segments: string[] = [];
  for (const part of parts) {
    const s = nextSegment(part);
    if (s === null || s === undefined) return undefined;
    segments.push(s);
  }
  return `/${segments.join('/')}`;
}

/** The default exported component name, if it is a named function or class. */
function defaultExportName(text: string): string | undefined {
  return /export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Z][\w$]*)/.exec(text)?.[1];
}

/* ---------------------------------------------------------------- scan */

async function readPackageDeps(root: string): Promise<Set<string>> {
  const text = await readText(join(root, 'package.json'));
  if (!text) return new Set();
  try {
    const pkg = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
    return new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  } catch {
    return new Set();
  }
}

/** Only read files found by the project walk, never paths supplied by a frame. */
export async function dartSources(root: string) {
  const files: string[] = [];
  await walk(root, root, files, SKIP_DIRS);
  const sources = new Map<string, string>();
  for (const file of files) {
    const path = rel(root, file);
    if (!/(^|\/)lib\/.*\.dart$/.test(path) || /\.(g|freezed)\.dart$/.test(path)) continue;
    const text = await readText(file);
    if (text) sources.set(path, text);
  }
  return sources;
}

/** Scans the project at `root` and returns the routes it finds, one per route. */
export async function scanRoutes(root: string): Promise<FoundRoute[]> {
  root = resolve(root);
  const files: string[] = [];
  await walk(root, root, files, SKIP_DIRS);
  const found: (FoundRoute & { leaf: boolean })[] = [];
  const deps = await readPackageDeps(root);
  const isNext =
    deps.has('next') || ['js', 'mjs', 'ts', 'cjs'].some((e) => existsSync(join(root, `next.config.${e}`)));

  let dartClasses: Map<string, string> | undefined;
  const dartClass = async (name: string) => {
    if (!dartClasses) {
      dartClasses = new Map();
      for (const f of files) {
        if (extname(f) !== '.dart') continue;
        for (const c of ((await readText(f)) ?? '').matchAll(
          /^\s*(?:abstract\s+)?class\s+(_?[A-Z]\w*)\s+extends\b/gm,
        )) {
          if (!dartClasses.has(c[1] as string)) dartClasses.set(c[1] as string, f);
        }
      }
    }
    return dartClasses.get(name);
  };

  for (const file of files) {
    const path = rel(root, file);
    const ext = extname(file);

    if (isNext) {
      const app = /^(?:src\/)?app\/(.+)$/.exec(path);
      const pages = /^(?:src\/)?pages\/(.+)$/.exec(path);
      const route = app
        ? nextAppRoute(app[1] as string)
        : pages
          ? nextPagesRoute(pages[1] as string)
          : undefined;
      if (route !== undefined) {
        const text = (await readText(file)) ?? '';
        const component = defaultExportName(text);
        found.push({
          route,
          name: (component && nameFromComponent(component)) || nameFromRoute(route),
          source: path,
          kind: app ? 'next-app' : 'next-pages',
          leaf: true,
        });
        continue;
      }
    }

    if (ext === '.dart' || JS_EXT.includes(ext)) {
      const text = await readText(file);
      if (!text) continue;
      const dart = ext === '.dart';
      const raws = dart ? scanDartRoutes(text) : scanJsRoutes(text);
      if (!raws.length) continue;
      const kind: RouteKind = dart
        ? 'go_router'
        : /from\s+['"]vue-router['"]/.test(text)
          ? 'vue-router'
          : 'react-router';
      for (const { raw, route, leaf } of resolveNesting(raws)) {
        if (route.includes('*') && !/:[\w$]+\*$/.test(route)) continue; // catch-all "not found" routes
        const target = raw.component
          ? dart
            ? await dartClass(raw.component)
            : importedFile(text, file, raw.component)
          : undefined;
        found.push({
          route,
          name:
            (raw.component && nameFromComponent(raw.component)) ||
            (raw.name && nameFromComponent(raw.name.replace(/^./, (c) => c.toUpperCase()))) ||
            nameFromRoute(route),
          source: target ? rel(root, target) : `${path}:${lineOf(text, raw.start)}`,
          kind,
          leaf,
        });
      }
    }
  }

  // one entry per route; prefer leaves (an index route over its layout)
  const byRoute = new Map<string, FoundRoute & { leaf: boolean }>();
  for (const f of found) {
    const key = routeKey(f.route);
    const have = byRoute.get(key);
    if (!have || (!have.leaf && f.leaf)) byRoute.set(key, f);
  }
  return [...byRoute.values()]
    .map(({ leaf: _leaf, ...f }) => f)
    .sort((a, b) => a.route.localeCompare(b.route));
}

/** Route with parameter names removed, so `/o/:id` and `/o/:orderId` match. */
export function routeKey(route: string): string {
  return `/${route
    .split('/')
    .filter(Boolean)
    .map((s) => (s.startsWith(':') ? (s.endsWith('*') ? ':*' : ':') : s.toLowerCase()))
    .join('/')}`;
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'page'
  );
}

/**
 * Adds the found routes that are not in the flow yet (matched by route) as pages with
 * status `found`. Existing pages are never changed. Returns the new flow and the pages added.
 */
export function addFoundPages(flow: Flow, found: FoundRoute[]): { flow: Flow; added: Page[] } {
  const known = new Set(flow.pages.filter((p) => p.route).map((p) => routeKey(p.route as string)));
  const ids = new Set(flow.pages.map((p) => p.id));
  const added: Page[] = [];
  for (const f of found) {
    const key = routeKey(f.route);
    if (known.has(key)) continue;
    known.add(key);
    const base = f.route === '/' ? 'home' : slug(f.route);
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    added.push({ id, name: f.name, route: f.route, source: f.source, status: 'found' });
  }
  return { flow: added.length ? { ...flow, pages: [...flow.pages, ...added] } : flow, added };
}

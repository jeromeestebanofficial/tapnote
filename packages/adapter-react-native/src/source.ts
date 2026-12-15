/**
 * Finding the source of what the developer tapped, from React's fiber tree.
 *
 * React 18 (React Native up to 0.77) puts `_debugSource` (file, line, column) on fibers in dev.
 * React 19 removed it and keeps `_debugStack` instead: an Error made where the element was
 * created. Its frames point into the JavaScript bundle, so they are mapped back to files with
 * Metro's `/symbolicate` endpoint, the way React Native's own inspector does it.
 */

/** The parts of a React fiber this file reads. Fibers are React internals: read with care. */
export interface Fiber {
  memoizedProps?: { accessibilityLabel?: unknown; testID?: unknown };
  type?: unknown;
  return?: Fiber | null;
  _debugSource?: { fileName?: string; lineNumber?: number; columnNumber?: number } | null;
  _debugStack?: { stack?: string } | null;
}

export interface SourceLocation {
  file: string;
  line?: number;
  column?: number;
}

export interface Described {
  /** The component created at `source`, such as `PayButton`. */
  component?: string;
  source?: SourceLocation;
  /** Component path, outer to inner, such as `PayScreen > Card > PayButton`. */
  selector?: string;
  /** Files of the app's own code around the element, nearest first (to find the page). */
  files: string[];
}

/** A stack frame as Metro's `/symbolicate` takes and returns it. Columns are 0-based. */
export interface StackFrame {
  file: string;
  lineNumber: number;
  column: number;
  methodName: string;
}

export type Symbolicate = (frames: StackFrame[]) => Promise<StackFrame[]>;

const MAX_DEPTH = 80;
const MAX_CANDIDATES = 10;
const SELECTOR_PARTS = 6;

export function componentName(type: unknown): string | undefined {
  if (typeof type === 'string') return type;
  if (typeof type === 'function') {
    const t = type as { displayName?: unknown; name?: unknown };
    return str(t.displayName) ?? str(t.name);
  }
  if (type && typeof type === 'object') {
    const t = type as { displayName?: unknown; render?: unknown; type?: unknown };
    return str(t.displayName) ?? componentName(t.render) ?? componentName(t.type);
  }
  return undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** False for files inside node_modules or React Native itself. */
export function isAppFile(file: string): boolean {
  const f = file.replaceAll('\\', '/');
  return !/(^|\/)node_modules\//.test(f) && !/^https?:/.test(f) && !f.startsWith('[');
}

function isComposite(fiber: Fiber): boolean {
  return typeof fiber.type === 'function' || (typeof fiber.type === 'object' && fiber.type !== null);
}

/**
 * Describes the element whose fiber is `fiber` (the view the developer tapped): the nearest
 * element written in the app's own code, its file and line, and a component path.
 */
export async function describeFiber(
  fiber: Fiber | null | undefined,
  symbolicate?: Symbolicate,
): Promise<Described> {
  const chain: Fiber[] = [];
  for (let f = fiber; f && chain.length < MAX_DEPTH; f = f.return) chain.push(f);

  const names: string[] = [];
  for (const f of chain) {
    if (!isComposite(f)) continue;
    const name = componentName(f.type);
    if (name && names[names.length - 1] !== name) names.push(name);
    if (names.length >= SELECTOR_PARTS) break;
  }
  const out: Described = { files: [] };
  if (names.length > 0) out.selector = names.reverse().join(' > ');

  const located: { fiber: Fiber; source: SourceLocation }[] = [];
  for (const f of chain) {
    const s = f._debugSource;
    if (s?.fileName) {
      located.push({
        fiber: f,
        source: {
          file: s.fileName,
          ...(s.lineNumber ? { line: s.lineNumber } : {}),
          ...(s.columnNumber ? { column: s.columnNumber } : {}),
        },
      });
    }
  }
  if (located.length === 0 && symbolicate) located.push(...(await fromDebugStacks(chain, symbolicate)));

  for (const { fiber: f, source } of located) {
    if (!isAppFile(source.file)) continue;
    if (!out.source) {
      out.source = source;
      const name = componentName(f.type);
      if (name) out.component = name;
    }
    if (!out.files.includes(source.file)) out.files.push(source.file);
  }
  return out;
}

/** React 19: the creation site of each element, mapped back to files through Metro. */
async function fromDebugStacks(
  chain: Fiber[],
  symbolicate: Symbolicate,
): Promise<{ fiber: Fiber; source: SourceLocation }[]> {
  const candidates: { fiber: Fiber; frames: StackFrame[] }[] = [];
  for (const f of chain) {
    const stack = f._debugStack?.stack;
    if (typeof stack !== 'string') continue;
    // The first frames are React's jsx() itself; the creation site follows.
    const frames = parseStack(stack).slice(0, 3);
    if (frames.length > 0) candidates.push({ fiber: f, frames });
    if (candidates.length >= MAX_CANDIDATES) break;
  }
  if (candidates.length === 0) return [];
  let mapped: StackFrame[];
  try {
    mapped = await symbolicate(candidates.flatMap((c) => c.frames));
  } catch {
    return [];
  }
  const out: { fiber: Fiber; source: SourceLocation }[] = [];
  let i = 0;
  for (const c of candidates) {
    const frames = mapped.slice(i, i + c.frames.length);
    i += c.frames.length;
    const site = frames.find((fr) => !isReactRuntime(fr.file));
    if (!site?.file) continue;
    out.push({
      fiber: c.fiber,
      source: {
        file: site.file,
        ...(site.lineNumber > 0 ? { line: site.lineNumber } : {}),
        ...(site.column >= 0 ? { column: site.column + 1 } : {}),
      },
    });
  }
  return out;
}

function isReactRuntime(file: string): boolean {
  return /(^|[\\/])node_modules[\\/]react[\\/]/.test(file);
}

/**
 * Parses a JavaScript stack (Hermes and V8 `at name (url:line:col)`, JSC `name@url:line:col`).
 * Columns in the result are 0-based, as Metro wants them.
 */
export function parseStack(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const raw of stack.split('\n')) {
    const line = raw.trim();
    let methodName = '';
    let location: string;
    const v8 = /^at (?:(.+?) \()?(.+?)\)?$/.exec(line);
    const jsc = /^(?:(.*)@)?(\S+:\d+:\d+)$/.exec(line);
    if (v8?.[2]) {
      methodName = v8[1] ?? '';
      location = v8[2];
    } else if (jsc?.[2]) {
      methodName = jsc[1] ?? '';
      location = jsc[2];
    } else {
      continue;
    }
    location = location.replace(/^address at /, '');
    const m = /^(.*):(\d+):(\d+)$/.exec(location);
    if (!m?.[1]) continue;
    frames.push({ methodName, file: m[1], lineNumber: Number(m[2]), column: Number(m[3]) - 1 });
  }
  return frames;
}

/** Symbolicates with the Metro dev server at `devServerUrl` (such as `http://10.0.2.2:8081/`). */
export function metroSymbolicate(devServerUrl: string, fetchImpl: typeof fetch = fetch): Symbolicate {
  const url = `${devServerUrl.replace(/\/?$/, '/')}symbolicate`;
  return async (frames) => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stack: frames }),
    });
    if (!res.ok) throw new Error(`Metro answered with HTTP ${res.status}`);
    const data = (await res.json()) as { stack?: StackFrame[] };
    if (!Array.isArray(data.stack) || data.stack.length !== frames.length) {
      throw new Error('Metro sent an unexpected answer');
    }
    return data.stack;
  };
}

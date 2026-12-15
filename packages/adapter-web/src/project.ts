import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const DEFAULT_PORT = 4711;

/** Walks up from `start` to the nearest folder set up with `tapnote init`. */
export function findTapnoteRoot(start: string = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.tapnote', 'config.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Port of the running daemon (from `.tapnote/runtime.json`), else the configured port. */
export function daemonPort(root: string): number {
  const runtime = readJson(join(root, '.tapnote', 'runtime.json'));
  if (typeof runtime?.port === 'number') return runtime.port;
  const config = readJson(join(root, '.tapnote', 'config.json'));
  return typeof config?.port === 'number' ? config.port : DEFAULT_PORT;
}

/** Address of the overlay script. The daemon hands it only to pages whose origin is allowed. */
export function overlayUrl(root: string): string {
  return `http://127.0.0.1:${daemonPort(root)}/tapnote.js`;
}

/** The `<script>` tag that loads the overlay. `crossorigin` makes the browser send the page's origin. */
export function overlayTag(root: string): string {
  return `<script src="${overlayUrl(root)}" crossorigin="anonymous" async></script>`;
}

/**
 * Adds dev server origins to `allowedOrigins` in `.tapnote/config.json`, so the daemon accepts the
 * overlay's requests. A running daemon picks them up without a restart. Returns the origins added.
 */
export function allowOrigins(root: string, origins: string[]): string[] {
  const file = join(root, '.tapnote', 'config.json');
  const config = readJson(file);
  if (!config) return [];
  const current = Array.isArray(config.allowedOrigins) ? (config.allowedOrigins as string[]) : [];
  const added = [...new Set(origins.map((o) => o.replace(/\/+$/, '')))].filter((o) => !current.includes(o));
  if (added.length === 0) return [];
  config.allowedOrigins = [...current, ...added];
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return added;
}

/** `http://localhost:5173` and `http://127.0.0.1:5173` for a dev server on that port. */
export function localOrigins(port: number, https = false): string[] {
  const scheme = https ? 'https' : 'http';
  return [`${scheme}://localhost:${port}`, `${scheme}://127.0.0.1:${port}`];
}

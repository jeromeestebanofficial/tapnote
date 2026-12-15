import type { SourceLocation } from './schema.js';

/** Parses `src/App.tsx`, `src/App.tsx:12` or `src/App.tsx:12:5`. Windows drive letters are kept. */
export function parseSource(value: string): SourceLocation {
  const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(value.trim());
  const file = match?.[1] ?? value.trim();
  const location: SourceLocation = { file };
  if (match?.[2]) location.line = Number(match[2]);
  if (match?.[3]) location.column = Number(match[3]);
  return location;
}

export function formatSource(source: SourceLocation): string {
  let text = source.file;
  if (source.line) text += `:${source.line}`;
  if (source.line && source.column) text += `:${source.column}`;
  return text;
}

/**
 * Makes a source file relative to the project, with `/` separators, when it is inside it.
 * Adapters such as Flutter report absolute paths or `file:///C:/...` URIs from the machine that built the app.
 */
export function projectRelative(root: string, file: string): string {
  let path = file;
  if (/^file:\/\//i.test(path)) {
    try {
      path = decodeURIComponent(new URL(path).pathname).replace(/^\/([A-Za-z]:)/, '$1');
    } catch {
      return file;
    }
  }
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const base = `${norm(root)}/`;
  const full = norm(path);
  const windows = /^[A-Za-z]:\//.test(base);
  const inside = windows ? full.toLowerCase().startsWith(base.toLowerCase()) : full.startsWith(base);
  return inside ? full.slice(base.length) : file;
}

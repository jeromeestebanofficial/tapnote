/** String limits use UTF-16 code units, matching the daemon's Zod validators. */
export const MAX_QUESTION = 4000;
export const MAX_SUMMARY = 2000;
export const MAX_FILES = 1000;
export const MAX_PATH = 1000;
export const OUTPUT_LIMIT = 64_000;

export function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

export function tail(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(-limit).replace(/^[\uDC00-\uDFFF]/, '');
}

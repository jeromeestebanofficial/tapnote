import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

/** The package version, read from package.json so it is never out of date. */
export const VERSION: string = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version;

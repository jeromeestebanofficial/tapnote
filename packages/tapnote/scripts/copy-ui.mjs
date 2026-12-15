// Copies the web UI (plain HTML, not compiled by tsc) next to the compiled code.
import { cpSync } from 'node:fs';

cpSync(new URL('../src/ui', import.meta.url), new URL('../dist/ui', import.meta.url), { recursive: true });

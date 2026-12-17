import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { TAPNOTE } from './command.js';
import { TapnoteError } from './errors.js';

export const TAPNOTE_DIR = '.tapnote';

export interface TapnotePaths {
  /** The project folder that contains `.tapnote/`. */
  root: string;
  dir: string;
  notesDir: string;
  shotsDir: string;
  /** Page redesign mockups written by the coding agent, one folder per note. */
  proposalsDir: string;
  config: string;
  flow: string;
  /** Written by the running daemon: port, pid and access token. Never committed. */
  runtime: string;
  /** Paired devices (hashed keys). Never committed. */
  devices: string;
  gitignore: string;
}

export function tapnotePaths(root: string): TapnotePaths {
  const dir = join(resolve(root), TAPNOTE_DIR);
  return {
    root: resolve(root),
    dir,
    notesDir: join(dir, 'notes'),
    shotsDir: join(dir, 'shots'),
    proposalsDir: join(dir, 'proposals'),
    config: join(dir, 'config.json'),
    flow: join(dir, 'flow.json'),
    runtime: join(dir, 'runtime.json'),
    devices: join(dir, 'devices.json'),
    gitignore: join(dir, '.gitignore'),
  };
}

/** Walks up from `start` to the nearest folder that has been set up with `tapnote init`. */
export function findProjectRoot(start: string = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, TAPNOTE_DIR, 'config.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function requireProjectRoot(start: string = process.cwd()): string {
  const root = findProjectRoot(start);
  if (!root) {
    throw new TapnoteError(
      'NOT_INITIALIZED',
      `No ${TAPNOTE_DIR} folder found in ${resolve(start)} or any parent folder. Run \`${TAPNOTE} init\` in your project first.`,
    );
  }
  return root;
}

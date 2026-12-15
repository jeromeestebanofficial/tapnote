import { createHash } from 'node:crypto';
import { realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJson } from './fs.js';

// "Run the project when tapnote starts" executes the project's dev script, so the choice lives in
// the user's profile, keyed by the project's real path. It is never read from .tapnote/config.json:
// a cloned repository must not be able to opt its reader into running its scripts.

async function settingFile(root: string, home: string): Promise<string> {
  const key = createHash('sha256')
    .update(await realpath(root))
    .digest('hex');
  return join(home, '.tapnote', 'autorun', `${key}.json`);
}

/** Whether `tapnote start` should launch the project and open Live App for this folder. */
export async function readAutorun(root: string, home = homedir()): Promise<boolean> {
  const saved = (await readJson(await settingFile(root, home)).catch(() => undefined)) as
    | { enabled?: unknown }
    | undefined;
  return saved?.enabled === true;
}

export async function setAutorun(root: string, enabled: boolean, home = homedir()): Promise<void> {
  const file = await settingFile(root, home);
  if (enabled) await writeJson(file, { enabled: true });
  else await rm(file, { force: true });
}

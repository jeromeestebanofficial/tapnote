import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initProject } from '../src/init/init.js';

export interface TempProject {
  root: string;
  cleanup: () => Promise<void>;
}

/** A fresh project folder with `tapnote init` already run. */
export async function tempProject(options: { init?: boolean } = {}): Promise<TempProject> {
  const root = await mkdtemp(join(tmpdir(), 'tapnote-test-'));
  if (options.init ?? true) await initProject(root);
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

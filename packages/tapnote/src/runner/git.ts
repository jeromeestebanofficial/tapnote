import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Fingerprint of every changed file in the working tree, or `null` outside a git repository. */
export type WorkingTree = Map<string, string>;

export async function snapshotWorkingTree(root: string): Promise<WorkingTree | null> {
  let stdout: string;
  try {
    ({ stdout } = await exec('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
      cwd: root,
      maxBuffer: 32 * 1024 * 1024,
    }));
  } catch {
    return null;
  }
  const entries = stdout.split('\0');
  const files: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || entry.length < 4) continue;
    const code = entry.slice(0, 2);
    files.push(entry.slice(3));
    if (code.includes('R') || code.includes('C')) i++; // the next entry is the old path
  }
  const tree: WorkingTree = new Map();
  await Promise.all(
    files
      .filter((f) => !f.startsWith('.tapnote/'))
      .map(async (file) => {
        try {
          const info = await stat(join(root, file));
          tree.set(file, `${info.size}:${info.mtimeMs}`);
        } catch {
          tree.set(file, 'deleted');
        }
      }),
  );
  return tree;
}

/** Files that changed between two snapshots, including files that were already dirty before. */
export function changedBetween(before: WorkingTree | null, after: WorkingTree | null): string[] {
  if (!before || !after) return [];
  const changed = new Set<string>();
  for (const [file, print] of after) if (before.get(file) !== print) changed.add(file);
  for (const file of before.keys()) if (!after.has(file)) changed.add(file);
  return [...changed].sort();
}

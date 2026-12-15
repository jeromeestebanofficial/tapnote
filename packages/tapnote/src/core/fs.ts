import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Windows (and folders synced by OneDrive or Dropbox) can briefly lock a file that is being replaced.
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Writes a file so that readers never see a half-written version. */
export async function writeFileAtomic(file: string, data: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, data, 'utf8');
  } catch (error) {
    // A full disk can leave a partial file on every retry.
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 6 || !RETRYABLE.has(code)) {
        await rm(tmp, { force: true });
        throw error;
      }
      await delay(15 * 2 ** attempt);
    }
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Returns `undefined` when the file does not exist. Throws on invalid JSON. */
export async function readJson(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return JSON.parse(text) as unknown;
}

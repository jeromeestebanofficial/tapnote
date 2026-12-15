import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareNextPicker } from '../src/daemon/next-picker.js';
import { type TempProject, tempProject } from './helpers.js';

describe('Next.js client picker setup', () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await tempProject();
  });
  afterEach(async () => {
    await project.cleanup();
  });
  it.each(['app', 'pages', 'src/app', 'src/pages'])('creates a removable dev hook for %s', async (route) => {
    await mkdir(join(project.root, route), { recursive: true });
    const file = join(project.root, route, '..', 'instrumentation-client.js');
    const cleanup = prepareNextPicker(project.root);
    const source = await readFile(file, 'utf8');
    expect(source).toContain("process.env.NODE_ENV === 'development'");
    expect(source).toContain("script.crossOrigin = 'anonymous'");
    expect(source).not.toContain('token');
    cleanup?.();
    expect(existsSync(file)).toBe(false);
  });
  it('leaves user instrumentation alone even when the router lives elsewhere', async () => {
    await mkdir(join(project.root, 'src/app'), { recursive: true });
    const file = join(project.root, 'instrumentation-client.ts');
    await writeFile(file, '// analytics');
    expect(prepareNextPicker(project.root)).toBeUndefined();
    expect(await readFile(file, 'utf8')).toBe('// analytics');
    expect(existsSync(join(project.root, 'src/instrumentation-client.js'))).toBe(false);
  });
  it('recovers a stale loader but preserves edits made during a run', async () => {
    await mkdir(join(project.root, 'app'));
    prepareNextPicker(project.root);
    const cleanup = prepareNextPicker(project.root);
    expect(cleanup).toBeDefined();
    const file = join(project.root, 'instrumentation-client.js');
    await writeFile(file, '// local edit');
    cleanup?.();
    expect(await readFile(file, 'utf8')).toBe('// local edit');
  });
});

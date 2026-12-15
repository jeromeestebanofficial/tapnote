import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAutorun, setAutorun } from '../src/core/autorun.js';
import { type TempProject, tempProject } from './helpers.js';

describe('autorun setting', () => {
  let home: string;
  let project: TempProject;
  let other: TempProject;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'tapnote-home-'));
    project = await tempProject();
    other = await tempProject();
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    await project.cleanup();
    await other.cleanup();
  });

  it('is off until turned on, and only for that project', async () => {
    expect(await readAutorun(project.root, home)).toBe(false);
    await setAutorun(project.root, true, home);
    expect(await readAutorun(project.root, home)).toBe(true);
    expect(await readAutorun(other.root, home)).toBe(false);
  });

  it('turning it off removes the saved setting', async () => {
    await setAutorun(project.root, true, home);
    await setAutorun(project.root, false, home);
    expect(await readAutorun(project.root, home)).toBe(false);
    expect(await readdir(join(home, '.tapnote', 'autorun'))).toEqual([]);
  });

  it('lives in the user profile, so project config cannot turn it on', async () => {
    await writeFile(join(project.root, '.tapnote', 'autorun.json'), '{"enabled":true}');
    expect(await readAutorun(project.root, home)).toBe(false);
  });

  it('treats a damaged setting file as off', async () => {
    await setAutorun(project.root, true, home);
    const dir = join(home, '.tapnote', 'autorun');
    const [file] = await readdir(dir);
    await writeFile(join(dir, file as string), 'not json');
    expect(await readAutorun(project.root, home)).toBe(false);
  });
});

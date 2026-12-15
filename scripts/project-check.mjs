// Run after pnpm build with Flutter on PATH. This never edits a developer's app.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { ProjectRunner } from '../packages/tapnote/dist/daemon/project.js';

const dir = await mkdtemp(join(tmpdir(), 'tapnote-flutter-'));
let editing = false;
const project = new ProjectRunner(dir, randomBytes(32).toString('hex'), () => editing);
async function until(predicate, seconds = 120) {
  for (let i = 0; i < seconds * 4; i++) {
    const status = project.status();
    if (predicate(status)) return;
    assert.equal(status.error, '');
    await wait(250);
  }
  assert.fail(JSON.stringify(project.status()));
}
try {
  await mkdir(join(dir, 'lib'));
  await writeFile(
    join(dir, 'pubspec.yaml'),
    'name: test_tapnote\nenvironment:\n  sdk: ^3.8.0\ndependencies:\n  flutter:\n    sdk: flutter\n',
  );
  const file = join(dir, 'lib/main.dart');
  const change = (n) => writeFile(file, `void main() { print(${n}); }`);
  await change(1);
  assert.equal((await project.start([], 4712)).managed, true);
  await until((s) => s.revision === 1);
  assert.ok(project.temporary);
  project.setAuto(false);
  await change(2);
  await wait(1800);
  assert.equal(project.status().revision, 1);
  editing = true;
  project.setAuto(true);
  await change(3);
  await change(4);
  await wait(1800);
  assert.equal(project.status().state, 'ready');
  assert.equal(project.status().revision, 1);
  editing = false;
  await until((s) => s.revision === 2);
  project.stop();
  await until((s) => !s.managed, 15);
  assert.equal(project.temporary, '');
  console.log('Flutter launch, refresh toggle, worker batching, rebuild and stop passed.');
} finally {
  project.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}

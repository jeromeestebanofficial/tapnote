import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Daemon,
  initProject,
  readFlow,
  startDaemon,
  tapnotePaths,
  writeFlow,
} from '../../tapnote/src/index.js';
import { TapnoteClient, TapnoteRequestError } from '../src/core.js';
import { navigationPath } from '../src/navigation.js';
import { memoryStorage, TapnoteSession } from '../src/session.js';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('against a real daemon', () => {
  let root: string;
  let daemon: Daemon;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'tapnote-rn-'));
    await initProject(root);
    await writeFlow(tapnotePaths(root), {
      version: 1,
      pages: [
        { id: 'pay', name: 'Pay', route: '/pay', source: 'src/PayScreen.tsx', status: 'built' },
        { id: 'receipt', name: 'Receipt', route: '/receipt', status: 'built' },
      ],
      links: [],
    });
    daemon = await startDaemon({ root, version: 'test', port: 0 });
  });

  afterAll(async () => {
    await daemon?.close();
    await rm(root, { recursive: true, force: true });
  });

  it('pairs, reads the flow and sends a note with a source and a screenshot', async () => {
    const codeRes = await fetch(`${daemon.url}/api/pair/code`, {
      method: 'POST',
      headers: { authorization: `Bearer ${daemon.token}` },
    });
    const { code } = (await codeRes.json()) as { code: string };

    const client = new TapnoteClient({ host: '127.0.0.1', port: daemon.port });
    expect(await client.isRunning()).toBe(true);
    await expect(client.project()).rejects.toSatisfy(
      (e) => e instanceof TapnoteRequestError && e.needsPairing,
    );

    const key = await client.pair({ code, name: 'Pixel test', platform: 'react-native-android' });
    expect(key).toBeTruthy();
    expect(await client.project()).toBeTypeOf('string');
    expect((await client.flow()).map((p) => p.id)).toEqual(['pay', 'receipt']);

    const id = await client.addNote({
      text: 'Make the button green',
      target: {
        page: 'pay',
        component: 'PayButton',
        source: { file: join(root, 'src', 'PayScreen.tsx'), line: 12, column: 5 },
        selector: 'PayScreen > PayButton',
        platform: 'react-native-android',
      },
      next: true,
      screenshot: PNG,
    });
    expect(id).toBeGreaterThan(0);

    const note = daemon.queue.get(id);
    expect(note.target).toMatchObject({
      page: 'pay',
      component: 'PayButton',
      source: { file: 'src/PayScreen.tsx', line: 12, column: 5 },
      platform: 'react-native-android',
    });
    expect(note.target.screenshot).toMatch(/^shots\//);

    await client.visit({ from: '/pay', to: '/pay', trigger: 'tap Pay' });
  });

  it('restores a paired session and records a nested navigation change only once', async () => {
    const storage = memoryStorage();
    const address = { host: '127.0.0.1', port: daemon.port };
    const response = await fetch(`${daemon.url}/api/pair/code`, {
      method: 'POST',
      headers: { authorization: `Bearer ${daemon.token}` },
    });
    const { code } = (await response.json()) as { code: string };
    await new TapnoteSession(storage, address).pair({
      address: daemon.url,
      code,
      name: 'navigation',
      platform: 'react-native-android',
    });
    const session = new TapnoteSession(storage, address);
    expect(await session.load()).toBe('paired');
    const path = navigationPath({
      index: 1,
      routes: [{ name: 'Home' }, { name: 'Shop', state: { routes: [{ name: 'Pay' }] } }],
    });
    expect(path).toBe('/Pay');
    await session.visits.change(path, session.client);
    session.visits.touch(Promise.resolve('Pay order'));
    await session.visits.change('/Receipt?order=123', session.client);
    await session.visits.change('/Receipt#total', session.client);
    expect((await readFlow(tapnotePaths(root))).links).toMatchObject([
      { from: 'pay', to: 'receipt', trigger: 'tap Pay order', recorded: true },
    ]);
  });
});

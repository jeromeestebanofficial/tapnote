import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tapnotePaths } from '../src/core/paths.js';
import { TapnoteClient } from '../src/daemon/client.js';
import { type Daemon, startDaemon } from '../src/daemon/server.js';
import { AutoCodex } from '../src/runner/auto.js';
import { type TempProject, tempProject } from './helpers.js';

let project: TempProject;
const connect = vi.hoisted(() => vi.fn());
vi.mock('../src/runner/codex.js', () => ({
  CodexSession: class {
    connect = connect;
    close() {}
  },
}));
let d: Daemon;
let client: TapnoteClient;
beforeEach(async () => {
  project = await tempProject();
  vi.spyOn(os, 'homedir').mockReturnValue(join(project.root, 'profile'));
  const fake = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));
  await writeFile(
    tapnotePaths(project.root).config,
    JSON.stringify({ worker: 'fixture', workers: { fixture: { command: process.execPath, args: [fake] } } }),
  );
  d = await startDaemon({ root: project.root, port: 0, version: 'test' });
  client = await TapnoteClient.connect(project.root);
});
afterEach(async () => {
  await d.close();
  vi.restoreAllMocks();
  await project.cleanup();
});
const post = (path: string, body: unknown = {}) =>
  fetch(`${d.url}/api/studio/${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${d.token}`,
      origin: d.url,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
const state = async () =>
  (await post('agents')).json() as Promise<{ worker?: string; waiting: string[]; sessions: string[] }>;
const worker = { worker: 'fixture', once: false, quiet: true };
it('keeps card images outside flow.json and blocks captures from unapproved origins', async () => {
  const page = { id: 'login', name: 'Login', route: '/login', status: 'built' as const };
  await client.putFlow({ version: 1, pages: [page], links: [] });
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const id = page.id;
  expect((await post('preview', { path: page.route, origin: 'http://localhost:9999', image })).status).toBe(
    403,
  );
  expect((await post('preview', { id, image: 'data:text/html;base64,QQ==' })).status).toBe(400);
  expect((await post('preview', { id, image })).status).toBe(200);
  expect(await (await post('preview', { id })).json()).toEqual({ image });
  expect((await client.getFlow()).pages).toEqual([page]);
  await post('preview', { id, image: null });
  expect(await (await post('preview', { id })).json()).toEqual({});
});
it('restores opt-in after runtime publication, keeps failures visible and forgets on Stop', async () => {
  const restart = async () => {
    await d.close();
    d = await startDaemon({ root: project.root, port: 0, version: 'test' });
  };
  connect.mockImplementation(async () => {
    await TapnoteClient.connect(project.root);
    throw new Error('Sign in first');
  });
  expect(await state()).toMatchObject({ codexReconnect: false });
  expect((await post('codex-reconnect', { enabled: 'true' })).status).toBe(400);
  expect((await post('codex-reconnect', { enabled: true })).status).toBe(200);
  expect(connect).not.toHaveBeenCalled();
  await restart();
  await vi.waitFor(async () => {
    expect(await state()).toMatchObject({ codexReconnect: true, autoError: 'Sign in first' });
  });
  expect(connect).toHaveBeenCalledTimes(1);
  expect((await post('stop')).status).toBe(200);
  await restart();
  expect(await state()).toMatchObject({ codexReconnect: false });
  expect(connect).toHaveBeenCalledTimes(1);
});

it('rejects unowned automatic claims and browser command injection', async () => {
  const n = await client.addNote({ text: 'stay queued' });
  await expect(
    client.claim({ worker: 'Codex Auto', managed: true, mcpSession: crypto.randomUUID() }),
  ).rejects.toMatchObject({ code: 'CONFLICT' });
  expect((await post('codex-auto', { replace: false, command: 'other' })).status).toBe(400);
  expect((await client.getNote(n.id)).status).toBe('queued');
  await client.claim({ worker: 'existing' });
  expect((await post('codex-auto', { replace: true })).status).toBe(409);
});

it.each(['complete', 'question', 'disconnect', 'reassign'])(
  'handles a managed Codex turn: %s',
  async (mode) => {
    const n = await client.addNote({ text: 'change a label' });
    let claim: string | undefined;
    const session = {
      id: crypto.randomUUID(),
      async connect() {},
      close() {},
      async tool(tool: string, input: unknown) {
        if (tool === 'next_note') {
          const { note } = await client.claim({ worker: 'Codex Auto' });
          if (!note) throw new Error('unexpected claim');
          claim = note.claim;
          auto.take(note);
        } else {
          if (tool === 'complete_note') await client.complete(n.id, { summary: 'updated' }, claim);
          else await client.ask(n.id, (input as { question: string }).question, claim);
          auto.stop();
        }
        return undefined;
      },
      async turn(prompt: string) {
        expect(prompt).toContain('change a label');
        if (mode === 'disconnect') throw new Error('disconnected');
        if (mode === 'reassign') {
          await client.requeue(n.id);
          await client.claim({ worker: 'new owner' });
        }
        return mode === 'question' ? 'TAPNOTE_QUESTION: which label?' : 'TAPNOTE_SUMMARY: updated';
      },
    };
    const auto = new AutoCodex(session, project.root, d.queue, client);
    if (mode === 'disconnect' || mode === 'reassign') await expect(auto.run()).rejects.toThrow();
    else await auto.run();
    const result = await client.getNote(n.id);
    if (mode === 'reassign') expect(result).toMatchObject({ worker: 'new owner', status: 'running' });
    else if (mode === 'complete') expect(result.status).toBe('done');
    else
      expect(result.exchanges[0]?.question).toContain(mode === 'question' ? 'which label' : 'disconnected');
  },
);
it('starts a named worker, refuses command overrides, handles notes and stops a pending claim', async () => {
  expect((await post('start', { ...worker, command: 'other' })).status).toBe(400);
  expect((await post('start', { ...worker, worker: 'unknown' })).status).toBe(400);
  expect((await post('start', worker)).status).toBe(200);
  expect((await post('start', worker)).status).toBe(409);
  const n = await client.addNote({ text: 'test agent' });
  await expect.poll(async () => (await client.getNote(n.id)).status).toBe('done');
  expect(await readFile(join(project.root, 'changed.txt'), 'utf8')).toBe('test agent');
  await expect.poll(async () => (await state()).waiting).toEqual(['fixture']);
  expect((await post('stop')).status).toBe(200);
  await expect.poll(async () => (await state()).waiting).toEqual([]);
  expect((await state()).worker).toBeUndefined();
});
it('runs once and leaves the next request queued', async () => {
  await client.addNote({ text: 'one' });
  await client.addNote({ text: 'two' });
  await post('start', { ...worker, once: true });
  await expect.poll(async () => (await state()).worker).toBeUndefined();
  expect((await client.queueStatus()).counts).toMatchObject({ done: 1, queued: 1 });
});
it('merges project MCP entries only once and preserves other settings', async () => {
  const file = join(project.root, '.mcp.json');
  await writeFile(file, JSON.stringify({ mcpServers: { other: { command: 'existing' } } }));
  await mkdir(join(project.root, '.codex'));
  const toml = join(project.root, '.codex', 'config.toml');
  await writeFile(toml, 'model = "existing"\n');
  expect(await state()).toMatchObject({ registered: { claude: false, codex: false } });
  for (const name of ['claude', 'codex', 'claude', 'codex'])
    expect((await post('mcp', { client: name })).status).toBe(200);
  const { mcpServers } = JSON.parse(await readFile(file, 'utf8'));
  expect(await state()).toMatchObject({ registered: { claude: true, codex: true }, connections: [] });
  expect(mcpServers.other.command).toBe('existing');
  expect(mcpServers.tapnote.args.slice(-3)).toEqual(['-C', project.root, 'mcp']);
  const content = await readFile(toml, 'utf8');
  expect(content).toContain('model = "existing"');
  expect(content.split('[mcp_servers.tapnote]')).toHaveLength(2);
  await writeFile(file, JSON.stringify({ mcpServers: { tapnote: { command: 'other' } } }));
  expect((await post('mcp', { client: 'claude' })).status).toBe(409);
  expect((await post('mcp', { client: 'arbitrary' })).status).toBe(400);
});
it('distinguishes connected MCP sessions from queue listeners', async () => {
  const id = crypto.randomUUID();
  await client.presence(id, 'Test MCP', true);
  expect(await state()).toMatchObject({ sessions: ['Test MCP'], waiting: [] });
  await client.presence(id, 'Test MCP', false);
  expect((await state()).sessions).toEqual([]);
});
it('tracks the exact listening and working session, even for identical client names', async () => {
  const id = crypto.randomUUID(),
    name = 'codex-mcp-client';
  await client.presence(id, name, true);
  await client.presence(crypto.randomUUID(), name, true);
  await client.presence(crypto.randomUUID(), 'claude-code', true);
  const pending = client.claim({ worker: name, waitSeconds: 5, mcpSession: id });
  await expect.poll(state).toMatchObject({
    background: [],
    connections: [
      { provider: 'codex', state: 'listening' },
      { state: 'idle' },
      { provider: 'claude', state: 'idle' },
    ],
  });
  const note = await client.addNote({ text: 'test ownership' });
  const { note: claimed } = await pending;
  const snapshot = await state();
  expect(snapshot).toMatchObject({
    mcpNote: note.id,
    connections: [{ state: 'working', note: note.id }, { state: 'idle' }, { state: 'idle' }],
  });
  expect(JSON.stringify(snapshot)).not.toContain(claimed?.claim);
  await client.complete(note.id, { summary: 'done' }, claimed?.claim);
  expect(await state()).toMatchObject({
    connections: [{ state: 'idle' }, { state: 'idle' }, { state: 'idle' }],
  });
  const next = await client.addNote({ text: 'second' });
  await client.claim({ worker: name, mcpSession: id });
  await client.requeue(next.id);
  await client.claim({ worker: name });
  expect(await state()).toMatchObject({
    connections: [{ state: 'idle' }, { state: 'idle' }, { state: 'idle' }],
  });
});
it('leaves the flow unchanged during a scan preview', async () => {
  await writeFile(join(project.root, 'router.dart'), "GoRoute(path: '/test', builder: buildTest)");
  const before = await client.getFlow();
  const r = await fetch(`${d.url}/api/flow/scan?dryRun=1`, {
    method: 'POST',
    headers: { authorization: `Bearer ${d.token}` },
  });
  expect(((await r.json()) as { added: unknown[] }).added.length).toBeGreaterThan(0);
  expect(await client.getFlow()).toEqual(before);
});

import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TapnoteClient } from '../src/daemon/client.js';
import { type Daemon, startDaemon } from '../src/daemon/server.js';
import { createMcpServer } from '../src/mcp/server.js';
import { AgentOutput, completion, outputRelay } from '../src/runner/output.js';
import { runWorker } from '../src/runner/runner.js';
import { type TempProject, tempProject } from './helpers.js';

let project: TempProject;
let daemon: Daemon;
let api: TapnoteClient;
const clients: Client[] = [];
beforeEach(async () => {
  project = await tempProject();
  daemon = await startDaemon({ root: project.root, port: 0, version: 'test' });
  api = await TapnoteClient.connect(project.root);
});
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await daemon.close();
  await project.cleanup();
});
async function connect() {
  const client = new Client({ name: 'shared', version: 'test' });
  clients.push(client);
  const mcp = createMcpServer({ version: 'test', getClient: async () => api });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(b);
  await client.connect(a);
  return (name: string, args: Record<string, unknown> = { wait_seconds: 0 }) =>
    client.callTool({ name, arguments: args });
}
it('claims and resumes without exposing the private claim', async () => {
  const call = await connect();
  const { id } = await api.addNote({ text: 'pick me' });
  expect(JSON.stringify(await call('next_note'))).toContain('pick me');
  expect(JSON.stringify(await call('next_note'))).toContain('earlier');
  expect(await api.getNote(id)).not.toHaveProperty('claim');
  await call('complete_note', { id, summary: 'done' });
  expect((await api.getNote(id)).status).toBe('done');
});
it('blocks another session with the same client name', async () => {
  const a = await connect(),
    b = await connect();
  const { id } = await api.addNote({ text: 'mine' });
  await a('next_note');
  expect(JSON.stringify(await b('next_note'))).toContain('being handled');
  expect((await b('complete_note', { id, summary: 'stale' })).isError).toBe(true);
  await api.requeue(id);
  await b('next_note');
  expect((await a('ask_question', { id, question: 'old' })).isError).toBe(true);
  expect((await api.getNote(id)).status).toBe('running');
});
it('reports questions and resumes after a reply', async () => {
  const call = await connect();
  const { id } = await api.addNote({ text: 'choose' });
  await call('next_note');
  await call('ask_question', { id, question: 'Which?' });
  await api.reply(id, 'blue');
  expect(JSON.stringify(await call('next_note'))).toContain('blue');
});
it('lists notes without claiming them', async () => {
  const call = await connect();
  await api.addNote({ text: 'visible' });
  expect(JSON.stringify(await call('list_notes', { status: 'queued' }))).toContain('visible');
  expect((await api.queueStatus()).counts.running).toBe(0);
});
const worker = {
  name: 'fake',
  command: process.execPath,
  args: [fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url))],
};
const once = () => runWorker({ root: project.root, client: api, worker, once: true });
it.each(['crash', 'huge error', 'failed burst', 'huge question', 'unclear'])(
  'parks %s safely and continues',
  async (text) => {
    const { id } = await api.addNote({ text });
    const next = await api.addNote({ text: 'next' });
    await once();
    const result = await api.getNote(id);
    expect(result.status).toBe('needs_answer');
    expect(result.exchanges[0]?.question.length).toBeLessThanOrEqual(4000);
    if (text === 'failed burst') expect(result.exchanges[0]?.question).toContain('actual cause');
    await once();
    expect((await api.getNote(next.id)).status).toBe('done');
  },
);
it('bounds huge summaries and output', async () => {
  const { id } = await api.addNote({ text: 'huge summary' });
  await once();
  expect((await api.getNote(id)).result?.summary.length).toBe(2000);
  expect((await api.getOutput(id)).length).toBeLessThanOrEqual(64000);
});
it('separates interleaved output markers', () => {
  const output = new AgentOutput();
  output.push('stdout', 'TAPNOTE_SUM');
  output.push('stderr', 'TAPNOTE_QUESTION: confirm\n');
  output.push('stdout', 'MARY: done');
  output.finishLine('stdout');
  expect(output.summary).toBe('done');
  expect(output.question).toBe('confirm');
});
it('limits changed file reports', () => {
  const result = completion(
    'done',
    Array.from({ length: 1100 }, (_, i) => String(i)),
  );
  expect(result.filesChanged).toHaveLength(1000);
  expect(result.summary).toContain('100 file paths omitted');
});
it('combines slow output deliveries into a bounded tail', async () => {
  const send = vi.spyOn(api, 'postOutput').mockResolvedValue();
  const relay = outputRelay(api, 1, 'test');
  for (let i = 0; i < 100; i++) relay.push('x'.repeat(1000));
  await relay.close();
  expect(send).toHaveBeenCalledExactlyOnceWith(1, 'x'.repeat(64000), 'test');
});
it('releases claims on setup failure', async () => {
  const { id } = await api.addNote({ text: 'test' });
  vi.spyOn(api, 'getFlow').mockRejectedValue(new Error('offline'));
  await expect(once()).rejects.toThrow('offline');
  expect((await api.getNote(id)).status).toBe('queued');
});
it('does not replay edits if both result reports fail', async () => {
  const { id } = await api.addNote({ text: 'test' });
  vi.spyOn(api, 'complete').mockRejectedValue(new Error('offline'));
  vi.spyOn(api, 'ask').mockRejectedValue(new Error('offline'));
  await expect(once()).rejects.toThrow('Check note');
  expect((await api.getNote(id)).status).toBe('running');
});

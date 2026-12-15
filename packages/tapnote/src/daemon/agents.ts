import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { z } from 'zod';
import { resolveWorker } from '../core/config.js';
import { TapnoteError } from '../core/errors.js';
import { readJson, writeFileAtomic, writeJson } from '../core/fs.js';
import type { ClaimedNote, Queue } from '../core/queue.js';
import { type Config, DEFAULT_WORKERS } from '../core/schema.js';
import { AutoCodex } from '../runner/auto.js';
import { CodexSession } from '../runner/codex.js';
import { runWorker } from '../runner/runner.js';
import type { TapnoteClient } from './client.js';

export const StartWorker = z
  .object({ worker: z.string().min(1).max(100), once: z.boolean(), quiet: z.boolean() })
  .strict();
export const McpTarget = z.object({ client: z.enum(['claude', 'codex']) }).strict();
export const Presence = z
  .object({ id: z.string().uuid(), name: z.string().min(1).max(100), online: z.boolean() })
  .strict();

export class Agents {
  private reconnect = false;
  private saving = Promise.resolve();
  // A checkout must never be able to opt its owner into unattended edits via project config.
  private async preference() {
    const key = createHash('sha256')
      .update(await realpath(this.root))
      .digest('hex');
    return join(os.homedir(), '.tapnote', 'codex-auto', `${key}.json`);
  }
  async restore() {
    try {
      const saved = await readJson(await this.preference());
      if (saved === undefined) return;
      if (
        !z
          .object({ enabled: z.literal(true) })
          .strict()
          .safeParse(saved).success
      )
        throw new Error('Invalid Codex reconnect setting. Enable it again in Agents.');
      this.reconnect = true;
      await this.startCodex(false);
    } catch (error) {
      this.autoError = error instanceof Error ? error.message : 'Cannot restore Codex Auto.';
    }
  }
  async setReconnect(enabled: boolean) {
    const save = this.saving.then(async () => {
      const file = await this.preference();
      if (enabled) await writeJson(file, { enabled });
      else await rm(file, { force: true });
      this.reconnect = enabled;
    });
    this.saving = save.catch(() => {});
    await save;
    return this.status();
  }
  private auto?: AutoCodex;
  private switching = false;
  private autoError?: string;
  private task?: Promise<void>;
  private controller?: AbortController;
  private worker?: string;
  private message = 'Ready to start';
  private sessions = new Map<string, { name: string; time: number }>();
  readonly waiting = new Set<{ name: string; session?: string }>();
  // Tracking only. Queue ownership still requires the private claim credential.
  owner?: { session: string; note: number };
  private readonly workers;
  private writing = false;
  private readonly args: string[];
  constructor(
    private readonly root: string,
    private readonly config: Config,
    private readonly client: () => TapnoteClient,
    private readonly queue: Queue,
  ) {
    this.workers = [...new Set([...Object.keys(DEFAULT_WORKERS), ...Object.keys(config.workers)])].map(
      (name) => resolveWorker(config, name),
    );
    this.args = [fileURLToPath(new URL('../cli.js', import.meta.url)), '-C', root, 'mcp'];
  }
  presence(body: z.infer<typeof Presence>) {
    if (body.online) this.sessions.set(body.id, { name: body.name, time: Date.now() });
    else this.sessions.delete(body.id);
    return { ok: true };
  }
  private async registrations() {
    const claude = readJson(join(this.root, '.mcp.json'))
      .then((value) => {
        const config = value as { mcpServers?: Record<string, unknown> } | undefined;
        return !!config?.mcpServers?.tapnote;
      })
      .catch(() => null);
    const codex = readFile(join(this.root, '.codex', 'config.toml'), 'utf8')
      .then((text) => /^\s*\[\s*mcp_servers\s*\.\s*["']?tapnote["']?\s*\]/m.test(text))
      .catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? false : null));
    return { claude: await claude, codex: await codex };
  }
  async status() {
    const registered = await this.registrations();
    const now = Date.now();
    for (const [id, s] of this.sessions) if (now - s.time > 16000) this.sessions.delete(id);
    const waits = [...this.waiting];
    const connections = [...this.sessions].map(([id, s]) => {
      const note = this.owner?.session === id ? this.owner.note : undefined;
      const provider = /codex/i.test(s.name) ? 'codex' : /claude/i.test(s.name) ? 'claude' : 'other';
      return {
        name: s.name,
        automatic: this.auto?.session.id === id,
        provider,
        note,
        age: Math.floor((now - s.time) / 1000),
        state: note ? 'working' : waits.some((w) => w.session === id) ? 'listening' : 'idle',
      };
    });
    return {
      registered,
      codexAuto: this.auto?.state,
      codexReconnect: this.reconnect,
      autoError: this.autoError,
      connections,
      mcpNote: this.owner?.note,
      background: waits.filter((w) => !w.session).map((w) => w.name),
      root: this.root,
      workers: this.workers,
      preferred: this.config.worker,
      worker: this.worker,
      message: this.message,
      waiting: [...this.waiting].map((w) => w.name),
      sessions: [...this.sessions.values()].map((s) => s.name),
      mcp: { command: process.execPath, args: this.args },
    };
  }
  accepts(id?: string) {
    return this.auto?.accepts(id) ?? false;
  }
  take(note: ClaimedNote) {
    this.auto?.take(note);
  }
  async startCodex(replace: boolean) {
    if (this.switching || this.auto || this.queue.counts().running || (this.task && !replace))
      throw new TapnoteError('CONFLICT', 'An agent is already active. Finish the current work first.');
    if ([...this.waiting].some((w) => w.session || w.name !== this.worker))
      throw new TapnoteError('CONFLICT', 'Stop the other queue listener before switching to Codex auto.');
    this.switching = true;
    try {
      if (this.task) await this.stop();
      if (this.queue.counts().running) throw new TapnoteError('CONFLICT', 'A note is already running.');
      const session = new CodexSession(randomUUID(), this.root, this.args);
      const auto = new AutoCodex(session, this.root, this.queue, this.client());
      this.auto = auto;
      this.autoError = undefined;
      this.message = 'Background worker off';
      this.task = auto
        .run()
        .catch((e: Error) => {
          this.autoError = e.message;
        })
        .finally(() => {
          this.sessions.delete(session.id);
          this.task = undefined;
          this.auto = undefined;
        });
      return this.status();
    } finally {
      this.switching = false;
    }
  }
  start(options: z.infer<typeof StartWorker>) {
    if (this.switching) throw new TapnoteError('CONFLICT', 'Switching workers.');
    if (this.task) throw new TapnoteError('CONFLICT', 'A dashboard worker is already active.');
    if (this.waiting.size)
      throw new TapnoteError('CONFLICT', 'Another listener is waiting for work. Stop it first.');
    const worker = this.workers.find((w) => w.name === options.worker);
    if (!worker) throw new TapnoteError('INVALID', 'Choose a configured worker.');
    this.worker = worker.name;
    this.controller = new AbortController();
    this.message = options.once ? 'Checking queue…' : 'Listening for notes';
    this.task = runWorker({
      root: this.root,
      worker,
      client: this.client(),
      once: options.once,
      signal: this.controller.signal,
      onEvent: (event) => {
        if (event.type === 'start') this.message = `Working on #${event.note.id}`;
        if (event.type === 'waiting') this.message = 'Listening for notes';
        if (event.type === 'output' && !options.quiet) process.stdout.write(event.chunk);
        if (event.type === 'finish')
          this.message = `#${event.note.id} · ${event.outcome.kind === 'question' ? 'Needs answer' : event.outcome.kind}`;
      },
    })
      .then(({ processed }) => {
        if (this.controller?.signal.aborted) this.message = 'Stopped';
        else if (!processed) this.message = 'No available notes. Check for a paused queue or another worker.';
      })
      .catch((error: Error) => {
        this.message = error.message;
      })
      .finally(() => {
        this.worker = undefined;
        this.task = undefined;
        this.controller = undefined;
      });
    return this.status();
  }
  async stop(disableReconnect = false) {
    const clear = disableReconnect && !this.worker;
    this.auto?.stop();
    this.controller?.abort();
    await this.task;
    await this.saving;
    if (clear && this.reconnect) return this.setReconnect(false);
    return this.status();
  }

  // Write only project-scoped registration. Never replace another server or follow a linked directory.
  async register(client: 'claude' | 'codex') {
    if (this.writing) throw new TapnoteError('CONFLICT', 'Registration already in progress.');
    this.writing = true;
    try {
      const entry = { command: process.execPath, args: this.args };
      if (client === 'claude') {
        const file = join(this.root, '.mcp.json');
        const config = z
          .object({ mcpServers: z.record(z.string(), z.unknown()).default({}) })
          .passthrough()
          .parse((await readJson(file)) ?? {});
        if (Object.hasOwn(config.mcpServers, 'tapnote')) {
          if (JSON.stringify(config.mcpServers.tapnote) !== JSON.stringify(entry))
            throw new TapnoteError('CONFLICT', 'A different tapnote entry already exists in .mcp.json.');
        } else {
          config.mcpServers.tapnote = entry;
          await writeJson(file, config);
        }
        return { file: '.mcp.json' };
      }
      const dir = join(this.root, '.codex');
      const info = await lstat(dir).catch(missing);
      if (info && (!info.isDirectory() || info.isSymbolicLink()))
        throw new TapnoteError('INVALID', 'Expected a local .codex directory.');
      const file = join(dir, 'config.toml');
      const original = (await readFile(file, 'utf8').catch(missing)) ?? '';
      const section = `[mcp_servers.tapnote]\ncommand = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`;
      if (!original.replaceAll('\r\n', '\n').includes(section)) {
        if (/\btapnote\b/i.test(original.replace(/^\s*#.*$/gm, '')))
          throw new TapnoteError(
            'CONFLICT',
            'Review the existing tapnote configuration in .codex/config.toml.',
          );
        await writeFileAtomic(file, original + (original ? '\n' : '') + section);
      }
      return { file: '.codex/config.toml' };
    } finally {
      this.writing = false;
    }
  }
}
function missing(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
}

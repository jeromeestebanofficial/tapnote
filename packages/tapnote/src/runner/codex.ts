import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { spawn } from 'cross-spawn';
import { z } from 'zod';
import { clip } from '../core/worker-limits.js';
import { VERSION } from '../version.js';
import { killTree } from './runner.js';

type Pending = { resolve: (result: unknown) => void; reject: (error: Error) => void };
type Packet = {
  id?: number | string;
  method?: string;
  error?: { message: string };
  result?: unknown;
  params?: {
    threadId?: string;
    delta?: string;
    item?: { type: string; text?: string };
    turn?: { status: string; error?: { message: string } | null };
  };
};

/** Private stdio connection. Browser requests never specify a process, prompt or RPC method. */
export class CodexSession {
  private readonly child;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private threadId = '';
  private active?: {
    resolve: (value: string) => void;
    reject: (err: Error) => void;
    text: string;
    log: (chunk: string) => void;
  };
  private failure?: Error;
  constructor(
    readonly id: string,
    private readonly root: string,
    args: string[],
  ) {
    const registration = {
      command: process.execPath,
      args,
      enabled: true,
      required: true,
      'env.TAPNOTE_AUTO_ID': id,
    };
    const overrides = Object.entries(registration).flatMap(([key, value]) => [
      '-c',
      `mcp_servers.tapnote.${key}=${JSON.stringify(value)}`,
    ]);
    const standalone =
      process.platform === 'win32' && process.env.LOCALAPPDATA
        ? join(
            process.env.LOCALAPPDATA,
            'tapnote',
            'codex',
            'node_modules',
            '@openai',
            'codex',
            'bin',
            'codex.js',
          )
        : undefined;
    const env = { ...process.env };
    const useStandalone = standalone && existsSync(standalone);
    if (useStandalone) {
      // An independent CLI cannot use the desktop process's private app-server pipes.
      // Preserve the user's account, permission settings and workspace sandbox.
      for (const key of [
        'CODEX_APP_RUNTIME_CLI_PATH',
        'CODEX_WINDOWS_REGISTERED_CORE',
        'CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY',
        'CODEX_APP_TOOLS_PIPE_PATH',
        'CODEX_MCP_PARENT_BINDING',
        'CODEX_MCP_PARENT_PID',
        'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
      ])
        delete env[key];
    }
    const launch = ['app-server', '--stdio', ...overrides];
    if (useStandalone) launch.unshift(standalone);
    const child = spawn(useStandalone ? process.execPath : 'codex', launch, {
      env,
      cwd: root,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stderr?.resume();
    child.on('error', () =>
      this.close(new Error('Could not start Codex. Install the Codex CLI and sign in.')),
    );
    child.on('exit', () =>
      this.close(new Error('Codex disconnected. Check your CLI installation and project settings.')),
    );
    child.stdin?.on('error', () => this.close(new Error('Codex input stream closed.')));
    if (!child.stdout) return;
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        this.receive(JSON.parse(line));
      } catch {
        this.close(new Error('Invalid Codex app-server response.'));
      }
    });
  }

  private send(data: unknown) {
    this.child.stdin?.write(`${JSON.stringify(data)}\n`);
  }
  private request(method: string, params: unknown, timeout = 30000) {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.seq;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => this.close(new Error(`Codex timed out during ${method}.`)), timeout);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.send({ id, method, params });
    });
  }
  private receive(packet: Packet) {
    const { id, method, params } = packet;
    if (id !== undefined && method) {
      // Never auto-approve privilege requests or external interactions.
      this.send({
        id,
        error: { code: -32601, message: 'Interactive approvals unavailable in automatic mode.' },
      });
      return;
    }
    if (typeof id === 'number') {
      const callback = this.pending.get(id);
      this.pending.delete(id);
      if (packet.error) callback?.reject(new Error(clip(packet.error.message, 400)));
      else callback?.resolve(packet.result);
      return;
    }
    const active = this.active;
    if (!active || params?.threadId !== this.threadId) return;
    if (method === 'item/agentMessage/delta' && params.delta) active.log(params.delta);
    if (method === 'item/completed' && params.item?.type === 'agentMessage')
      active.text = params.item.text ?? '';
    if (method === 'turn/completed') {
      this.active = undefined;
      if (params.turn?.status === 'completed' && active.text.trim()) active.resolve(active.text);
      else
        active.reject(new Error(clip(params.turn?.error?.message || 'Codex stopped without a result.', 500)));
    }
  }
  async connect() {
    await this.request('initialize', {
      clientInfo: { name: 'tapnote', version: VERSION },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: 'initialized', params: {} });
    const account = await this.request('account/read', { refreshToken: false });
    if (!z.object({ account: z.object({}) }).safeParse(account).success)
      throw new Error('Sign in to Codex before starting automatic processing.');
    // The Windows desktop binary can connect to MCP even when its sandbox cannot launch tools.
    if (process.platform === 'win32') {
      const probe = await this.request(
        'command/exec',
        {
          cwd: this.root,
          command: [process.execPath, '-e', 'process.exit(0)'],
          sandboxPolicy: { type: 'workspaceWrite', writableRoots: [this.root], networkAccess: false },
        },
        60000,
      );
      if (!z.object({ exitCode: z.literal(0) }).safeParse(probe).success)
        throw new Error(
          'Codex could not start its workspace sandbox. Check the standalone CLI installation.',
        );
    }
    const thread = await this.request('thread/start', {
      cwd: this.root,
      approvalPolicy: 'never',
      sandbox: 'workspace-write',
      ephemeral: true,
      developerInstructions:
        'Work on exactly one tapnote request per turn. Never call tapnote queue tools yourself. Do not commit, publish, or push. Use TAPNOTE_QUESTION: if blocked and TAPNOTE_SUMMARY: after verifying changes.',
    });
    this.threadId = z.object({ thread: z.object({ id: z.string() }) }).parse(thread).thread.id;
    const status = await this.request('mcpServerStatus/list', {
      threadId: this.threadId,
      serverName: 'tapnote',
    });
    const servers = z
      .object({ data: z.array(z.object({ name: z.string(), tools: z.record(z.string(), z.unknown()) })) })
      .parse(status);
    if (
      !servers.data.some(
        (s) =>
          s.name === 'tapnote' &&
          ['next_note', 'complete_note', 'ask_question'].every((t) => Object.hasOwn(s.tools, t)),
      )
    )
      throw new Error('Codex could not connect to tapnote MCP. Check project trust and MCP permissions.');
  }
  async tool(tool: string, args: unknown) {
    const result = await this.request('mcpServer/tool/call', {
      threadId: this.threadId,
      server: 'tapnote',
      tool,
      arguments: args,
      _meta: { 'tapnote/session': this.id },
    });
    const reply = z
      .object({ isError: z.boolean().nullish(), content: z.array(z.object({ text: z.string() })) })
      .parse(result);
    if (reply.isError) throw new Error(clip(reply.content[0]?.text || 'MCP tool failed.', 400));
    return reply.content[0]?.text;
  }
  turn(prompt: string, log: (chunk: string) => void) {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => this.close(new Error('Codex exceeded the 45 minute turn limit.')),
        45 * 60 * 1000,
      );
      this.active = {
        resolve: (text) => {
          clearTimeout(timer);
          resolve(text);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        text: '',
        log,
      };
      void this.request('turn/start', {
        threadId: this.threadId,
        input: [{ type: 'text', text: prompt, text_elements: [] }],
      }).catch((error) => this.close(error));
    });
  }
  close(error = new Error('Codex auto stopped.')) {
    if (this.failure) return;
    this.failure = error;
    for (const callback of this.pending.values()) callback.reject(error);
    this.pending.clear();
    this.active?.reject(error);
    this.active = undefined;
    this.child.stdin?.end();
    if (this.child.pid && this.child.exitCode === null && !this.child.signalCode) killTree(this.child);
  }
}

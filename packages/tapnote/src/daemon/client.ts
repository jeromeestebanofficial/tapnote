import { TAPNOTE } from '../core/command.js';
import type { DeviceInfo } from '../core/devices.js';
import { type ErrorCode, TapnoteError } from '../core/errors.js';
import { readJson } from '../core/fs.js';
import { tapnotePaths } from '../core/paths.js';
import type { ClaimResult, QueueCounts } from '../core/queue.js';
import type { FoundRoute } from '../core/scan.js';
import type { Flow, NewNote, Note, NoteStatus, Page } from '../core/schema.js';
import type { RuntimeInfo } from './server.js';

export function daemonNotRunning(): TapnoteError {
  return new TapnoteError(
    'DAEMON_NOT_RUNNING',
    `The tapnote daemon is not running for this project. Start it with \`${TAPNOTE}\` in the project folder.`,
  );
}

export interface QueueStatus {
  paused: boolean;
  /** Whether page changes in the app are recorded as links of the flow. */
  recording?: boolean;
  counts: QueueCounts;
}

/** Talks to the daemon of one project. Used by the CLI, the MCP server and the headless runner. */
export class TapnoteClient {
  constructor(
    readonly url: string,
    private readonly token: string,
  ) {}

  /** Connects to the daemon that is running for the project in `root`. */
  static async connect(root: string): Promise<TapnoteClient> {
    const info = (await readJson(tapnotePaths(root).runtime).catch(() => undefined)) as
      | Partial<RuntimeInfo>
      | undefined;
    if (!info?.port || !info.token) throw daemonNotRunning();
    const client = new TapnoteClient(`http://127.0.0.1:${info.port}`, info.token);
    try {
      await client.health(1500);
    } catch {
      throw daemonNotRunning();
    }
    return client;
  }

  async health(timeoutMs = 3000): Promise<{ ok: boolean; name: string; version: string }> {
    const res = await fetch(`${this.url}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.json()) as { ok: boolean; name: string; version: string };
    if (body.name !== 'tapnote') throw daemonNotRunning();
    return body;
  }

  async presence(id: string, name: string, online: boolean) {
    await this.request('POST', '/api/mcp/presence', { id, name, online }, AbortSignal.timeout(3000));
  }

  async listNotes(status?: NoteStatus[]): Promise<Note[]> {
    const query = status?.length ? `?status=${status.join(',')}` : '';
    return (await this.request<{ notes: Note[] }>('GET', `/api/notes${query}`)).notes;
  }

  async getNote(id: number): Promise<Note> {
    return (await this.request<{ note: Note }>('GET', `/api/notes/${id}`)).note;
  }

  async addNote(input: NewNote): Promise<Note> {
    return (await this.request<{ note: Note }>('POST', '/api/notes', input)).note;
  }

  async removeNote(id: number): Promise<void> {
    await this.request('DELETE', `/api/notes/${id}`);
  }

  async claim(
    input: {
      worker: string;
      waitSeconds?: number;
      force?: boolean;
      resume?: string;
      mcpSession?: string;
      managed?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<ClaimResult> {
    return this.request<ClaimResult>('POST', '/api/queue/claim', input, signal);
  }

  /** `claim` is the claim id from `claim()`; the daemon refuses a note that is no longer yours. */
  async complete(
    id: number,
    result: { summary: string; filesChanged?: string[] },
    claim?: string,
  ): Promise<Note> {
    return (await this.request<{ note: Note }>('POST', `/api/notes/${id}/complete`, { ...result, claim }))
      .note;
  }

  async ask(id: number, question: string, claim?: string): Promise<Note> {
    return (await this.request<{ note: Note }>('POST', `/api/notes/${id}/ask`, { question, claim })).note;
  }

  async reply(id: number, answer: string): Promise<Note> {
    return (await this.request<{ note: Note }>('POST', `/api/notes/${id}/reply`, { answer })).note;
  }

  /** With `claim`, a worker gives back its own note; nothing happens if it is no longer its own. */
  async requeue(id: number, claim?: string): Promise<Note> {
    return (
      await this.request<{ note: Note }>('POST', `/api/notes/${id}/requeue`, claim ? { claim } : undefined)
    ).note;
  }

  /** Rejects a finished note's result and queues it again with the developer's feedback. */
  async redo(id: number, feedback?: string): Promise<Note> {
    return (await this.request<{ note: Note }>('POST', `/api/notes/${id}/redo`, { feedback })).note;
  }

  async checkClaim(id: number, claim: string): Promise<void> {
    await this.request('POST', `/api/notes/${id}/check-claim`, { claim });
  }

  /** Sends a piece of the agent's output for a note, so the Inbox can show it live. */
  async postOutput(id: number, chunk: string, claim: string): Promise<void> {
    await this.request('POST', `/api/notes/${id}/output`, { chunk, claim }, AbortSignal.timeout(2000));
  }

  async getOutput(id: number): Promise<string> {
    return (await this.request<{ output: string }>('GET', `/api/notes/${id}/output`)).output;
  }

  async moveToFront(id: number): Promise<Note> {
    return (await this.request<{ note: Note }>('POST', `/api/notes/${id}/move-to-front`)).note;
  }

  async queueStatus(): Promise<QueueStatus> {
    return this.request<QueueStatus>('GET', '/api/queue');
  }

  async setPaused(paused: boolean): Promise<QueueStatus> {
    return this.request<QueueStatus>('POST', `/api/queue/${paused ? 'pause' : 'resume'}`);
  }

  async getFlow(): Promise<Flow> {
    return (await this.request<{ flow: Flow }>('GET', '/api/flow')).flow;
  }

  async putFlow(flow: Flow): Promise<Flow> {
    return (await this.request<{ flow: Flow }>('PUT', '/api/flow', { flow })).flow;
  }

  /** The flow as Mermaid or as Markdown (diagram plus tables). */
  async exportFlow(format: 'mermaid' | 'markdown'): Promise<string> {
    return (await this.request<{ text: string }>('GET', `/api/flow/export?format=${format}`)).text;
  }

  /** Scans the project's routes and adds the new ones to the flow as `found` pages. */
  async scanFlow(): Promise<{ flow: Flow; found: FoundRoute[]; added: Page[] }> {
    return this.request('POST', '/api/flow/scan');
  }

  /** Opens a pairing code for a new device. `lan` lists the LAN addresses, if any. */
  async newPairCode(): Promise<{ code: string; expiresAt: string; lan: string[] }> {
    return this.request('POST', '/api/pair/code');
  }

  async listDevices(): Promise<DeviceInfo[]> {
    return (await this.request<{ devices: DeviceInfo[] }>('GET', '/api/devices')).devices;
  }

  async revokeDevice(id: string): Promise<DeviceInfo> {
    return (await this.request<{ device: DeviceInfo }>('DELETE', `/api/devices/${id}`)).device;
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw daemonNotRunning();
    }
    const data = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string; details?: unknown };
    } | null;
    if (!res.ok) {
      const err = data?.error;
      throw new TapnoteError(
        (err?.code as ErrorCode | undefined) ?? 'HTTP_ERROR',
        err?.message ?? `The daemon answered with HTTP ${res.status}.`,
        { status: res.status, details: err?.details },
      );
    }
    return data as T;
  }
}

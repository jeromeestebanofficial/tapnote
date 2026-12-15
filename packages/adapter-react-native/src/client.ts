import { addressUrl, hostHeader, type TapnoteAddress } from './address.js';
import { type FlowPage, parseFlow } from './flow.js';

/** An error answer from the daemon, or no answer at all (`status` 0). */
export class TapnoteRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TapnoteRequestError';
  }

  /** The device key is unknown or was revoked: pair again. */
  get needsPairing(): boolean {
    return this.status === 401;
  }

  get unreachable(): boolean {
    return this.status === 0;
  }
}

/** What the developer pointed at. The fields match the daemon's note target. */
export interface NoteTarget {
  page?: string;
  component?: string;
  source?: { file: string; line?: number; column?: number };
  selector?: string;
  platform?: string;
}

export interface NewNoteInput {
  text: string;
  target?: NoteTarget;
  /** Page id this element should lead to. */
  linkTo?: string;
  /** Put the note at the front of the queue. */
  next?: boolean;
  /** A PNG or JPEG data URL. */
  screenshot?: string;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; text(): Promise<string> }>;

const TIMEOUT_MS = 8000;

/** Talks to the tapnote daemon with a paired device's key. */
export class TapnoteClient {
  key: string | undefined;
  private readonly fetch: FetchLike;

  constructor(
    readonly address: TapnoteAddress,
    options: { key?: string; fetch?: FetchLike } = {},
  ) {
    this.key = options.key;
    this.fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
  }

  private async request(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { host: hostHeader(this.address) };
    if (this.key) headers.authorization = `Bearer ${this.key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let status: number;
    let text: string;
    try {
      const res = await withTimeout(
        this.fetch(addressUrl(this.address, path), {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        TIMEOUT_MS,
      );
      status = res.status;
      text = await res.text();
    } catch (e) {
      throw new TapnoteRequestError(0, 'UNREACHABLE', `tapnote is not reachable: ${(e as Error).message}`);
    }
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // not JSON: handled below
    }
    if (status >= 400 || Object.keys(data).length === 0) {
      const error = (data.error ?? {}) as { code?: unknown; message?: unknown };
      throw new TapnoteRequestError(
        status,
        typeof error.code === 'string' ? error.code : 'HTTP_ERROR',
        typeof error.message === 'string' ? error.message : `tapnote answered with HTTP ${status}.`,
      );
    }
    return data;
  }

  /** True when a tapnote daemon answers at the address. */
  async isRunning(): Promise<boolean> {
    try {
      return (await this.request('GET', '/api/health')).name === 'tapnote';
    } catch {
      return false;
    }
  }

  /** Trades a pairing code from `tapnote pair` for a device key, and keeps it in `key`. */
  async pair(input: { code: string; name: string; platform?: string }): Promise<string> {
    const data = await this.request('POST', '/api/pair', input);
    if (typeof data.key !== 'string')
      throw new TapnoteRequestError(500, 'HTTP_ERROR', 'No key in the answer.');
    this.key = data.key;
    return data.key;
  }

  /** Checks the key. Returns the project name. */
  async project(): Promise<string> {
    const data = await this.request('GET', '/api/device');
    return typeof data.project === 'string' ? data.project : '';
  }

  async flow(): Promise<FlowPage[]> {
    return parseFlow((await this.request('GET', '/api/flow')).flow);
  }

  /** Adds a note. Returns its number. */
  async addNote(input: NewNoteInput): Promise<number> {
    const data = await this.request('POST', '/api/notes', {
      text: input.text,
      ...(input.target ? { target: input.target } : {}),
      ...(input.linkTo ? { linkTo: input.linkTo } : {}),
      priority: input.next ? 'next' : 'normal',
      ...(input.screenshot ? { screenshot: input.screenshot } : {}),
    });
    const note = data.note as { id?: unknown } | undefined;
    return typeof note?.id === 'number' ? note.id : 0;
  }

  /** Reports a move from one screen to another, so the flow can record the link. */
  async visit(input: { from: string; to: string; trigger?: string }): Promise<void> {
    await this.request('POST', '/api/flow/visit', {
      from: input.from,
      to: input.to,
      ...(input.trigger ? { trigger: input.trigger } : {}),
    });
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

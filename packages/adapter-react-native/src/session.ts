import { formatAddress, parseAddress, type TapnoteAddress } from './address.js';
import { type FetchLike, type NoteTarget, TapnoteClient, TapnoteRequestError } from './client.js';
import { type FlowPage, pageForFiles, pageForPath } from './flow.js';
import { VisitTracker } from './navigation.js';
import type { Described } from './source.js';

/** Where the app keeps the address and device key. `AsyncStorage` fits. */
export interface TapnoteStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export const STORAGE_KEYS = { address: 'tapnote.address', key: 'tapnote.key' } as const;

/** Keeps nothing between reloads: the app pairs again after each full reload. */
export function memoryStorage(): TapnoteStorage {
  const map = new Map<string, string>();
  return {
    getItem: async (k) => map.get(k) ?? null,
    setItem: async (k, v) => {
      map.set(k, v);
    },
  };
}

export type SessionState = 'unpaired' | 'paired' | 'unreachable';

/**
 * The app's connection to tapnote: address, device key and the flow's pages.
 * The component shows its state; this class holds the logic so it can be tested without a phone.
 */
export class TapnoteSession {
  readonly visits = new VisitTracker();
  client: TapnoteClient;
  pages: FlowPage[] = [];
  project = '';
  state: SessionState = 'unpaired';

  constructor(
    private readonly storage: TapnoteStorage,
    private readonly fallback: TapnoteAddress,
    private readonly fetchImpl?: FetchLike,
  ) {
    this.client = this.makeClient(fallback);
  }

  private setState(state: SessionState): SessionState {
    this.state = state;
    return state;
  }

  private makeClient(address: TapnoteAddress, key?: string): TapnoteClient {
    return new TapnoteClient(address, {
      ...(key ? { key } : {}),
      ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}),
    });
  }

  get address(): TapnoteAddress {
    return this.client.address;
  }

  /** Reads the saved address and key, and checks the key. */
  async load(): Promise<SessionState> {
    const [savedAddress, key] = await Promise.all([
      this.storage.getItem(STORAGE_KEYS.address).catch(() => null),
      this.storage.getItem(STORAGE_KEYS.key).catch(() => null),
    ]);
    const address = savedAddress && parseAddress(savedAddress);
    this.client = this.makeClient(address || this.fallback, address && key ? key : undefined);
    if (!this.client.key) return this.setState('unpaired');
    return this.refresh();
  }

  /** Checks the key and reads the flow again. */
  async refresh(): Promise<SessionState> {
    const client = this.client;
    if (!client.key) return this.setState('unpaired');
    try {
      const project = await client.project();
      const pages = await client.flow();
      if (this.client !== client) return this.state;
      this.project = project;
      this.pages = pages;
      return this.setState('paired');
    } catch (e) {
      if (this.client !== client) return this.state;
      if (e instanceof TapnoteRequestError && e.needsPairing) {
        this.client.key = undefined;
        this.pages = [];
        this.project = '';
        await this.storage.setItem(STORAGE_KEYS.key, '').catch(() => {});
        return this.setState('unpaired');
      }
      return this.setState('unreachable');
    }
  }

  /** Pairs with a code from `tapnote pair` or the Inbox. Throws a readable error. */
  async pair(input: { address: string; code: string; name: string; platform: string }): Promise<void> {
    const address = parseAddress(input.address);
    if (!address) throw new Error('That address does not look right. Example: 127.0.0.1:4711');
    const code = input.code.replace(/\D/g, '');
    if (code.length !== 6) throw new Error('The pairing code has 6 digits.');
    const client = this.makeClient(address);
    try {
      await client.pair({ code, name: input.name, platform: input.platform });
    } catch (e) {
      if (e instanceof TapnoteRequestError && e.unreachable) {
        throw new Error(`tapnote is not answering at ${formatAddress(address)}. Is it running?`);
      }
      throw e;
    }
    this.client = client;
    this.state = 'unpaired';
    this.pages = [];
    this.project = '';
    // Never leave a previous daemon's key associated with a new address.
    await this.storage.setItem(STORAGE_KEYS.key, '');
    await this.storage.setItem(STORAGE_KEYS.address, formatAddress(address));
    await this.storage.setItem(STORAGE_KEYS.key, client.key ?? '');
    const state = await this.refresh();
    if (state !== 'paired') throw new Error('Could not verify pairing. Check the daemon and try again.');
  }
}

/** The note target for what was tapped, with the page from the flow when one matches. */
export function buildTarget(
  described: Described,
  pages: FlowPage[],
  options: { platform: string; path?: string | undefined },
): NoteTarget {
  const page =
    (options.path ? pageForPath(pages, options.path) : undefined) ?? pageForFiles(pages, described.files);
  return {
    ...(page ? { page: page.id } : {}),
    ...(described.component ? { component: described.component } : {}),
    ...(described.source ? { source: described.source } : {}),
    ...(described.selector ? { selector: described.selector } : {}),
    platform: options.platform,
  };
}

/** Short `file:line` for the note panel, such as `PayScreen.tsx:12`. */
export function shortSource(described: Described): string | undefined {
  const s = described.source;
  if (!s) return undefined;
  const name = s.file.replaceAll('\\', '/').split('/').pop() ?? s.file;
  return s.line ? `${name}:${s.line}` : name;
}

/**
 * Two-finger long press: starts when a second finger lands, fires after `delayMs` unless the
 * fingers lift or move more than `slop` points.
 */
export class TwoFingerPress {
  private blocked = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private start: { x: number; y: number }[] = [];

  constructor(
    private readonly onPress: () => void,
    private readonly delayMs = 600,
    private readonly slop = 12,
  ) {}

  touches(points: { x: number; y: number }[]): void {
    if (points.length !== 2) {
      this.cancel();
      this.blocked = points.length > 2;
      return;
    }
    if (this.blocked) return;
    if (!this.timer) {
      this.start = points.map((p) => ({ ...p }));
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.blocked = true;
        this.onPress();
      }, this.delayMs);
      return;
    }
    const moved = points.some((p, i) => {
      const s = this.start[i];
      return !s || Math.hypot(p.x - s.x, p.y - s.y) > this.slop;
    });
    if (moved) {
      this.cancel();
      this.blocked = true;
    }
  }

  cancel(): void {
    this.blocked = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

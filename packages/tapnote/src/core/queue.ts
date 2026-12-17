import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseOrThrow } from './config.js';
import { TapnoteError } from './errors.js';
import { readJson, writeJson } from './fs.js';
import { type TapnotePaths, tapnotePaths } from './paths.js';
import { NewNote, Note, type NoteStatus, type Proof } from './schema.js';

const SHOT_FILE = /^shots\/shot-\d+-[a-f0-9]{8}\.(png|jpg|webp)$/;
/** Every image a note refers to: the screenshot and the after picture of its proof. */
const shotsOf = (note: Note): string[] =>
  [note.target.screenshot, note.proof?.after].filter((s): s is string => !!s);

export type QueueEvent =
  { type: 'note'; note: Note } | { type: 'removed'; id: number } | { type: 'paused'; paused: boolean };

export type ClaimedNote = Note & { claim: string };
export type ClaimResult =
  | { note: ClaimedNote; resumed: boolean }
  | { note: null; reason: 'empty' | 'paused' }
  | { note: null; reason: 'busy'; runningId: number; runningWorker?: string };

export interface QueueCounts {
  queued: number;
  running: number;
  needs_answer: number;
  done: number;
}

const ORDER: Record<NoteStatus, number> = { running: 0, needs_answer: 1, queued: 2, done: 3 };
/** Status names as the developer reads them in messages. */
const STATUS_WORDS: Record<NoteStatus, string> = {
  queued: 'queued',
  running: 'being worked on',
  needs_answer: 'waiting for an answer',
  done: 'done',
};
const fileName = (id: number) => `${String(id).padStart(4, '0')}.json`;

/**
 * The note queue. One process (the daemon) owns it: every change happens in memory first, so it is
 * atomic, and is then written to `.tapnote/notes/<id>.json` in order.
 *
 * Only one note runs at a time, because two agents editing the same files would conflict.
 */
export class Queue {
  readonly paths: TapnotePaths;
  /** Note files that could not be read, so the developer can be told about them. */
  readonly warnings: string[] = [];
  private readonly notes = new Map<number, Note>();
  // The single running note has a private credential kept out of events and files.
  private activeClaim: string | undefined;
  private readonly events = new EventEmitter();
  /** Notes whose file must be written (or removed) on the next flush. */
  private readonly dirty = new Set<number>();
  /** Only clean up daemon-generated files whose notes have been explicitly removed. */
  private readonly retiredShots = new Set<string>();
  private readonly savedShots = new Map<number, string[]>();
  private writes: Promise<void> = Promise.resolve();
  private retryTimer?: NodeJS.Timeout;
  private retryDelay = 1000;
  private retryEnabled = false;
  private paused: boolean;
  private readonly now: () => Date;

  private constructor(root: string, options: QueueOptions) {
    this.paths = tapnotePaths(root);
    this.paused = !(options.autoRun ?? true);
    this.now = options.now ?? (() => new Date());
    this.events.setMaxListeners(0);
  }

  static async open(root: string, options: QueueOptions = {}): Promise<Queue> {
    const queue = new Queue(root, options);
    await queue.load();
    queue.retryEnabled = true;
    return queue;
  }

  private async load(): Promise<void> {
    await mkdir(this.paths.notesDir, { recursive: true });
    const files = (await readdir(this.paths.notesDir)).filter((f) => /^\d+\.json$/.test(f));
    for (const file of files) {
      try {
        const note = parseOrThrow(Note, await readJson(join(this.paths.notesDir, file)), `notes/${file}`);
        this.notes.set(note.id, note);
        if (shotsOf(note).length) this.savedShots.set(note.id, shotsOf(note));
      } catch (error) {
        this.warnings.push(`Skipped .tapnote/notes/${file}: ${(error as Error).message}`);
      }
    }
    // A note left running belongs to a worker from an earlier run: give it back to the queue.
    for (const note of this.notes.values()) {
      if (note.status === 'running') {
        this.change(note, {
          status: 'queued',
          rank: this.frontRank(),
          worker: undefined,
          startedAt: undefined,
        });
      }
    }
    await this.flush();
  }

  /* ------------------------------------------------------------ reading */

  list(filter: { status?: NoteStatus[] } = {}): Note[] {
    const statuses = filter.status?.length ? new Set(filter.status) : null;
    return [...this.notes.values()]
      .filter((n) => !statuses || statuses.has(n.status))
      .sort((a, b) => {
        if (a.status !== b.status) return ORDER[a.status] - ORDER[b.status];
        if (a.status === 'queued') return a.rank - b.rank;
        if (a.status === 'done') return (b.finishedAt ?? '').localeCompare(a.finishedAt ?? '') || b.id - a.id;
        return a.id - b.id;
      })
      .map((n) => structuredClone(n));
  }

  get(id: number): Note {
    return structuredClone(this.require(id));
  }

  counts(): QueueCounts {
    const counts: QueueCounts = { queued: 0, running: 0, needs_answer: 0, done: 0 };
    for (const n of this.notes.values()) counts[n.status]++;
    return counts;
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** Subscribes to changes. Returns a function that unsubscribes. */
  subscribe(listener: (event: QueueEvent) => void): () => void {
    this.events.on('event', listener);
    return () => this.events.off('event', listener);
  }

  /* ------------------------------------------------------------ writing */

  async add(input: NewNote): Promise<Note> {
    const data = parseOrThrow(NewNote, input, 'Note');
    const time = this.stamp();
    const id = Math.max(0, ...this.notes.keys()) + 1;
    const note: Note = {
      id,
      text: data.text,
      status: 'queued',
      rank: data.priority === 'next' ? this.frontRank() : this.backRank(),
      target: data.target ?? {},
      linkTo: data.linkTo,
      exchanges: [],
      createdAt: time,
      updatedAt: time,
    };
    this.notes.set(id, note);
    this.persist(note);
    await this.save(id);
    return structuredClone(note);
  }

  /**
   * Gives the next queued note to `worker` and marks it running, with a new claim id. A worker that
   * sends the claim id of the running note (`resume`) gets that note again. The worker name alone is
   * not enough: two sessions of the same agent have the same name.
   */
  async claim(worker: string, options: { force?: boolean; resume?: string } = {}): Promise<ClaimResult> {
    const running = [...this.notes.values()].find((n) => n.status === 'running');
    if (running) {
      if (options.resume && this.activeClaim === options.resume && running.worker === worker)
        return { note: { ...structuredClone(running), claim: options.resume }, resumed: true };
      return { note: null, reason: 'busy', runningId: running.id, runningWorker: running.worker };
    }
    if (this.paused && !options.force) return { note: null, reason: 'paused' };
    const next = this.list({ status: ['queued'] })[0];
    if (!next) return { note: null, reason: 'empty' };
    const time = this.stamp();
    const claim = randomUUID();
    this.activeClaim = claim;
    const note = this.change(this.require(next.id), {
      status: 'running',
      worker,
      startedAt: time,
    });
    try {
      await this.save(note.id);
    } catch (error) {
      // No worker received the credential. Leave the note available for retry.
      if (this.activeClaim === claim)
        this.change(note, { status: 'queued', worker: undefined, startedAt: undefined });
      throw error;
    }
    // Reassignment can happen during the write.
    this.checkClaim(note.id, claim);
    return { note: { ...structuredClone(note), claim }, resumed: false };
  }

  /** Like `claim`, but waits up to `timeoutMs` for a note to become available. */
  async waitAndClaim(
    worker: string,
    options: {
      timeoutMs: number;
      signal?: AbortSignal;
      force?: boolean;
      resume?: string;
      beforeClaim?: () => Promise<void>;
    },
  ): Promise<ClaimResult> {
    const deadline = Date.now() + options.timeoutMs;
    for (;;) {
      if (options.beforeClaim) await options.beforeClaim();
      if (options.signal?.aborted) return { note: null, reason: 'empty' };
      const result = await this.claim(worker, options);
      const left = deadline - Date.now();
      if (result.note || left <= 0) return result;
      await this.nextEvent(left, options.signal);
    }
  }

  async complete(
    id: number,
    result: { summary: string; filesChanged?: string[] },
    claim?: string,
  ): Promise<Note> {
    const note = this.requireClaim(this.requireStatus(id, ['running'], 'complete'), claim);
    const summary = result.summary.trim() || 'Done';
    this.dropProof(note);
    this.change(note, {
      status: 'done',
      finishedAt: this.stamp(),
      result: { summary, filesChanged: [...new Set(result.filesChanged ?? [])] },
    });
    await this.save(id);
    return structuredClone(note);
  }

  /** The worker needs a decision. The note waits for the developer and the queue moves on. */
  async ask(id: number, question: string, claim?: string): Promise<Note> {
    const note = this.requireClaim(this.requireStatus(id, ['running'], 'ask about'), claim);
    const text = question.trim();
    if (!text) throw new TapnoteError('INVALID', 'The question is empty.');
    this.change(note, {
      status: 'needs_answer',
      exchanges: [...note.exchanges, { question: text, askedAt: this.stamp() }],
      worker: undefined,
    });
    await this.save(id);
    return structuredClone(note);
  }

  /** Answers the open question and puts the note at the front of the queue. */
  async reply(id: number, answer: string): Promise<Note> {
    const note = this.requireStatus(id, ['needs_answer'], 'answer');
    const text = answer.trim();
    if (!text) throw new TapnoteError('INVALID', 'The answer is empty.');
    const exchanges = [...note.exchanges];
    const last = exchanges.at(-1);
    if (last && !last.answer)
      exchanges[exchanges.length - 1] = { ...last, answer: text, answeredAt: this.stamp() };
    this.change(note, { status: 'queued', exchanges, rank: this.frontRank() });
    await this.save(id);
    return structuredClone(note);
  }

  /**
   * Puts a running, waiting or finished note back in the queue, at the front. A worker giving its own
   * note back sends its claim id: if the note is no longer its own, nothing changes.
   */
  async requeue(id: number, claim?: string): Promise<Note> {
    const note = this.require(id);
    const notMine = note.status !== 'running' || this.activeClaim !== claim;
    if (claim !== undefined && notMine) return structuredClone(note);
    if (note.status === 'queued') return structuredClone(note);
    this.dropProof(note);
    this.change(note, {
      status: 'queued',
      rank: this.frontRank(),
      worker: undefined,
      startedAt: undefined,
      finishedAt: undefined,
      result: undefined,
    });
    await this.save(id);
    return structuredClone(note);
  }

  /**
   * The developer rejects a finished note's result. The rejected attempt and the developer's
   * feedback go into the note's history, so the next worker undoes it and tries again.
   */
  async redo(id: number, feedback?: string): Promise<Note> {
    const note = this.requireStatus(id, ['done'], 'redo');
    const files = note.result?.filesChanged ?? [];
    const summary = note.result?.summary?.trim();
    const question = [
      'The developer rejected the previous attempt and asked for a redo.',
      summary ? `Previous result: ${summary}` : '',
      files.length ? `Files it changed: ${files.join(', ')}` : '',
      'Undo those changes (only the parts made for this note), then do the request again a different way.',
    ]
      .filter(Boolean)
      .join('\n');
    const stamp = this.stamp();
    this.dropProof(note);
    this.change(note, {
      status: 'queued',
      rank: this.frontRank(),
      exchanges: [
        ...note.exchanges,
        { question, answer: feedback?.trim() || 'No extra feedback.', askedAt: stamp, answeredAt: stamp },
      ],
      worker: undefined,
      startedAt: undefined,
      finishedAt: undefined,
      result: undefined,
    });
    await this.save(id);
    return structuredClone(note);
  }

  /**
   * Stores the before-and-after check of a done note. `after` is a screenshot the daemon already
   * saved; the previous one is deleted. `afterNote` marks a recheck made because that later note
   * finished.
   */
  async setProof(
    id: number,
    { after, found, afterNote }: { after?: string; found: boolean; afterNote?: number },
  ): Promise<Note> {
    const note = this.requireStatus(id, ['done'], 'check');
    if (after && !SHOT_FILE.test(after))
      throw new TapnoteError('INVALID', 'The after screenshot is not one the daemon saved.');
    if (afterNote !== undefined && (afterNote === id || !this.notes.has(afterNote)))
      throw new TapnoteError('INVALID', `Note #${afterNote} cannot be the later note of this check.`);
    // Element memory: an element that was there before and is gone after a later note was broken by it.
    const previous = note.proof;
    const brokenBy = found ? undefined : previous?.found ? afterNote : previous?.brokenBy;
    this.dropProof(note);
    const proof: Proof = { found, capturedAt: this.stamp() };
    if (after) proof.after = after;
    if (brokenBy !== undefined) proof.brokenBy = brokenBy;
    this.change(note, { proof });
    await this.save(id);
    return structuredClone(note);
  }

  async moveToFront(id: number): Promise<Note> {
    const note = this.requireStatus(id, ['queued'], 'move');
    this.change(note, { rank: this.frontRank(note.id) });
    await this.save(id);
    return structuredClone(note);
  }

  async remove(id: number): Promise<void> {
    const note = this.require(id);
    if (note.status === 'running') {
      throw new TapnoteError(
        'CONFLICT',
        `Note #${id} is being worked on. Requeue it or wait until it finishes.`,
      );
    }
    this.notes.delete(id);
    for (const shot of shotsOf(note)) this.retire(shot);
    this.dirty.add(id);
    this.emit({ type: 'removed', id });
    await this.save(id);
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.emit({ type: 'paused', paused });
  }

  /**
   * Writes every change so far to disk. Rejects if a file could not be written; that note stays
   * marked, so the next flush tries again once the disk works.
   */
  flush(): Promise<void> {
    return this.save();
  }

  /** Stop background retries before the daemon releases this project. */
  close(): Promise<void> {
    this.retryEnabled = false;
    clearTimeout(this.retryTimer);
    return this.flush();
  }

  private save(changedId?: number): Promise<void> {
    // Runs after the previous flush, whether it worked or not, so one failure doesn't block the rest.
    this.writes = this.writes.catch(() => {}).then(() => this.writeDirty(changedId));
    return this.writes;
  }

  private async writeDirty(changedId?: number): Promise<void> {
    const failed: string[] = [];
    for (const id of [...this.dirty]) {
      this.dirty.delete(id);
      const file = join(this.paths.notesDir, fileName(id));
      const note = this.notes.get(id);
      try {
        // Writes the note as it is now, so a retry never brings back an older version.
        if (!note) await rm(file, { force: true });
        else await writeJson(file, structuredClone(note));
        if (note && shotsOf(note).length) this.savedShots.set(id, shotsOf(note));
        else this.savedShots.delete(id);
      } catch (error) {
        this.dirty.add(id);
        // A mutation reports only its own failure. Explicit flushes report every failure.
        if (changedId === undefined || changedId === id)
          failed.push(`${fileName(id)}: ${(error as Error).message}`);
      }
    }
    // A failed deletion may still reference the image on disk, even after the ID is reused.
    for (const shot of [...this.retiredShots]) {
      if ([...this.notes.values()].some((note) => shotsOf(note).includes(shot))) {
        this.retiredShots.delete(shot);
        continue;
      }
      if ([...this.savedShots.values()].some((shots) => shots.includes(shot))) continue;
      try {
        await rm(join(this.paths.dir, shot), { force: true });
        this.retiredShots.delete(shot);
      } catch (error) {
        if (changedId === undefined) failed.push(`${shot}: ${(error as Error).message}`);
      }
    }
    if (!this.dirty.size && !this.retiredShots.size) {
      clearTimeout(this.retryTimer);
      delete this.retryTimer;
      this.retryDelay = 1000;
    } else if (this.retryEnabled && !this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        delete this.retryTimer;
        this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
        // A failed flush keeps the IDs pending and schedules the next attempt.
        void this.flush().catch(() => {});
      }, this.retryDelay).unref();
    }
    if (failed.length) {
      throw new TapnoteError(
        'IO_ERROR',
        `Pending changes in .tapnote could not be saved or removed (${failed.join('; ')}).` +
          (this.retryEnabled ? ' Tapnote will retry automatically.' : ''),
      );
    }
  }

  /* ------------------------------------------------------------ helpers */

  private require(id: number): Note {
    const note = this.notes.get(id);
    if (!note) throw new TapnoteError('NOT_FOUND', `There is no note #${id}.`);
    return note;
  }

  private requireStatus(id: number, allowed: NoteStatus[], verb: string): Note {
    const note = this.require(id);
    if (!allowed.includes(note.status)) {
      throw new TapnoteError(
        'CONFLICT',
        `Can't ${verb} note #${id}: it is ${STATUS_WORDS[note.status]}, not ${allowed.map((s) => STATUS_WORDS[s]).join(' or ')}.`,
      );
    }
    return note;
  }

  checkClaim(id: number, claim: string | undefined): void {
    this.requireClaim(this.requireStatus(id, ['running'], 'work on'), claim);
  }

  private requireClaim(note: Note, claim: string | undefined): Note {
    if (!claim || claim !== this.activeClaim) {
      throw new TapnoteError(
        'CONFLICT',
        `Note #${note.id} is no longer yours: it was put back in the queue or given to another worker (${note.worker ?? 'unknown'}) after you took it. Nothing was saved. Call next_note to go on.`,
      );
    }
    return note;
  }

  private retire(shot: string): void {
    if (SHOT_FILE.test(shot)) this.retiredShots.add(shot);
  }

  /** Forgets a note's proof and deletes its picture once the note is saved without it. */
  private dropProof(note: Note): void {
    if (note.proof?.after) this.retire(note.proof.after);
    delete note.proof;
  }

  private change(note: Note, patch: Partial<Note>): Note {
    if (note.status === 'running' && patch.status && patch.status !== 'running') this.activeClaim = undefined;
    Object.assign(note, patch, { updatedAt: this.stamp() });
    const record = note as Record<string, unknown>;
    for (const key of Object.keys(record)) if (record[key] === undefined) delete record[key];
    this.persist(note);
    return note;
  }

  private persist(note: Note): void {
    this.dirty.add(note.id);
    this.emit({ type: 'note', note: structuredClone(note) });
  }

  private emit(event: QueueEvent): void {
    this.events.emit('event', event);
  }

  private frontRank(exceptId?: number): number {
    const ranks = [...this.notes.values()]
      .filter((n) => n.status === 'queued' && n.id !== exceptId)
      .map((n) => n.rank);
    return ranks.length ? Math.min(...ranks) - 1 : this.backRank();
  }

  private backRank(): number {
    const ranks = [...this.notes.values()].map((n) => n.rank);
    return ranks.length ? Math.max(...ranks) + 1 : 0;
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private nextEvent(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    // An already-aborted signal never fires 'abort' again, so check it first.
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        unsubscribe();
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      const unsubscribe = this.subscribe(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

export interface QueueOptions {
  /** Defaults to true. When false, workers only get a note with `force`. */
  autoRun?: boolean;
  now?: () => Date;
}

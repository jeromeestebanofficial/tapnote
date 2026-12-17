import { mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTapnoteError } from '../src/core/errors.js';
import { tapnotePaths } from '../src/core/paths.js';
import { Queue } from '../src/core/queue.js';
import { type TempProject, tempProject } from './helpers.js';

let project: TempProject;
beforeEach(async () => {
  project = await tempProject();
});
afterEach(async () => {
  await project.cleanup();
});

describe('Queue', () => {
  it('adds notes in order and puts "next" notes at the front', async () => {
    const queue = await Queue.open(project.root);
    const a = await queue.add({ text: 'first' });
    const b = await queue.add({ text: 'second' });
    const c = await queue.add({ text: 'urgent', priority: 'next' });
    expect([a.id, b.id, c.id]).toEqual([1, 2, 3]);
    expect(queue.list().map((n) => n.text)).toEqual(['urgent', 'first', 'second']);
  });

  it('names statuses in plain words when a note is in the wrong state', async () => {
    const queue = await Queue.open(project.root);
    const note = await queue.add({ text: 'first' });
    await expect(queue.reply(note.id, 'an answer')).rejects.toThrow(
      `Can't answer note #${note.id}: it is queued, not waiting for an answer.`,
    );
  });

  it('rejects an empty note', async () => {
    const queue = await Queue.open(project.root);
    await expect(queue.add({ text: '   ' })).rejects.toSatisfy((e) => isTapnoteError(e, 'INVALID'));
  });

  it('runs one note at a time and lets the worker with the claim id resume it', async () => {
    const queue = await Queue.open(project.root);
    await queue.add({ text: 'one' });
    await queue.add({ text: 'two' });

    const first = await queue.claim('claude-code');
    expect(first.note?.text).toBe('one');
    expect(first.note?.status).toBe('running');
    expect(first.note?.claim).toMatch(/^[\w-]{20,}$/);

    const again = await queue.claim('claude-code', { resume: first.note?.claim });
    expect(again).toMatchObject({ resumed: true, note: { id: first.note?.id } });

    // Another session of the same agent has the same name, but not the claim id.
    const sameName = await queue.claim('claude-code');
    expect(sameName).toMatchObject({ note: null, reason: 'busy', runningId: first.note?.id });
    const other = await queue.claim('codex', { resume: 'made-up' });
    expect(other).toMatchObject({ note: null, reason: 'busy', runningId: first.note?.id });
  });

  it('refuses a result from a worker whose note was given to someone else', async () => {
    const queue = await Queue.open(project.root);
    const note = await queue.add({ text: 'one' });
    const a = await queue.claim('a');
    await expect(queue.complete(note.id, { summary: 'no claim' })).rejects.toSatisfy((e) =>
      isTapnoteError(e, 'CONFLICT'),
    );
    await queue.requeue(note.id); // the developer takes it back
    const b = await queue.claim('b');
    expect(b.note?.claim).not.toBe(a.note?.claim);

    await expect(queue.complete(note.id, { summary: 'stale' }, a.note?.claim)).rejects.toThrow(
      /no longer yours/,
    );
    await expect(queue.ask(note.id, 'stale?', a.note?.claim)).rejects.toSatisfy((e) =>
      isTapnoteError(e, 'CONFLICT'),
    );
    // A stale worker giving the note back changes nothing.
    expect((await queue.requeue(note.id, a.note?.claim)).status).toBe('running');

    const done = await queue.complete(note.id, { summary: 'fresh' }, b.note?.claim);
    expect(done).toMatchObject({ status: 'done', result: { summary: 'fresh' } });
    expect(done).not.toHaveProperty('claim');
  });

  it('redoes a finished note with the rejected attempt and feedback in its history', async () => {
    const queue = await Queue.open(project.root);
    const other = await queue.add({ text: 'other' });
    const note = await queue.add({ text: 'make it blue' });
    await expect(queue.redo(note.id)).rejects.toSatisfy((e) => isTapnoteError(e, 'CONFLICT'));
    await queue.moveToFront(note.id);
    const { note: claimed } = await queue.claim('a');
    await queue.complete(note.id, { summary: 'Made it red', filesChanged: ['src/a.css'] }, claimed?.claim);

    const redone = await queue.redo(note.id, '  Blue, not red  ');
    expect(redone).toMatchObject({ status: 'queued' });
    expect(redone.result).toBeUndefined();
    expect(redone.rank).toBeLessThan(queue.get(other.id).rank);
    const last = redone.exchanges.at(-1);
    expect(last?.question).toContain('Made it red');
    expect(last?.question).toContain('src/a.css');
    expect(last?.answer).toBe('Blue, not red');
    expect((await queue.claim('b')).note?.id).toBe(note.id);
  });

  it('remembers which later note made a checked element disappear', async () => {
    const queue = await Queue.open(project.root);
    const done = async (text: string) => {
      const note = await queue.add({ text });
      const { note: claimed } = await queue.claim('a');
      return queue.complete(note.id, { summary: 'ok' }, claimed?.claim);
    };
    const first = await done('round the button');
    const later = await done('tidy the header');

    await expect(queue.setProof(first.id, { found: true, afterNote: first.id })).rejects.toSatisfy((e) =>
      isTapnoteError(e, 'INVALID'),
    );
    await expect(queue.setProof(first.id, { found: true, afterNote: 99 })).rejects.toSatisfy((e) =>
      isTapnoteError(e, 'INVALID'),
    );
    // Never found: nothing to blame on a later note.
    expect(
      (await queue.setProof(first.id, { found: false, afterNote: later.id })).proof?.brokenBy,
    ).toBeUndefined();
    await queue.setProof(first.id, { found: true });
    expect((await queue.setProof(first.id, { found: false, afterNote: later.id })).proof?.brokenBy).toBe(
      later.id,
    );
    // Still missing on a plain check: the note that broke it is kept.
    expect((await queue.setProof(first.id, { found: false })).proof?.brokenBy).toBe(later.id);
    expect((await queue.setProof(first.id, { found: true })).proof?.brokenBy).toBeUndefined();
    // A plain check after a found one does not blame anyone.
    expect((await queue.setProof(first.id, { found: false })).proof?.brokenBy).toBeUndefined();
  });

  it('keeps the credential private even during reassignment before a flush finishes', async () => {
    const queue = await Queue.open(project.root);
    const { id } = await queue.add({ text: 'one' });
    const events: unknown[] = [];
    queue.subscribe((event) => events.push(event));
    const stale = queue.claim('same');
    const reset = queue.requeue(id);
    const fresh = queue.claim('same');
    await expect(stale).rejects.toSatisfy((e) => isTapnoteError(e, 'CONFLICT'));
    expect(await reset).not.toHaveProperty('claim');
    const { note } = await fresh;
    if (!note) throw new Error('Expected a fresh claim');
    expect(await queue.claim('other', { resume: note.claim })).toMatchObject({ reason: 'busy' });
    expect(JSON.stringify(events)).not.toContain(note.claim);
    const file = join(tapnotePaths(project.root).notesDir, '0001.json');
    expect(await readFile(file, 'utf8')).not.toContain(note.claim);
  });

  it('keeps saving after a failed write, and writes the failed note again', async () => {
    const queue = await Queue.open(project.root);
    const { notesDir } = tapnotePaths(project.root);
    const a = await queue.add({ text: 'one' });
    // Break the notes folder: put a file where it should be.
    await rename(notesDir, `${notesDir}-away`);
    await writeFile(notesDir, 'not a folder', 'utf8');
    await expect(queue.claim('worker')).rejects.toSatisfy((e) => isTapnoteError(e, 'IO_ERROR'));
    expect(queue.get(a.id).status).toBe('queued');
    await expect(queue.add({ text: 'two' })).rejects.toSatisfy((e) => isTapnoteError(e, 'IO_ERROR'));
    await expect(queue.moveToFront(a.id)).rejects.toSatisfy((e) => isTapnoteError(e, 'IO_ERROR'));

    // The disk works again: the next change saves, and so do the earlier ones.
    await rm(notesDir);
    await rename(`${notesDir}-away`, notesDir);
    await queue.add({ text: 'three' });
    const saved = await Promise.all(
      [1, 2, 3].map(async (i) => JSON.parse(await readFile(join(notesDir, `000${i}.json`), 'utf8')).text),
    );
    expect(saved).toEqual(['one', 'two', 'three']);
    // The moved-to-front change of note 1, made while the disk was broken, was saved too.
    const reopened = await Queue.open(project.root);
    expect(reopened.list().map((n) => n.text)).toEqual(['one', 'two', 'three']);
    expect(reopened.get(a.id).rank).toBe(queue.get(a.id).rank);
  });

  it('recovers a failed completion on shutdown without replaying the work after restart', async () => {
    const queue = await Queue.open(project.root);
    const first = await queue.add({ text: 'completed work' });
    const second = await queue.add({ text: 'next job' });
    const { note } = await queue.claim('worker');
    if (!note) throw new Error('Expected a claim');
    const { notesDir } = queue.paths;
    const result = { summary: 'finished', filesChanged: ['one.ts'] };
    await rename(notesDir, `${notesDir}-away`);
    await writeFile(notesDir, 'blocked');
    try {
      await expect(queue.complete(first.id, result, note.claim)).rejects.toMatchObject({ code: 'IO_ERROR' });
      expect(queue.get(first.id)).toMatchObject({ status: 'done', result });
      expect((await queue.requeue(first.id, note.claim)).status).toBe('done');
    } finally {
      await rm(notesDir);
      await rename(`${notesDir}-away`, notesDir);
      await queue.close();
    }
    const reopened = await Queue.open(project.root);
    expect(reopened.get(first.id)).toMatchObject({ status: 'done', result });
    expect((await reopened.claim('worker')).note?.id).toBe(second.id);
  });

  it('invalidates the old claim when the same worker reclaims a note after restart', async () => {
    const queue = await Queue.open(project.root);
    const { id } = await queue.add({ text: 'interrupted' });
    const { note: old } = await queue.claim('same');
    if (!old) throw new Error('Expected an initial claim');
    await queue.close();
    const reopened = await Queue.open(project.root);
    const fresh = await reopened.claim('same', { resume: old.claim });
    expect(fresh).toMatchObject({ resumed: false, note: { id } });
    expect(fresh.note?.claim).not.toBe(old.claim);
    await expect(reopened.ask(id, 'late', old.claim)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(reopened.complete(id, { summary: 'late' }, old.claim)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(await reopened.complete(id, { summary: 'current' }, fresh.note?.claim)).toMatchObject({
      status: 'done',
      exchanges: [],
      result: { summary: 'current' },
    });
  });

  it('isolates a failed deletion from other saves and retries it on flush', async () => {
    const queue = await Queue.open(project.root);
    const a = await queue.add({ text: 'delete' });
    const b = await queue.add({ text: 'keep' });
    const file = join(queue.paths.notesDir, '0001.json');
    await rename(file, `${file}.bak`);
    await mkdir(file);
    try {
      await expect(queue.remove(a.id)).rejects.toMatchObject({ code: 'IO_ERROR' });
      await expect(queue.flush()).rejects.toMatchObject({ code: 'IO_ERROR' });
      const claimed = await queue.claim('worker');
      expect(claimed.note?.id).toBe(b.id);
      await queue.complete(b.id, { summary: 'saved' }, claimed.note?.claim);
      const saved = await readFile(join(queue.paths.notesDir, '0002.json'), 'utf8');
      expect(JSON.parse(saved).status).toBe('done');
    } finally {
      await rmdir(file);
      await rename(`${file}.bak`, file);
      await queue.close();
    }
    const reopened = await Queue.open(project.root);
    expect(reopened.list().map((note) => note.id)).toEqual([b.id]);
  });

  it('persists the replacement when a failed delete is superseded by a new note', async () => {
    const queue = await Queue.open(project.root);
    const { notesDir } = queue.paths;
    const old = await queue.add({ text: 'old' });
    const file = join(notesDir, '0001.json');
    await rename(file, `${file}.bak`);
    await mkdir(file);
    // Freeze the background retry so restoring the fixture cannot overwrite a
    // successful retry between rmdir and rename on slow Windows filesystems.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await expect(queue.remove(old.id)).rejects.toMatchObject({ code: 'IO_ERROR' });
      await expect(queue.add({ text: 'replacement' })).rejects.toMatchObject({ code: 'IO_ERROR' });
    } finally {
      try {
        await rmdir(file);
        await rename(`${file}.bak`, file);
        await queue.close();
      } finally {
        vi.useRealTimers();
      }
    }
    expect((await Queue.open(project.root)).get(old.id).text).toBe('replacement');
  });

  it('hands out nothing while paused, unless forced', async () => {
    const queue = await Queue.open(project.root, { autoRun: false });
    await queue.add({ text: 'one' });
    expect(await queue.claim('w')).toMatchObject({ note: null, reason: 'paused' });
    expect((await queue.claim('w', { force: true })).note?.text).toBe('one');
  });

  it('completes a running note and records the files changed', async () => {
    const queue = await Queue.open(project.root);
    const note = await queue.add({ text: 'one' });
    await expect(queue.complete(note.id, { summary: 'x' })).rejects.toSatisfy((e) =>
      isTapnoteError(e, 'CONFLICT'),
    );

    const { note: claimed } = await queue.claim('w');
    const done = await queue.complete(
      note.id,
      { summary: 'Made it', filesChanged: ['a.ts', 'a.ts', 'b.ts'] },
      claimed?.claim,
    );
    expect(done.status).toBe('done');
    expect(done.result).toEqual({ summary: 'Made it', filesChanged: ['a.ts', 'b.ts'] });
    expect(done.finishedAt).toBeTruthy();
    expect(queue.counts()).toEqual({ queued: 0, running: 0, needs_answer: 0, done: 1 });
  });

  it('parks unclear notes, moves on, and puts answered notes at the front', async () => {
    const queue = await Queue.open(project.root);
    const vague = await queue.add({ text: 'change this' });
    const clear = await queue.add({ text: 'make it green' });

    const first = await queue.claim('w');
    const asked = await queue.ask(vague.id, 'Change what?', first.note?.claim);
    expect(asked.status).toBe('needs_answer');
    expect(asked.worker).toBeUndefined();

    // The queue keeps going with the next note.
    const second = await queue.claim('w');
    expect(second.note?.id).toBe(clear.id);
    await queue.complete(clear.id, { summary: 'ok' }, second.note?.claim);

    const later = await queue.add({ text: 'later' });
    const answered = await queue.reply(vague.id, 'The label');
    expect(answered.status).toBe('queued');
    expect(answered.exchanges).toEqual([
      expect.objectContaining({ question: 'Change what?', answer: 'The label' }),
    ]);
    expect(queue.list({ status: ['queued'] }).map((n) => n.id)).toEqual([vague.id, later.id]);
  });

  it('saves notes to disk and gives running notes back to the queue on restart', async () => {
    const first = await Queue.open(project.root);
    const a = await first.add({
      text: 'one',
      target: { component: 'PayButton', source: { file: 'src/Pay.tsx', line: 4 } },
    });
    await first.add({ text: 'two' });
    await first.claim('w');

    const reopened = await Queue.open(project.root);
    const note = reopened.get(a.id);
    expect(note.status).toBe('queued');
    expect(note.worker).toBeUndefined();
    expect(note.target).toEqual({ component: 'PayButton', source: { file: 'src/Pay.tsx', line: 4 } });
    expect(reopened.list({ status: ['queued'] })[0]?.id).toBe(a.id);
  });

  it('skips unreadable note files with a warning', async () => {
    await writeFile(join(tapnotePaths(project.root).notesDir, '0007.json'), '{ broken', 'utf8');
    const queue = await Queue.open(project.root);
    expect(queue.list()).toEqual([]);
    expect(queue.warnings[0]).toContain('0007.json');
  });

  it('waits for a note to arrive', async () => {
    const queue = await Queue.open(project.root);
    const waiting = queue.waitAndClaim('w', { timeoutMs: 2000 });
    setTimeout(() => void queue.add({ text: 'arrived' }), 50);
    expect((await waiting).note?.text).toBe('arrived');
  });

  it('stops waiting at the timeout or when aborted', async () => {
    const queue = await Queue.open(project.root);
    expect(await queue.waitAndClaim('w', { timeoutMs: 30 })).toMatchObject({ note: null, reason: 'empty' });

    const controller = new AbortController();
    const waiting = queue.waitAndClaim('w', { timeoutMs: 5000, signal: controller.signal });
    controller.abort();
    expect(await waiting).toMatchObject({ note: null });
    await queue.add({ text: 'not claimed by the aborted wait' });
    expect(queue.counts().queued).toBe(1);
  });

  it('will not remove a running note', async () => {
    const queue = await Queue.open(project.root);
    const note = await queue.add({ text: 'one' });
    await queue.claim('w');
    await expect(queue.remove(note.id)).rejects.toSatisfy((e) => isTapnoteError(e, 'CONFLICT'));
    await queue.requeue(note.id);
    await queue.remove(note.id);
    expect(queue.list()).toEqual([]);
    expect((await Queue.open(project.root)).list()).toEqual([]);
  });
});

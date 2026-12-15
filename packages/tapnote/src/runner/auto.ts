import type { ClaimedNote, Queue } from '../core/queue.js';
import { clip } from '../core/worker-limits.js';
import type { TapnoteClient } from '../daemon/client.js';
import type { CodexSession } from './codex.js';
import { changedBetween, snapshotWorkingTree } from './git.js';
import { AgentOutput, completion, outputRelay } from './output.js';
import { buildHeadlessPrompt } from './runner.js';

/** Only next_note waits while idle. The app server starts one model turn per owned claim. */
export class AutoCodex {
  state: 'connecting' | 'listening' | 'working' | 'stopping' = 'connecting';
  private note?: ClaimedNote;
  private ended = false;
  constructor(
    readonly session: Pick<CodexSession, 'id' | 'connect' | 'close' | 'turn' | 'tool'>,
    private readonly root: string,
    private readonly queue: Queue,
    private readonly client: TapnoteClient,
  ) {}
  accepts(id?: string) {
    return !this.ended && this.state === 'listening' && this.session.id === id;
  }
  take(note: ClaimedNote) {
    this.note = note;
    this.state = 'working';
  }
  stop() {
    this.ended = true;
    this.state = 'stopping';
    this.session.close();
  }
  private async next() {
    this.state = 'listening';
    await this.session.tool('next_note', { wait_seconds: 12 });
    return this.note;
  }
  async run() {
    const { session, queue } = this;
    const unsubscribe = queue.subscribe((event) => {
      if (!this.note || this.state !== 'working') return;
      if (
        (event.type === 'removed' && event.id === this.note.id) ||
        (event.type === 'note' && event.note.id === this.note.id && event.note.status === 'queued')
      ) {
        session.close(new Error('Note removed or reassigned. Codex auto stopped.'));
      }
    });
    try {
      await session.connect();
      while (!this.ended) {
        const note = await this.next();
        if (!note) continue;
        const prompt = buildHeadlessPrompt(note, await this.client.getFlow());
        const before = await snapshotWorkingTree(this.root);
        queue.checkClaim(note.id, note.claim);
        if (this.ended) throw new Error('Stopped before editing.');
        const relay = outputRelay(this.client, note.id, note.claim);
        const text = await session.turn(prompt, (chunk) => relay.push(chunk)).finally(() => relay.close());
        queue.checkClaim(note.id, note.claim);
        const output = new AgentOutput();
        output.push('stdout', text);
        output.finishLine('stdout');
        if (output.question) {
          await session.tool('ask_question', { id: note.id, question: output.question });
        } else if (output.summary) {
          const files = changedBetween(before, await snapshotWorkingTree(this.root));
          const report = completion(output.summary, files);
          await session.tool('complete_note', {
            id: note.id,
            summary: report.summary,
            files_changed: report.filesChanged,
          });
        } else {
          throw new Error(`Codex did not confirm completion. ${clip(text, 300)}`);
        }
        this.note = undefined;
      }
    } catch (error) {
      const reason = clip(error instanceof Error ? error.message : 'Codex disconnected.', 500);
      if (this.note) {
        const { id, claim } = this.note;
        try {
          queue.checkClaim(id, claim);
        } catch {
          throw error;
        }
        await queue.ask(id, `Codex auto stopped. ${reason} Review any edits before retrying.`, claim);
      }
      if (!this.ended) throw error;
    } finally {
      unsubscribe();
      this.stop();
    }
  }
}

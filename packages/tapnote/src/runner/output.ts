import {
  clip,
  MAX_FILES,
  MAX_PATH,
  MAX_QUESTION,
  MAX_SUMMARY,
  OUTPUT_LIMIT,
  tail,
} from '../core/worker-limits.js';
import type { TapnoteClient } from '../daemon/client.js';

export const QUESTION_PREFIX = 'TAPNOTE_QUESTION:';
export const SUMMARY_PREFIX = 'TAPNOTE_SUMMARY:';

/** Keep the beginning of each line for markers, independently of the rolling log tail. */
export class AgentOutput {
  log = '';
  question?: string;
  summary?: string;
  private lines = { stdout: '', stderr: '' };

  push(stream: 'stdout' | 'stderr', chunk: string) {
    this.log = tail(this.log + chunk, OUTPUT_LIMIT);
    let start = 0;
    for (;;) {
      const end = chunk.indexOf('\n', start);
      const room = MAX_QUESTION + 256 - this.lines[stream].length;
      if (room > 0)
        this.lines[stream] += chunk.slice(start, Math.min(start + room, end < 0 ? chunk.length : end));
      if (end < 0) break;
      this.finishLine(stream);
      start = end + 1;
    }
  }

  finishLine(stream: 'stdout' | 'stderr') {
    const line = this.lines[stream].replace(/^[\s*`>_-]+/, '');
    this.lines[stream] = '';
    const prefix = line.startsWith(QUESTION_PREFIX)
      ? QUESTION_PREFIX
      : line.startsWith(SUMMARY_PREFIX)
        ? SUMMARY_PREFIX
        : undefined;
    if (!prefix) return;
    // Agents sometimes wrap markers in Markdown.
    const value = line.slice(prefix.length).replace(/^[\s*`_]+|[\s*`_]+$/g, '');
    if (!value) return;
    if (prefix === QUESTION_PREFIX) this.question = clip(value, MAX_QUESTION);
    else this.summary = clip(value, MAX_SUMMARY);
  }
}

export function completion(summary: string, paths: string[]) {
  const filesChanged = paths.filter((file) => file.length <= MAX_PATH).slice(0, MAX_FILES);
  const omitted = paths.length - filesChanged.length;
  const suffix = omitted ? ` (${omitted} file paths omitted)` : '';
  return { summary: clip(summary, MAX_SUMMARY - suffix.length) + suffix, filesChanged };
}

/** A slow Inbox can hold at most one request and one pending tail per run. */
export function outputRelay(client: TapnoteClient, id: number, claim: string) {
  let pending = '';
  let sending: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const flush = () => {
    timer = undefined;
    if (sending || !pending) return;
    const chunk = pending;
    pending = '';
    sending = client
      .postOutput(id, chunk, claim)
      .catch(() => {})
      .finally(() => {
        sending = undefined;
        if (pending) timer ??= setTimeout(flush, 300);
      });
  };
  return {
    push(chunk: string) {
      pending = tail(pending + chunk, OUTPUT_LIMIT);
      timer ??= setTimeout(flush, 300);
    },
    async close() {
      await sending;
      clearTimeout(timer);
      flush();
      await sending;
    },
  };
}

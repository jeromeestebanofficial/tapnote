import { type ChildProcess, spawn as spawnPlain } from 'node:child_process';
import { spawn } from 'cross-spawn';
import type { ResolvedWorker } from '../core/config.js';
import { describeNote } from '../core/describe.js';
import { TapnoteError } from '../core/errors.js';
import type { ClaimedNote } from '../core/queue.js';
import type { Flow, Note } from '../core/schema.js';
import { MAX_QUESTION, tail } from '../core/worker-limits.js';
import type { TapnoteClient } from '../daemon/client.js';
import { changedBetween, snapshotWorkingTree } from './git.js';
import { AgentOutput, completion, outputRelay, QUESTION_PREFIX, SUMMARY_PREFIX } from './output.js';

export { QUESTION_PREFIX, SUMMARY_PREFIX };

/** How often the runner checks that its note is still running (the developer may requeue or answer it). */
const WATCH_MS = 1500;

export function buildHeadlessPrompt(note: Note, flow: Flow): string {
  return [
    'The developer left this request with tapnote while using their running app. Handle exactly this one request.',
    '',
    describeNote(note, flow),
    '',
    'Rules:',
    '- Make only the change this request asks for. Do not refactor unrelated code.',
    '- Do not commit, push or change git state.',
    `- If the request is unclear or needs a decision from the developer, do not edit any files, except the redesign drafts the request asks for (draft files under a tapnote-draft or tapnote_draft folder, lines marked // tapnote-draft, and files under .tapnote/proposals/). Print one line that starts with ${QUESTION_PREFIX} followed by your question, then stop.`,
    `- When you are done, print one final line that starts with ${SUMMARY_PREFIX} followed by one sentence about what you changed.`,
  ].join('\n');
}

export type NoteOutcome =
  | { kind: 'done'; summary: string; filesChanged: string[] }
  | { kind: 'question'; question: string }
  | { kind: 'requeued' };

export interface RunnerOptions {
  root: string;
  client: TapnoteClient;
  worker: ResolvedWorker;
  /** Handle at most one note, then return. */
  once?: boolean;
  signal?: AbortSignal;
  /** Seconds to wait for a note per request to the daemon. */
  waitSeconds?: number;
  onEvent?: (event: RunnerEvent) => void;
}

export type RunnerEvent =
  | { type: 'waiting' }
  | { type: 'start'; note: Note }
  | { type: 'output'; note: Note; chunk: string }
  | { type: 'finish'; note: Note; outcome: NoteOutcome };

/**
 * Runs the queue with a command-line agent: for each note it starts the worker command (for example
 * `claude -p` or `codex exec`), writes the prompt to its standard input and records the outcome.
 * A fresh process per note keeps every note's context small.
 */
export async function runWorker(options: RunnerOptions): Promise<{ processed: number }> {
  const { client, signal } = options;
  const emit = options.onEvent ?? (() => {});
  let processed = 0;
  let announcedWaiting = false;

  while (!signal?.aborted) {
    let claim: Awaited<ReturnType<TapnoteClient['claim']>>;
    try {
      claim = await client.claim(
        { worker: options.worker.name, waitSeconds: options.once ? 0 : (options.waitSeconds ?? 30) },
        signal,
      );
    } catch (error) {
      if (signal?.aborted) break;
      throw error;
    }
    if (!claim.note) {
      if (options.once) break;
      if (!announcedWaiting) emit({ type: 'waiting' });
      announcedWaiting = true;
      continue;
    }
    announcedWaiting = false;
    const { claim: credential, ...note } = claim.note;
    if (!credential)
      throw new TapnoteError('WORKER_FAILED', 'Restart the tapnote daemon to enable worker claims.');
    let outcome: NoteOutcome;
    try {
      emit({ type: 'start', note });
      outcome = await processNote(options, claim.note, (chunk) => emit({ type: 'output', note, chunk }));
    } catch (error) {
      if (error instanceof ReportFailure) throw error.cause;
      if (!lostClaim(error)) {
        // A setup failure must not strand a claim. Never release another run's note.
        await client.requeue(note.id, credential).catch(() => {});
        throw error;
      }
      outcome = { kind: 'requeued' };
    }
    emit({ type: 'finish', note, outcome });
    processed++;
    if (options.once) break;
  }
  return { processed };
}

function lostClaim(error: unknown) {
  return error instanceof TapnoteError && (error.code === 'NOT_FOUND' || error.code === 'CONFLICT');
}

/** Work may already have changed files. Never automatically replay it after a reporting error. */
class ReportFailure extends Error {}

async function processNote(options: RunnerOptions, note: ClaimedNote, onOutput: (chunk: string) => void) {
  const { client, root, worker, signal } = options;
  const prompt = buildHeadlessPrompt(note, await client.getFlow());
  const before = await snapshotWorkingTree(root);
  try {
    await client.checkClaim(note.id, note.claim);
  } catch (error) {
    if (
      error instanceof TapnoteError &&
      error.code === 'NOT_FOUND' &&
      error.message.startsWith('No such endpoint')
    ) {
      throw new TapnoteError('WORKER_FAILED', 'Restart the tapnote daemon to enable claim checks.');
    }
    throw error;
  }
  if (signal?.aborted) {
    await client.requeue(note.id, note.claim);
    return { kind: 'requeued' } as const;
  }
  const relay = outputRelay(client, note.id, note.claim);
  // Stop the agent if the note is taken away from it, for example with "Stop and requeue" in the Inbox.
  const takenAway = new AbortController();
  const watch = setInterval(() => {
    client.checkClaim(note.id, note.claim).catch((error: unknown) => {
      // Stop editing if the daemon restarts or ownership can no longer be verified.
      takenAway.abort(error);
    });
  }, WATCH_MS);
  const stop = signal ? AbortSignal.any([signal, takenAway.signal]) : takenAway.signal;
  const result = await runCommand(worker.command, worker.args, prompt, root, stop, (chunk) => {
    relay.push(chunk);
    onOutput(chunk);
  }).finally(() => clearInterval(watch));
  await relay.close();

  if (takenAway.signal.aborted && !signal?.aborted) {
    if (!lostClaim(takenAway.signal.reason)) {
      throw takenAway.signal.reason;
    }
    return { kind: 'requeued' } as const;
  }
  if (result.spawnError || signal?.aborted) {
    if (result.spawnError) {
      throw new TapnoteError(
        'WORKER_FAILED',
        `Could not start "${worker.command}": ${result.spawnError.message}. Is it installed and on your PATH? You can change the command under "workers" in .tapnote/config.json.`,
      );
    }
    await client.requeue(note.id, note.claim);
    return { kind: 'requeued' } as const;
  }

  try {
    return await reportResult(client, note, worker, result, before, root);
  } catch (error) {
    if (lostClaim(error)) throw error;
    // The agent may have edited files. Require review before repeating its work.
    const question =
      'The agent stopped, but tapnote could not save its result. Check the changes before replying to retry.';
    try {
      await client.ask(note.id, question, note.claim);
    } catch (fallbackError) {
      throw new ReportFailure('Could not confirm the result', {
        cause: new AggregateError(
          [error, fallbackError],
          `Check note #${note.id} in the Inbox before retrying. ${String(error)}`,
        ),
      });
    }
    throw new ReportFailure('Result parked for review', { cause: error });
  }
}

async function reportResult(
  client: TapnoteClient,
  note: ClaimedNote,
  worker: ResolvedWorker,
  result: CommandResult,
  before: Awaited<ReturnType<typeof snapshotWorkingTree>>,
  root: string,
) {
  if (result.code !== 0) {
    const reason = result.signal ? `signal ${result.signal}` : `exit code ${result.code}`;
    const head = `The ${worker.name} run stopped with ${reason}. Last output:\n`;
    const foot = '\n\nReply to try again.';
    // The question must fit the daemon's limit, or the note would stay running: keep the end of the output.
    const lines = result.output.log.trim().split(/\r?\n/).slice(-15).join('\n');
    const room = MAX_QUESTION - head.length - foot.length;
    const excerpt = lines.length > room ? `…${tail(lines, room - 1)}` : lines;
    const message = `${head}${excerpt || '(none)'}${foot}`;
    await client.ask(note.id, message, note.claim);
    return { kind: 'question', question: message } as const;
  }
  if (result.output.question) {
    const question = result.output.question;
    await client.ask(note.id, question, note.claim);
    return { kind: 'question', question } as const;
  }
  const files = changedBetween(before, await snapshotWorkingTree(root));
  const report = completion(result.output.summary ?? lastLine(result.output.log) ?? 'Done', files);
  await client.complete(note.id, report, note.claim);
  return { kind: 'done', ...report } as const;
}

/**
 * Stops the worker and everything it started. On Windows the worker usually runs through a cmd shim,
 * and killing the shim alone would leave the real agent running.
 */
export function killTree(child: ChildProcess) {
  if (process.platform === 'win32' && child.pid) {
    spawnPlain('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('error', () =>
      child.kill(),
    );
  } else {
    child.kill();
  }
}

interface CommandResult {
  code: number | null;
  output: AgentOutput;
  signal?: NodeJS.Signals | null;
  spawnError?: Error;
}

function runCommand(
  command: string,
  args: string[],
  input: string,
  cwd: string,
  signal: AbortSignal | undefined,
  onOutput: (chunk: string) => void,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const output = new AgentOutput();
    let settled = false;
    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', stop);
      resolve(result);
    };
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    const stop = () => killTree(child);
    signal?.addEventListener('abort', stop, { once: true });
    for (const name of ['stdout', 'stderr'] as const) {
      const stream = child[name];
      stream?.setEncoding('utf8');
      stream?.on('data', (chunk: string) => {
        output.push(name, chunk);
        onOutput(chunk);
      });
      stream?.on('end', () => output.finishLine(name));
    }
    child.on('error', (error) => finish({ code: null, output, spawnError: error }));
    child.on('close', (code, signal) => finish({ code, signal, output }));
    child.stdin?.on('error', () => {}); // the worker may exit before reading everything
    child.stdin?.end(input);
  });
}

function lastLine(output: string): string | undefined {
  return output
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
}

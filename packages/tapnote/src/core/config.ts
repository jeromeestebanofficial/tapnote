import { z } from 'zod';
import { TAPNOTE } from './command.js';
import { TapnoteError } from './errors.js';
import { readJson, writeJson } from './fs.js';
import type { TapnotePaths } from './paths.js';
import { Config, DEFAULT_WORKERS, EMPTY_FLOW, Flow, type WorkerCommand } from './schema.js';

export function parseOrThrow<T extends z.ZodType>(schema: T, value: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new TapnoteError('INVALID', `${what} is not valid:\n${z.prettifyError(result.error)}`, {
      details: result.error.issues,
    });
  }
  return result.data;
}

export async function loadConfig(paths: TapnotePaths): Promise<Config> {
  const raw = await readJson(paths.config).catch((error: unknown) => {
    throw new TapnoteError('INVALID', `${paths.config} is not valid JSON: ${(error as Error).message}`);
  });
  if (raw === undefined) {
    throw new TapnoteError(
      'NOT_INITIALIZED',
      `This project has no .tapnote/config.json. Run \`${TAPNOTE} init\`.`,
    );
  }
  return parseOrThrow(Config, raw, '.tapnote/config.json');
}

export interface ResolvedWorker extends WorkerCommand {
  name: string;
}

export function resolveWorker(config: Config, name: string = config.worker): ResolvedWorker {
  const worker = config.workers[name] ?? DEFAULT_WORKERS[name];
  if (!worker) {
    const known = [...new Set([...Object.keys(DEFAULT_WORKERS), ...Object.keys(config.workers)])];
    throw new TapnoteError(
      'INVALID',
      `Unknown worker "${name}". Use one of: ${known.join(', ')}, or add it under "workers" in .tapnote/config.json.`,
    );
  }
  // Older tapnote projects used a flag removed by Codex CLI.
  if (
    name === 'codex' &&
    worker.command === 'codex' &&
    JSON.stringify(worker.args) === '["exec","--full-auto","-"]'
  ) {
    return { name, command: 'codex', args: ['exec', '--sandbox', 'workspace-write', '-'] };
  }
  return { name, ...worker };
}

export async function readFlow(paths: TapnotePaths): Promise<Flow> {
  const raw = await readJson(paths.flow).catch((error: unknown) => {
    throw new TapnoteError('INVALID', `${paths.flow} is not valid JSON: ${(error as Error).message}`);
  });
  if (raw === undefined) return structuredClone(EMPTY_FLOW);
  return parseOrThrow(Flow, raw, '.tapnote/flow.json');
}

export async function writeFlow(paths: TapnotePaths, flow: unknown): Promise<Flow> {
  const valid = parseOrThrow(Flow, flow, 'Flow');
  await writeJson(paths.flow, valid);
  return valid;
}

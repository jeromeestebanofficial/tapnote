import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { basename, join } from 'node:path';
import { URL } from 'node:url';
import { z } from 'zod';
import { type ComponentIndex, componentIndex } from '../core/components.js';
import { loadConfig, parseOrThrow, readFlow, writeFlow } from '../core/config.js';
import { type DeviceInfo, Devices, PairBody } from '../core/devices.js';
import { TapnoteError } from '../core/errors.js';
import {
  flowToMarkdown,
  flowToMermaid,
  markLinkBuilt,
  mergeScan,
  pageForPath,
  recordVisit,
  ScanMap,
} from '../core/flow.js';
import { readJson, writeJson } from '../core/fs.js';
import { inferNavigation } from '../core/navigation.js';
import { type TapnotePaths, tapnotePaths } from '../core/paths.js';
import { ignoreProposals, readDrafts, readProposals, removeProposals } from '../core/proposals.js';
import { Queue } from '../core/queue.js';
import { addFoundPages, scanRoutes } from '../core/scan.js';
import { Anchor, NewNote, NOTE_STATUSES, type NoteStatus } from '../core/schema.js';
import { projectRelative } from '../core/source.js';
import { webSamples } from '../core/web-samples.js';
import { MAX_FILES, MAX_PATH, MAX_QUESTION, MAX_SUMMARY, OUTPUT_LIMIT, tail } from '../core/worker-limits.js';
import { Agents, McpTarget, Presence, StartWorker } from './agents.js';
import { TapnoteClient } from './client.js';
import { ProjectRunner } from './project.js';
import { AndroidStudio, Gesture, previewOrigins, ScreenRequest } from './studio.js';

const Visit = z.object({
  anchor: Anchor.optional(),
  /** Addresses inside the app, such as `/order/42`. */
  from: z.string().min(1).max(2048),
  to: z.string().min(1).max(2048),
  /** What the developer clicked, such as `tap Pay`. */
  trigger: z.string().max(500).optional(),
});

export interface RuntimeInfo {
  pid: number;
  port: number;
  token: string;
  startedAt: string;
  version: string;
  /** Addresses on the local network, when the daemon was started with `--lan`. */
  lan?: string[];
}

export interface DaemonOptions {
  root: string;
  version: string;
  /** Overrides `port` from config. Use 0 for any free port. */
  port?: number;
  /**
   * Also listen on the local network, so paired phones on the same Wi-Fi can send notes. Requests
   * from other machines may only pair or use a device key: never the token, the Inbox or the overlay.
   */
  lan?: boolean;
}

export interface Daemon {
  port: number;
  url: string;
  token: string;
  queue: Queue;
  devices: Devices;
  /** `http://<address>:<port>` for each LAN address, when started with `lan`. */
  lanUrls: string[];
  close(): Promise<void>;
}

export const MAX_WAIT_SECONDS = 55;
/** Big enough for a note with an element screenshot. */
const MAX_BODY_BYTES = 6_000_000;
const MAX_SHOT_BYTES = 4_000_000;
const SHOT_DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;
const HEARTBEAT_MS = 25_000;
/** Output is kept for this many notes at most. */
const OUTPUT_NOTES = 20;
const SHOT_NAME = /^[\w.-]+\.(png|jpe?g|webp)$/i;
const SHOT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

const ClaimBody = z.object({
  managed: z.boolean().optional(),
  mcpSession: z.string().uuid().optional(),
  worker: z.string().min(1).max(100),
  waitSeconds: z.number().min(0).max(MAX_WAIT_SECONDS).default(0),
  force: z.boolean().default(false),
  /** Claim id of the note this worker already runs, to get it again. */
  resume: z.string().min(1).max(100).optional(),
});
/** The claim id from the worker's claim. Required once a note has one. */
const ClaimId = z.string().min(1).max(100).optional();
const CompleteBody = z.object({
  summary: z.string().max(MAX_SUMMARY),
  filesChanged: z.array(z.string().max(MAX_PATH)).max(MAX_FILES).optional(),
  claim: ClaimId,
});
const AskBody = z.object({ question: z.string().min(1).max(MAX_QUESTION), claim: ClaimId });
const ClaimOnlyBody = z.object({ claim: ClaimId }).default({});
const ReplyBody = z.object({ answer: z.string().min(1).max(4000) });
const RedoBody = z.object({ feedback: z.string().max(4000).optional() }).default({});
const ProofBody = z.object({
  screenshot: z.string().optional(),
  found: z.boolean(),
  /** A recheck made because this later note finished (element memory). */
  afterNote: z.number().int().positive().optional(),
});
const OutputBody = z.object({ chunk: z.string().max(100_000), claim: ClaimId });

interface Context {
  params: string[];
  query: URLSearchParams;
  body: () => Promise<unknown>;
  signal: AbortSignal;
  req: IncomingMessage;
  res: ServerResponse;
  headers: Record<string, string>;
  /** The paired device that made the request, if it used a device key. */
  device?: DeviceInfo;
}
interface Route {
  method: string;
  pattern: RegExp;
  /**
   * Who may call it besides the token's holder: `open` needs no key at all (health, pairing),
   * `device` also accepts a paired device's key. Others need the token and a request from this machine.
   */
  access?: 'open' | 'device';
  /** Return a value to send it as JSON, or `undefined` if the handler wrote the response itself. */
  handler: (ctx: Context) => unknown;
  status?: number;
}

/**
 * Starts the tapnote daemon for one project. It listens on 127.0.0.1 only. Every API call except
 * `/api/health` needs the token from `.tapnote/runtime.json`, and browser requests are refused unless
 * their origin is listed in `allowedOrigins`, so other web pages can't add notes for your AI to run.
 */
export async function startDaemon(options: DaemonOptions): Promise<Daemon> {
  const paths = tapnotePaths(options.root);
  const config = await loadConfig(paths);
  await assertNotRunning(paths);
  await ignoreProposals(paths).catch(() => {});

  const queue = await Queue.open(paths.root, { autoRun: config.autoRun });
  const devices = await Devices.open(paths);
  const token = randomBytes(24).toString('hex');
  const ownOrigins = new Set<string>();
  // Rebuilt at most every few seconds so new components register while the developer edits.
  let componentCache: { at: number; index: Promise<ComponentIndex> } | undefined;
  const components = () => {
    if (!componentCache || Date.now() - componentCache.at > 5_000) {
      const index = componentIndex(paths.root);
      componentCache = { at: Date.now(), index };
      index.catch(() => {
        if (componentCache?.index === index) componentCache = undefined;
      });
    }
    return componentCache.index;
  };
  const projectKey = createHash('sha256').update(paths.root).digest('hex');
  const project = new ProjectRunner(paths.root, projectKey, () => queue.counts().running > 0);
  // Read current permissions for external pages. An unreadable config grants no access.
  async function configuredOrigins() {
    const origins = (await loadConfig(paths).catch(() => undefined))?.allowedOrigins;
    if (origins?.length === 0 && project.temporary) return [project.temporary];
    return origins ?? [];
  }
  async function requireOrigin(origin: string) {
    if (!ownOrigins.has(origin) && !(await configuredOrigins()).includes(origin)) {
      throw new TapnoteError(
        'FORBIDDEN',
        `Origin ${origin} is not allowed. Check "allowedOrigins" in .tapnote/config.json.`,
      );
    }
  }
  const streams = new Set<ServerResponse>();
  const externalStreams = new Map<ServerResponse, string>();
  let port = 0;
  const lanAddresses = options.lan ? localNetworkAddresses() : [];
  if (options.lan && !lanAddresses.length) {
    throw new TapnoteError(
      'INVALID',
      'No local network found. Connect to Wi-Fi or a LAN, or start without --lan.',
    );
  }
  /** `Host` values accepted from other machines in LAN mode, such as `192.168.1.20:4711`. */
  const lanHosts = new Set<string>();
  const lanUrls: string[] = [];

  const outputs = new Map<number, string>();
  // Recording links while the developer navigates the app. In memory: on again after a restart.
  let recording = true;
  const status = () => ({
    paused: queue.isPaused(),
    recording,
    counts: queue.counts(),
    project: basename(paths.root),
    version: options.version,
  });
  const id = (ctx: Context) => Number(ctx.params[0]);

  const android = new AndroidStudio();
  const agents = new Agents(
    paths.root,
    config,
    () => new TapnoteClient(`http://127.0.0.1:${port}`, token),
    queue,
  );
  const studios = async () => previewOrigins(await configuredOrigins(), port);
  const routes: Route[] = [
    {
      method: 'POST',
      pattern: /^\/api\/studio\/scan-samples$/,
      handler: async (ctx) => {
        const { origin } = parseOrThrow(
          z.object({ origin: z.string() }).strict(),
          await ctx.body(),
          'Samples',
        );
        await requireOrigin(origin);
        const samples = await webSamples(paths.root, await readFlow(paths));
        await requireOrigin(origin);
        return { samples };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/project$/,
      handler: async (ctx) => {
        const request = parseOrThrow(
          z.object({ action: z.enum(['start', 'stop', 'enable', 'disable']).optional() }).strict(),
          await ctx.body(),
          'Project action',
        );
        if (request.action === 'start') {
          const origins = (await loadConfig(paths)).allowedOrigins;
          return project.start(origins, port);
        }
        if (request.action === 'stop') return project.stop();
        if (request.action) return project.setAuto(request.action === 'enable');
        return project.status();
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/scan-map$/,
      handler: async (ctx) => {
        const input = parseOrThrow(ScanMap, await ctx.body(), 'Scan map');
        await requireOrigin(input.origin);
        const detected = await inferNavigation(paths.root, input);
        return withFlowLock(async () => {
          await requireOrigin(input.origin);
          const previous = await readFlow(paths);
          const result = mergeScan(previous, input);
          if (JSON.stringify(previous) !== JSON.stringify(result.flow)) {
            result.flow = await writeFlow(paths, result.flow);
            broadcast('flow', { flow: result.flow });
          }
          return { ...result, detected };
        });
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/preview$/,
      handler: async (ctx) => {
        const image = z.string().max(2000000).regex(SHOT_DATA_URL);
        const body = parseOrThrow(
          z.union([
            z.object({ path: z.string().max(2048), origin: z.string(), image }).strict(),
            z
              .object({ id: z.string(), image: image.nullable().optional(), origin: z.string().optional() })
              .strict(),
          ]),
          await ctx.body(),
          'Preview',
        );
        const flow = await readFlow(paths);
        if ('path' in body && !recording) return {};
        if (body.origin !== undefined) await requireOrigin(body.origin);
        const page = 'path' in body ? pageForPath(flow, body.path) : flow.pages.find((p) => p.id === body.id);
        if (!page) return {};
        const key = createHash('sha256')
          .update(JSON.stringify([page.id, page.route]))
          .digest('hex');
        const file = join(paths.shotsDir, 'flow', `${key}.json`);
        // A passive viewport has different dimensions from the scan that measured these pins.
        if ('path' in body && flow.links.some((link) => link.from === page.id && link.scanned && link.anchor))
          return {};
        if (body.image === null) await rm(file, { force: true });
        else if (body.image) await writeJson(file, body.image);
        else return { image: image.optional().parse(await readJson(file)) };
        broadcast('preview', { id: page.id });
        return { id: page.id };
      },
    },
    { method: 'POST', pattern: /^\/api\/studio\/agents$/, handler: () => agents.status() },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/codex-auto$/,
      handler: async (ctx) => {
        const { replace } = parseOrThrow(
          z.object({ replace: z.boolean() }).strict(),
          await ctx.body(),
          'Codex auto',
        );
        return agents.startCodex(replace);
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/start$/,
      handler: async (ctx) => {
        const input = parseOrThrow(StartWorker, await ctx.body(), 'Start worker');
        if (queue.counts().running)
          throw new TapnoteError('CONFLICT', 'Another worker is already editing this project.');
        return agents.start(input);
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/codex-reconnect$/,
      handler: async (ctx) => {
        const { enabled } = parseOrThrow(
          z.object({ enabled: z.boolean() }).strict(),
          await ctx.body(),
          'Codex reconnect',
        );
        return agents.setReconnect(enabled);
      },
    },
    { method: 'POST', pattern: /^\/api\/studio\/stop$/, handler: () => agents.stop(true) },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/mcp$/,
      handler: async (ctx) => agents.register(parseOrThrow(McpTarget, await ctx.body(), 'MCP client').client),
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/reverse$/,
      handler: async (ctx) =>
        android.reverse(parseOrThrow(ScreenRequest, await ctx.body(), 'Android device').serial, port),
    },
    {
      method: 'POST',
      pattern: /^\/api\/mcp\/presence$/,
      handler: async (ctx) => {
        if (ctx.req.headers.origin) throw new TapnoteError('FORBIDDEN', 'MCP sessions use stdio.');
        return agents.presence(parseOrThrow(Presence, await ctx.body(), 'MCP session'));
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/origins$/,
      handler: async () => ({ origins: await studios() }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/android$/,
      handler: async () => ({ devices: await android.devices() }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/frame$/,
      handler: async (ctx) => {
        const { serial } = parseOrThrow(ScreenRequest, await ctx.body(), 'Screen request');
        const png = await android.frame(serial);
        ctx.res.writeHead(200, {
          'content-type': 'image/png',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        ctx.res.end(png);
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/studio\/input$/,
      handler: async (ctx) => android.input(parseOrThrow(Gesture, await ctx.body(), 'Device input')),
    },
    {
      method: 'GET',
      pattern: /^\/api\/health$/,
      access: 'open',
      handler: () => ({ ok: true, name: 'tapnote', version: options.version }),
    },
    { method: 'GET', pattern: /^\/api\/queue$/, handler: status },
    {
      method: 'POST',
      pattern: /^\/api\/queue\/(pause|resume)$/,
      handler: (ctx) => {
        queue.setPaused(ctx.params[0] === 'pause');
        return status();
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/queue\/claim$/,
      handler: async (ctx) => {
        const body = parseOrThrow(ClaimBody, await ctx.body(), 'Claim request');
        const origin = ctx.req.headers.origin;
        const listener = { name: body.worker, session: origin ? undefined : body.mcpSession };
        const verifyAuto = async () => {
          if (!agents.accepts(listener.session))
            throw new TapnoteError('CONFLICT', 'Codex auto is no longer taking this note.');
        };
        if (body.waitSeconds && !origin) agents.waiting.add(listener);
        try {
          const result = await queue.waitAndClaim(body.worker, {
            timeoutMs: body.waitSeconds * 1000,
            signal: ctx.signal,
            force: body.force,
            resume: body.resume,
            beforeClaim: body.managed
              ? verifyAuto
              : origin && !ownOrigins.has(origin)
                ? () => requireOrigin(origin)
                : undefined,
          });
          if (result.note && body.managed && !agents.accepts(listener.session)) {
            await queue.requeue(result.note.id, result.note.claim);
            throw new TapnoteError('CONFLICT', 'Codex auto stopped before dispatch.');
          }
          if (body.managed && result.note) agents.take(result.note);
          if (result.note && !result.resumed)
            agents.owner = listener.session ? { session: listener.session, note: result.note.id } : undefined;
          return result;
        } finally {
          agents.waiting.delete(listener);
        }
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/notes$/,
      handler: (ctx) => ({ notes: queue.list({ status: parseStatuses(ctx.query.get('status')) }) }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/notes$/,
      access: 'device',
      status: 201,
      handler: async (ctx) => {
        const raw = await ctx.body();
        const body = (raw && typeof raw === 'object' ? raw : {}) as NewNote & { screenshot?: unknown };
        const { screenshot, ...input } = body;
        const file = input.target?.source?.file;
        if (input.target?.source && typeof file === 'string') {
          const source = { ...input.target.source, file: projectRelative(paths.root, file) };
          input.target = { ...input.target, source };
        }
        if (
          ctx.device?.platform &&
          input.target &&
          typeof input.target === 'object' &&
          !input.target.platform
        )
          input.target = { ...input.target, platform: ctx.device.platform };
        if (screenshot === undefined) return { note: await queue.add(input) };
        // Validate before creating a file. A later disk error leaves the note queued for retry.
        const valid = parseOrThrow(NewNote, input, 'Note');
        const shot = await saveShot(paths, screenshot);
        return { note: await queue.add({ ...valid, target: { ...valid.target, screenshot: shot } }) };
      },
    },
    { method: 'GET', pattern: /^\/api\/notes\/(\d+)$/, handler: (ctx) => ({ note: queue.get(id(ctx)) }) },
    {
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/check-claim$/,
      handler: async (ctx) => {
        const { claim } = parseOrThrow(ClaimOnlyBody, await ctx.body(), 'Check claim');
        queue.checkClaim(id(ctx), claim);
        return { ok: true };
      },
    },
    {
      method: 'DELETE',
      pattern: /^\/api\/notes\/(\d+)$/,
      handler: async (ctx) => {
        await queue.remove(id(ctx));
        await removeProposals(paths, id(ctx)).catch(() => {});
        return { ok: true };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/complete$/,
      handler: async (ctx) => {
        const body = parseOrThrow(CompleteBody, await ctx.body(), 'Complete request');
        const { claim, ...result } = body;
        return { note: await queue.complete(id(ctx), result, claim) };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/ask$/,
      handler: async (ctx) => {
        const body = parseOrThrow(AskBody, await ctx.body(), 'Question');
        return { note: await queue.ask(id(ctx), body.question, body.claim) };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/reply$/,
      handler: async (ctx) => {
        const body = parseOrThrow(ReplyBody, await ctx.body(), 'Answer');
        return { note: await queue.reply(id(ctx), body.answer) };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/requeue$/,
      handler: async (ctx) => {
        const body = parseOrThrow(ClaimOnlyBody, (await ctx.body()) ?? {}, 'Requeue request');
        return { note: await queue.requeue(id(ctx), body.claim) };
      },
    },
    {
      // The developer rejects a finished result: the next worker undoes it and tries again.
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/redo$/,
      handler: async (ctx) => {
        const body = parseOrThrow(RedoBody, (await ctx.body()) ?? {}, 'Redo request');
        return { note: await queue.redo(id(ctx), body.feedback) };
      },
    },
    {
      // Before and after: the dashboard captured the element again on the same page once the note was done.
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/proof$/,
      handler: async (ctx) => {
        const body = parseOrThrow(ProofBody, (await ctx.body()) ?? {}, 'Proof');
        queue.get(id(ctx));
        const after = body.screenshot === undefined ? undefined : await saveShot(paths, body.screenshot);
        try {
          return {
            note: await queue.setProof(id(ctx), { after, found: body.found, afterNote: body.afterNote }),
          };
        } catch (error) {
          if (after) await rm(join(paths.dir, after), { force: true }).catch(() => {});
          throw error;
        }
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/move-to-front$/,
      handler: async (ctx) => ({ note: await queue.moveToFront(id(ctx)) }),
    },
    {
      // Redesign mockups. The Inbox shows them in sandboxed frames without scripts.
      method: 'GET',
      pattern: /^\/api\/notes\/(\d+)\/proposals$/,
      handler: async (ctx) => {
        queue.get(id(ctx));
        return { proposals: await readProposals(paths, id(ctx)), drafts: await readDrafts(paths, id(ctx)) };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/notes\/(\d+)\/output$/,
      handler: (ctx) => ({ output: outputs.get(id(ctx)) ?? '' }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/notes\/(\d+)\/output$/,
      handler: async (ctx) => {
        const { chunk, claim } = parseOrThrow(OutputBody, await ctx.body(), 'Output');
        queue.checkClaim(id(ctx), claim);
        const note = queue.get(id(ctx));
        const previous = outputs.get(note.id) ?? '';
        outputs.delete(note.id); // re-insert so the newest note is last
        outputs.set(note.id, tail(previous + chunk, OUTPUT_LIMIT));
        for (const old of outputs.keys()) {
          if (outputs.size <= OUTPUT_NOTES) break;
          outputs.delete(old);
        }
        broadcast('output', { id: note.id, chunk });
        return { ok: true };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/shots\/([^/]+)$/,
      handler: async (ctx) => {
        const name = decodeURIComponent(ctx.params[0] ?? '');
        if (!SHOT_NAME.test(name)) throw new TapnoteError('NOT_FOUND', 'No such screenshot.');
        const data = await readFile(join(paths.shotsDir, name)).catch(() => {
          throw new TapnoteError('NOT_FOUND', 'No such screenshot.');
        });
        const ext = name.split('.').pop()?.toLowerCase() ?? 'png';
        ctx.res.writeHead(200, {
          ...ctx.headers,
          'content-type': SHOT_TYPES[ext] ?? 'application/octet-stream',
          'cache-control': 'private, max-age=3600',
        });
        ctx.res.end(data);
        return undefined;
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/flow$/,
      access: 'device',
      handler: async () => ({ flow: await readFlow(paths) }),
    },
    {
      method: 'PUT',
      pattern: /^\/api\/flow$/,
      handler: async (ctx) => {
        const body = (await ctx.body()) as { flow?: unknown };
        const flow = await withFlowLock(() => writeFlow(paths, body.flow ?? body));
        broadcast('flow', { flow });
        return { flow };
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/flow\/scan$/,
      handler: async (ctx) =>
        withFlowLock(async () => {
          const found = await scanRoutes(paths.root);
          const result = addFoundPages(await readFlow(paths), found);
          let flow = result.flow;
          if (result.added.length && ctx.query.get('dryRun') !== '1') {
            flow = await writeFlow(paths, flow);
            broadcast('flow', { flow });
          }
          return { flow, found, added: result.added };
        }),
    },
    {
      method: 'GET',
      pattern: /^\/api\/flow\/export$/,
      handler: async (ctx) => {
        const format = ctx.query.get('format') ?? 'mermaid';
        if (format !== 'mermaid' && format !== 'markdown')
          throw new TapnoteError('INVALID', 'format must be "mermaid" or "markdown"');
        const flow = await readFlow(paths);
        return { format, text: format === 'mermaid' ? flowToMermaid(flow) : flowToMarkdown(flow) };
      },
    },
    {
      method: 'PUT',
      pattern: /^\/api\/flow\/recording$/,
      handler: async (ctx) => {
        recording = parseOrThrow(z.object({ recording: z.boolean() }), await ctx.body(), 'Body').recording;
        broadcast('recording', { recording });
        return { recording };
      },
    },
    {
      // Component registry for the overlay: picked elements resolve to the file that declares them.
      method: 'GET',
      pattern: /^\/api\/components$/,
      handler: async () => ({ components: await components() }),
    },
    {
      // The web adapter reports each page change; the daemon turns it into a link of the flow.
      method: 'POST',
      pattern: /^\/api\/flow\/visit$/,
      access: 'device',
      handler: async (ctx) => {
        const visit = parseOrThrow(Visit, await ctx.body(), 'Visit');
        if (!recording) return { recording };
        return withFlowLock(async () => {
          const flow = await readFlow(paths);
          const from = pageForPath(flow, visit.from);
          const to = pageForPath(flow, visit.to);
          const result =
            from && to ? recordVisit(flow, from.id, to.id, visit.trigger, visit.anchor) : undefined;
          const answer = { recording, from: from?.id ?? null, to: to?.id ?? null };
          if (!result) return answer;
          broadcast('flow', { flow: await writeFlow(paths, result.flow) });
          broadcast('recorded', { link: result.link, change: result.change });
          return { ...answer, names: [from?.name, to?.name], link: result.link, change: result.change };
        });
      },
    },
    {
      // Pairing: the developer opens a code with the token (`tapnote pair`), an app trades it for a key.
      method: 'POST',
      pattern: /^\/api\/pair\/code$/,
      handler: () => ({ ...devices.newCode(), lan: lanUrls }),
    },
    {
      method: 'POST',
      pattern: /^\/api\/pair$/,
      access: 'open',
      status: 201,
      handler: async (ctx) => {
        // Only apps pair. A web page could guess codes from the developer's own browser.
        if (ctx.req.headers.origin) throw new TapnoteError('FORBIDDEN', 'Browsers can not pair.');
        const result = await devices.pair(parseOrThrow(PairBody, await ctx.body(), 'Pairing'));
        broadcast('devices', { devices: devices.list() });
        return result;
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/device$/,
      access: 'device',
      handler: (ctx) => {
        if (!ctx.device) throw new TapnoteError('INVALID', 'Use a device key to ask which device you are.');
        return { device: ctx.device, project: basename(paths.root), version: options.version };
      },
    },
    { method: 'GET', pattern: /^\/api\/devices$/, handler: () => ({ devices: devices.list() }) },
    {
      method: 'DELETE',
      pattern: /^\/api\/devices\/([a-f0-9]{8})$/,
      handler: async (ctx) => {
        const device = await devices.revoke(ctx.params[0] ?? '');
        broadcast('devices', { devices: devices.list() });
        return { device };
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/events$/,
      handler: (ctx) => {
        ctx.res.writeHead(200, {
          ...ctx.headers,
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        ctx.res.write(`event: hello\ndata: ${JSON.stringify(status())}\n\n`);
        const origin = ctx.req.headers.origin;
        if (origin && !ownOrigins.has(origin)) externalStreams.set(ctx.res, origin);
        else streams.add(ctx.res);
        ctx.res.on('close', () => {
          streams.delete(ctx.res);
          externalStreams.delete(ctx.res);
        });
        return undefined;
      },
    },
  ];

  // Preserve event order during asynchronous checks. Recheck idle streams as well.
  let delivery = Promise.resolve();
  function checkStreams(message?: string) {
    if (!externalStreams.size) return;
    const recipients = [...externalStreams];
    delivery = delivery.then(async () => {
      const allowed = await configuredOrigins();
      for (const [stream, origin] of recipients) {
        if (!externalStreams.has(stream)) continue;
        if (!allowed.includes(origin)) {
          externalStreams.delete(stream);
          stream.end();
        } else if (message) stream.write(message);
      }
    });
  }
  function broadcast(event: string, data: unknown) {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const stream of streams) stream.write(message);
    checkStreams(message);
  }
  // Flow writes run one at a time, so a save from the Flow tab and an automatic update can't mix.
  let flowLock: Promise<unknown> = Promise.resolve();
  function withFlowLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = flowLock.then(fn, fn);
    flowLock = next.catch(() => {});
    return next;
  }
  /** A finished note that was asked to connect two pages turns its "to build" link into a built one. */
  function linkBuilt(from: string, to: string) {
    withFlowLock(async () => {
      const flow = markLinkBuilt(await readFlow(paths), from, to);
      if (!flow) return;
      broadcast('flow', { flow: await writeFlow(paths, flow) });
    }).catch(() => {}); // a broken flow.json is reported when someone opens it
  }

  const unsubscribe = queue.subscribe((event) => {
    if (event.type === 'removed' || (event.type === 'note' && event.note.status !== 'running')) {
      const id = event.type === 'removed' ? event.id : event.note.id;
      if (agents.owner?.note === id) agents.owner = undefined;
    }
    // A note that goes back to the queue starts a fresh run, so its old output is dropped.
    if (event.type === 'removed') outputs.delete(event.id);
    if (event.type === 'note' && event.note.status === 'queued') outputs.delete(event.note.id);
    broadcast(event.type, event);
    if (
      event.type === 'note' &&
      event.note.status === 'done' &&
      event.note.linkTo &&
      event.note.target.page
    ) {
      linkBuilt(event.note.target.page, event.note.linkTo);
    }
  });
  const heartbeat = setInterval(() => {
    for (const stream of streams) stream.write(': ping\n\n');
    checkStreams(': ping\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();
  const originWatch = setInterval(() => checkStreams(), 1000).unref();

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const headers: Record<string, string> = {};
    try {
      // Requests from other machines only arrive in LAN mode, and may only pair or use a device key.
      const local = isLoopback(req.socket.remoteAddress);
      // Guards against DNS rebinding: only accept requests addressed to this machine.
      if (local ? !isLocalHost(req.headers.host, port) : !lanHosts.has(req.headers.host ?? '')) {
        throw new TapnoteError('FORBIDDEN', 'tapnote only accepts requests to localhost.');
      }
      const origin = req.headers.origin;
      if (origin && !local)
        throw new TapnoteError('FORBIDDEN', 'Browsers on other machines are not allowed.');
      if (origin) {
        await requireOrigin(origin);
        headers['access-control-allow-origin'] = origin;
        headers.vary = 'origin';
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...headers,
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-allow-methods': 'GET, POST, PUT, DELETE',
          'access-control-max-age': '600',
        });
        res.end();
        return;
      }

      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!local && !url.pathname.startsWith('/api/')) {
        throw new TapnoteError('FORBIDDEN', 'The Inbox is only served to this machine.');
      }
      if (url.pathname === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
        const frames = (await studios()).join(' ') || (await project.previewOrigins(port)).join(' ');
        res.writeHead(200, {
          ...headers,
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache',
          // Only the embedded preview may load an external app.
          'content-security-policy': `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src ${frames}; frame-ancestors 'none'`,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        });
        res.end(req.method === 'HEAD' ? undefined : await appPage());
        return;
      }
      if (req.method === 'GET' && (url.pathname === '/studio.js' || url.pathname === '/studio.css')) {
        const data = await readFile(new URL(`../ui${url.pathname}`, import.meta.url));
        res.writeHead(200, {
          'content-type': url.pathname.endsWith('.js')
            ? 'text/javascript; charset=utf-8'
            : 'text/css; charset=utf-8',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        });
        res.end(data);
        return;
      }
      if (url.pathname === '/tapnote.js' && req.method === 'GET') {
        // The web adapter's overlay, with the token built in. Only pages from an allowed origin get it:
        // the page must load it with <script crossorigin>, so the browser sends its Origin (checked above).
        if (!origin) {
          throw new TapnoteError(
            'FORBIDDEN',
            'Load tapnote.js with <script src="..." crossorigin>, from a page whose origin is in "allowedOrigins".',
          );
        }
        const settings = { url: `http://127.0.0.1:${port}`, token, origin };
        res.writeHead(200, {
          ...headers,
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(`window.__TAPNOTE__ = ${JSON.stringify(settings)};\n${await overlayScript()}`);
        return;
      }
      let route: Route | undefined;
      let params: string[] = [];
      let pathMatched = false;
      for (const candidate of routes) {
        const match = candidate.pattern.exec(url.pathname);
        if (!match) continue;
        pathMatched = true;
        if (candidate.method !== req.method) continue;
        route = candidate;
        params = match.slice(1);
        break;
      }
      if (!route) {
        throw pathMatched
          ? new TapnoteError('INVALID', `${req.method} is not supported here.`, { status: 405 })
          : new TapnoteError('NOT_FOUND', `No such endpoint: ${url.pathname}`);
      }
      let device: DeviceInfo | undefined;
      if (route.access !== 'open') {
        const bearer = bearerOf(req, url);
        if (bearer.startsWith('tnd_')) {
          device = devices.verify(bearer);
          if (!device) throw new TapnoteError('UNAUTHORIZED', 'Unknown device key. Pair this device again.');
          if (origin) throw new TapnoteError('FORBIDDEN', 'Device keys are for apps, not web pages.');
          if (route.access !== 'device')
            throw new TapnoteError('FORBIDDEN', 'A paired device can only send notes and read the flow.');
        } else {
          checkToken(bearer, token);
          if (!local) throw new TapnoteError('FORBIDDEN', 'The token only works on this machine.');
        }
      }

      // The overlay has a daemon token too. Only the local dashboard can manage workers and devices.
      if (
        url.pathname.startsWith('/api/studio/') &&
        (!local || origin !== `http://${req.headers.host}` || req.headers['sec-fetch-site'] !== 'same-origin')
      ) {
        throw new TapnoteError('FORBIDDEN', 'Open Live app from the local tapnote dashboard.');
      }
      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const result = await route.handler({
        params,
        query: url.searchParams,
        body: async () => {
          const body = await readBody(req);
          if (origin && !ownOrigins.has(origin)) await requireOrigin(origin);
          return body;
        },
        signal: controller.signal,
        req,
        res,
        headers,
        device,
      });
      if (result !== undefined && !res.headersSent) sendJson(res, route.status ?? 200, result, headers);
    } catch (error) {
      sendError(res, error, headers);
    }
  }

  const server = createServer((req, res) => {
    void handle(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'EADDRINUSE'
          ? new TapnoteError(
              'CONFLICT',
              `Port ${options.port ?? config.port} is already in use. Stop the program using it, or choose another port with --port or "port" in .tapnote/config.json.`,
            )
          : error,
      );
    });
    server.listen(options.port ?? config.port, options.lan ? '0.0.0.0' : '127.0.0.1', () => resolve());
  });
  port = (server.address() as AddressInfo).port;
  for (const address of lanAddresses) {
    lanHosts.add(`${address}:${port}`);
    lanUrls.push(`http://${address}:${port}`);
  }
  // The Inbox is served by the daemon, so its own address may call the API (it still needs the token).
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) ownOrigins.add(`http://${host}:${port}`);

  const runtime: RuntimeInfo = {
    pid: process.pid,
    port,
    token,
    startedAt: new Date().toISOString(),
    version: options.version,
    ...(lanUrls.length ? { lan: lanUrls } : {}),
  };
  await writeJson(paths.runtime, runtime);
  // The new MCP process discovers the daemon through this run's runtime.json.
  await agents.restore();

  let closed = false;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    token,
    queue,
    devices,
    lanUrls,
    async close() {
      if (closed) return;
      closed = true;
      project.close();
      await agents.stop();
      unsubscribe();
      clearInterval(heartbeat);
      clearInterval(originWatch);
      for (const stream of externalStreams.keys()) stream.end();
      externalStreams.clear();
      for (const stream of streams) stream.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await queue.close();
      const current = (await readJson(paths.runtime).catch(() => undefined)) as RuntimeInfo | undefined;
      if (current?.pid === runtime.pid && current.port === runtime.port)
        await rm(paths.runtime, { force: true });
    },
  };
}

async function assertNotRunning(paths: TapnotePaths): Promise<void> {
  const info = (await readJson(paths.runtime).catch(() => undefined)) as Partial<RuntimeInfo> | undefined;
  if (!info?.port) return;
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/api/health`, {
      signal: AbortSignal.timeout(1000),
    });
    const body = (await res.json()) as { name?: string };
    if (body.name !== 'tapnote') return;
  } catch {
    return; // Stale runtime file from a daemon that has stopped.
  }
  throw new TapnoteError(
    'DAEMON_ALREADY_RUNNING',
    `tapnote is already running for this project at http://127.0.0.1:${info.port}.`,
  );
}

function isLocalHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/** IPv4 addresses of this machine on a local network (private ranges only). */
function localNetworkAddresses(): string[] {
  const found: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue;
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address)) found.push(item.address);
    }
  }
  return found;
}

/** The key a request was sent with: a `Bearer` header, or `?token=` where headers can't be sent. */
function bearerOf(req: IncomingMessage, url: URL): string {
  const header = req.headers.authorization;
  // EventSource and <img> cannot send headers, so the event stream and screenshots also accept ?token=.
  if (header?.startsWith('Bearer ')) return header.slice(7);
  if (url.pathname === '/api/events' || url.pathname.startsWith('/api/shots/'))
    return url.searchParams.get('token') ?? '';
  return '';
}

function checkToken(given: string, token: string): void {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new TapnoteError('UNAUTHORIZED', 'Missing or wrong tapnote token.');
  }
}

function parseStatuses(value: string | null): NoteStatus[] | undefined {
  if (!value) return undefined;
  const statuses = value.split(',').map((s) => s.trim());
  for (const s of statuses) {
    if (!(NOTE_STATUSES as readonly string[]).includes(s)) {
      throw new TapnoteError('INVALID', `Unknown status "${s}". Use: ${NOTE_STATUSES.join(', ')}.`);
    }
  }
  return statuses as NoteStatus[];
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES)
      throw new TapnoteError('INVALID', 'Request body is too large.', { status: 413 });
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new TapnoteError('INVALID', 'Request body is not valid JSON.');
  }
}

function sendJson(res: ServerResponse, status: number, data: unknown, headers: Record<string, string>) {
  res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendError(res: ServerResponse, error: unknown, headers: Record<string, string>) {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof TapnoteError) {
    sendJson(
      res,
      error.status,
      { error: { code: error.code, message: error.message, details: error.details } },
      headers,
    );
    return;
  }
  console.error('[tapnote] unexpected error:', error);
  sendJson(
    res,
    500,
    { error: { code: 'HTTP_ERROR', message: 'Internal error in the tapnote daemon.' } },
    headers,
  );
}

/** Saves a screenshot sent as a data URL and returns its path relative to `.tapnote/`. */
async function saveShot(paths: TapnotePaths, value: unknown): Promise<string> {
  const match = typeof value === 'string' ? SHOT_DATA_URL.exec(value) : null;
  if (!match) {
    throw new TapnoteError('INVALID', 'screenshot must be a PNG, JPEG or WebP data URL.');
  }
  const data = Buffer.from(match[2] ?? '', 'base64');
  if (data.length > MAX_SHOT_BYTES) throw new TapnoteError('INVALID', 'The screenshot is too large.');
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const name = `shot-${Date.now()}-${randomBytes(4).toString('hex')}.${ext}`;
  await mkdir(paths.shotsDir, { recursive: true });
  const file = join(paths.shotsDir, name);
  const handle = await open(file, 'wx');
  try {
    await handle.writeFile(data).finally(() => handle.close());
  } catch (error) {
    await rm(file, { force: true }).catch(() => {});
    throw error;
  }
  return `shots/${name}`;
}

let overlayJs: Promise<string> | undefined;
/** The web adapter's overlay script (`src/ui/overlay.js`). */
function overlayScript(): Promise<string> {
  overlayJs ??= readFile(new URL('../ui/overlay.js', import.meta.url), 'utf8').catch((error) => {
    overlayJs = undefined;
    throw error;
  });
  return overlayJs;
}

let appHtml: Promise<string> | undefined;
/** The Inbox app. It is a static page: it reads the token from the link the CLI prints. */
function appPage(): Promise<string> {
  appHtml ??= readFile(new URL('../ui/index.html', import.meta.url), 'utf8').catch((error) => {
    appHtml = undefined;
    throw error;
  });
  return appHtml;
}

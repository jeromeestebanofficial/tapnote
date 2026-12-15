import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { TAPNOTE } from '../core/command.js';
import { describeNote, pageContext } from '../core/describe.js';
import { TapnoteError } from '../core/errors.js';
import { findProjectRoot } from '../core/paths.js';
import { NOTE_STATUSES } from '../core/schema.js';
import { formatSource } from '../core/source.js';
import { TapnoteClient } from '../daemon/client.js';
import { MAX_WAIT_SECONDS } from '../daemon/server.js';

export const MCP_INSTRUCTIONS = `tapnote is a queue of change requests ("notes") that the developer leaves by pointing at elements in their running app.

To work through the queue:
1. Call next_note. It returns one note with the element, source file and the agreed page flow.
2. Make only the change that note asks for.
3. If the note is unclear or needs a decision, call ask_question instead of guessing. The developer answers later and the queue moves on.
4. When the change is done, call complete_note with a one-line summary and the files you changed.
5. Call next_note again. When the queue is empty it waits for the next note, so keep calling it until the developer tells you to stop.

Never commit, push or change git state unless the developer asks. Use get_flow to see how pages connect.`;

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });
const failure = (value: string) => ({ ...text(value), isError: true });

export interface McpOptions {
  version: string;
  sessionId?: string;
  managed?: boolean;
  /** Returns a client for the daemon. Called on every tool call, so the daemon can start later. */
  getClient: () => Promise<TapnoteClient>;
}

export function createMcpServer(options: McpOptions): McpServer {
  const server = new McpServer(
    { name: 'tapnote', version: options.version },
    {
      instructions: options.managed
        ? 'The tapnote dashboard manages note claims and results. Handle only the current request. Do not call queue tools.'
        : MCP_INSTRUCTIONS,
    },
  );
  const workerName = () =>
    options.managed ? 'Codex Auto' : server.server.getClientVersion()?.name.slice(0, 100) || 'mcp-agent';
  const managedOnly = (meta?: Record<string, unknown>) =>
    options.managed && meta?.['tapnote/session'] !== options.sessionId;
  // The note this session claimed, with its claim id. The daemon only lets this session finish,
  // ask about or resume it; another session of the same agent has the same name, not this id.
  let current: { id: number; claim?: string } | undefined;
  const claimFor = (id: number) => (current?.id === id ? current.claim : undefined);

  async function run(action: (client: TapnoteClient) => Promise<ReturnType<typeof text>>) {
    try {
      return await action(await options.getClient());
    } catch (error) {
      if (error instanceof TapnoteError) {
        const hint =
          error.code === 'DAEMON_NOT_RUNNING' || error.code === 'NOT_INITIALIZED'
            ? ' Ask the developer to start it, then try again.'
            : '';
        return failure(`${error.message}${hint}`);
      }
      return failure(`tapnote failed: ${(error as Error).message}`);
    }
  }

  server.registerTool(
    'next_note',
    {
      title: 'Take the next note',
      description:
        'Claims the next note in the tapnote queue and returns what to change, where, and how it fits the page flow. Waits for a new note when the queue is empty.',
      inputSchema: {
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe(
            `How long to wait for a note when the queue is empty. Default 30, max ${MAX_WAIT_SECONDS}.`,
          ),
      },
    },
    ({ wait_seconds }, extra) =>
      run(async (client) => {
        if (managedOnly(extra._meta)) return failure('The dashboard takes notes automatically.');
        const result = await client.claim({
          worker: workerName(),
          mcpSession: options.sessionId,
          managed: options.managed,
          waitSeconds: wait_seconds ?? 30,
          resume: current?.claim,
        });
        if (!result.note) {
          if (result.reason === 'paused') {
            return text('The developer paused the tapnote queue. Call next_note again later, or stop here.');
          }
          if (result.reason === 'busy') {
            return text(
              `Note #${result.runningId} is being handled by ${result.runningWorker ?? 'another worker'}. Only one note runs at a time. Call next_note again later. (If that worker has stopped, the developer can requeue the note in the tapnote Inbox.)`,
            );
          }
          return text('No notes are waiting. Call next_note again to keep waiting for the next one.');
        }
        const note = result.note;
        current = { id: note.id, claim: note.claim };
        const flow = await client.getFlow();
        const lead = result.resumed
          ? `You claimed note #${note.id} earlier and did not finish it. Continue it now.\n\n`
          : '';
        return text(
          `${lead}${describeNote(note, flow)}\n\n` +
            `When done, call complete_note with id ${note.id}. If it is unclear, call ask_question with id ${note.id}.`,
        );
      }),
  );

  server.registerTool(
    'complete_note',
    {
      title: 'Finish a note',
      description: 'Marks a note as done after you made the change it asked for.',
      inputSchema: {
        id: z.number().int().positive().describe('The note id from next_note.'),
        summary: z.string().min(1).max(2000).describe('One sentence saying what you changed.'),
        files_changed: z.array(z.string()).optional().describe('Paths of the files you changed.'),
      },
    },
    ({ id, summary, files_changed }, extra) =>
      run(async (client) => {
        if (managedOnly(extra._meta)) return failure('The dashboard reports this result.');
        await client.complete(id, { summary, filesChanged: files_changed }, claimFor(id));
        return text(`Note #${id} is done. Call next_note for the next one.`);
      }),
  );

  server.registerTool(
    'ask_question',
    {
      title: 'Ask the developer',
      description:
        'Use when a note is unclear or needs a decision. The note waits for the developer’s answer and you can move on to the next note.',
      inputSchema: {
        id: z.number().int().positive(),
        question: z
          .string()
          .min(1)
          .max(4000)
          .describe('A specific question the developer can answer quickly.'),
      },
    },
    ({ id, question }, extra) =>
      run(async (client) => {
        if (managedOnly(extra._meta)) return failure('The dashboard reports questions.');
        await client.ask(id, question, claimFor(id));
        return text(
          `Your question on note #${id} was sent to the developer. Undo any partial edits for this note, then call next_note.`,
        );
      }),
  );

  server.registerTool(
    'get_flow',
    {
      title: 'Read the page flow',
      description:
        'Returns the agreed pages of the app and how users move between them (.tapnote/flow.json). Pass a page id to see only the links around that page.',
      inputSchema: { page: z.string().optional().describe('A page id, such as "order".') },
    },
    ({ page }) =>
      run(async (client) => {
        const flow = await client.getFlow();
        if (!flow.pages.length) return text('The flow map is empty. No pages have been added yet.');
        if (page) {
          const ctx = pageContext(flow, page);
          if (!ctx.page)
            return failure(`There is no page "${page}". Pages: ${flow.pages.map((p) => p.id).join(', ')}`);
          return text(JSON.stringify(ctx, null, 2));
        }
        return text(JSON.stringify(flow, null, 2));
      }),
  );

  server.registerTool(
    'list_notes',
    {
      title: 'List notes',
      description: 'Lists notes in the tapnote queue, optionally filtered by status.',
      inputSchema: { status: z.enum(NOTE_STATUSES).optional() },
    },
    ({ status }) =>
      run(async (client) => {
        const notes = await client.listNotes(status ? [status] : undefined);
        if (!notes.length) return text('No notes.');
        return text(
          notes
            .map((n) => {
              const where = n.target.source ? ` (${formatSource(n.target.source)})` : '';
              return `#${n.id} [${n.status}] ${n.text}${where}`;
            })
            .join('\n'),
        );
      }),
  );

  return server;
}

/** Runs the MCP server over stdio. Stdout belongs to the protocol, so logs go to stderr. */
export async function runMcpStdio(options: { cwd: string; version: string }): Promise<void> {
  const managedId = z.string().uuid().safeParse(process.env.TAPNOTE_AUTO_ID).data;
  const id = managedId ?? randomUUID();
  const server = createMcpServer({
    version: options.version,
    sessionId: id,
    managed: !!managedId,
    getClient: async () => {
      const root = findProjectRoot(options.cwd);
      if (!root) {
        throw new TapnoteError(
          'NOT_INITIALIZED',
          `No .tapnote folder found from ${options.cwd}. The developer should run \`${TAPNOTE} init\` in the project.`,
        );
      }
      return TapnoteClient.connect(root);
    },
  });
  const presence = async (online: boolean) => {
    const root = findProjectRoot(options.cwd);
    if (root)
      await (await TapnoteClient.connect(root)).presence(
        id,
        managedId ? 'Codex Auto' : server.server.getClientVersion()?.name.slice(0, 100) || 'MCP client',
        online,
      );
  };
  let timer: NodeJS.Timeout | undefined;
  server.server.oninitialized = () => {
    const beat = () => presence(true).catch(() => {});
    void beat();
    timer = setInterval(beat, 5000);
    timer.unref();
  };
  const previous = server.server.onclose;
  server.server.onclose = () => {
    clearInterval(timer);
    previous?.();
    void presence(false).catch(() => {});
  };
  await server.connect(new StdioServerTransport());
}

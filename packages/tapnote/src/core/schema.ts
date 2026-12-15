import { z } from 'zod';

/* ------------------------------------------------------------------ notes */

export const NOTE_STATUSES = ['queued', 'running', 'needs_answer', 'done'] as const;
export const NoteStatus = z.enum(NOTE_STATUSES);
export type NoteStatus = z.infer<typeof NoteStatus>;

export const SourceLocation = z.object({
  file: z.string().min(1),
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
});
export type SourceLocation = z.infer<typeof SourceLocation>;

/** What the developer pointed at. Adapters fill in as much as their platform can tell. */
export const Target = z.object({
  /** Page id from flow.json, such as `order`. */
  page: z.string().min(1).optional(),
  /** Component or widget name, such as `PayButton`. */
  component: z.string().min(1).optional(),
  source: SourceLocation.optional(),
  /** CSS selector or widget path, when there is no source location. */
  selector: z.string().min(1).optional(),
  /** Free text such as `web`, `ios`, `android`, `flutter-ios`. */
  platform: z.string().min(1).optional(),
  /** Path of a screenshot, relative to `.tapnote/`. */
  screenshot: z.string().min(1).optional(),
});
export type Target = z.infer<typeof Target>;

export const Exchange = z.object({
  question: z.string().min(1),
  answer: z.string().min(1).optional(),
  askedAt: z.string(),
  answeredAt: z.string().optional(),
});
export type Exchange = z.infer<typeof Exchange>;

export const NoteResult = z.object({
  summary: z.string(),
  filesChanged: z.array(z.string()).default([]),
});
export type NoteResult = z.infer<typeof NoteResult>;

export const Note = z.object({
  id: z.number().int().positive(),
  text: z.string().min(1),
  status: NoteStatus,
  /** Queue order: lower runs first. */
  rank: z.number(),
  target: Target.default({}),
  /** Page id this element should lead to. */
  linkTo: z.string().min(1).optional(),
  exchanges: z.array(Exchange).default([]),
  result: NoteResult.optional(),
  /** Name of the worker that claimed the note, such as `claude-code` or `codex`. */
  worker: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
});
export type Note = z.infer<typeof Note>;

export const NewNote = z.object({
  text: z.string().trim().min(1, 'Write what should happen').max(4000),
  target: Target.optional(),
  linkTo: z.string().min(1).optional(),
  /** `next` puts the note at the front of the queue. */
  priority: z.enum(['normal', 'next']).default('normal'),
});
export type NewNote = z.input<typeof NewNote>;

/* ------------------------------------------------------------------- flow */

const ID = /^[a-z0-9][a-z0-9_-]*$/i;

export const Page = z.object({
  id: z.string().regex(ID, 'Use letters, numbers, - and _ only'),
  name: z.string().min(1),
  route: z.string().optional(),
  /** Main source file of the page. */
  source: z.string().optional(),
  status: z.enum(['built', 'planned', 'found']).default('built'),
  description: z.string().optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
});
export type Page = z.infer<typeof Page>;

export const Anchor = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
export const Link = z.object({
  scanned: z.boolean().optional(),
  inferred: z.boolean().optional(),
  shared: z.boolean().optional(),
  anchor: Anchor.optional(),
  id: z.string().regex(ID),
  from: z.string(),
  to: z.string(),
  /** What makes the user move, such as `tap Pay`. */
  trigger: z.string().min(1),
  description: z.string().optional(),
  /** `pending` means a worker still has to build it. */
  status: z.enum(['built', 'planned', 'pending']).default('built'),
  /** Added by the web adapter while the developer navigated the running app. */
  recorded: z.boolean().optional(),
});
export type Link = z.infer<typeof Link>;

export const Flow = z
  .object({
    version: z.literal(1),
    pages: z.array(Page).default([]),
    links: z.array(Link).default([]),
  })
  .superRefine((flow, ctx) => {
    const pages = new Set<string>();
    flow.pages.forEach((page, i) => {
      if (pages.has(page.id))
        ctx.addIssue({ code: 'custom', path: ['pages', i, 'id'], message: `Duplicate page id "${page.id}"` });
      pages.add(page.id);
    });
    const links = new Set<string>();
    flow.links.forEach((link, i) => {
      if (links.has(link.id))
        ctx.addIssue({ code: 'custom', path: ['links', i, 'id'], message: `Duplicate link id "${link.id}"` });
      links.add(link.id);
      for (const end of ['from', 'to'] as const) {
        if (!pages.has(link[end]))
          ctx.addIssue({
            code: 'custom',
            path: ['links', i, end],
            message: `Link "${link.id}" points to unknown page "${link[end]}"`,
          });
      }
    });
  });
export type Flow = z.infer<typeof Flow>;

export const EMPTY_FLOW: Flow = { version: 1, pages: [], links: [] };

/* ----------------------------------------------------------------- config */

export const WorkerCommand = z.object({
  command: z.string().min(1),
  /** The note prompt is written to the command's standard input. */
  args: z.array(z.string()).default([]),
});
export type WorkerCommand = z.infer<typeof WorkerCommand>;

export const DEFAULT_WORKERS: Record<string, WorkerCommand> = {
  claude: { command: 'claude', args: ['-p', '--permission-mode', 'acceptEdits'] },
  codex: { command: 'codex', args: ['exec', '--sandbox', 'workspace-write', '-'] },
};

export const Config = z.object({
  port: z.number().int().min(1).max(65535).default(4711),
  /** When true, a worker takes the next note as soon as it finishes one. */
  autoRun: z.boolean().default(true),
  /** Worker used by `tapnote run` when `--worker` is not given. */
  worker: z.string().min(1).default('claude'),
  workers: z.record(z.string(), WorkerCommand).default({}),
  /** Browser origins allowed to call the daemon, such as `http://localhost:5173`. */
  allowedOrigins: z.array(z.string()).default([]),
});
export type Config = z.infer<typeof Config>;

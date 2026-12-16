import { z } from 'zod';
import { addFoundPages, nameFromRoute, routeKey } from './scan.js';
import type { Flow, Link, Page } from './schema.js';
import { Anchor } from './schema.js';

const route = z
  .string()
  .max(512)
  .regex(/^\/(?!\/)[\w/:.*-]*$/);
export const ScanMap = z
  .object({
    origin: z.string(),
    routes: z.array(route).max(250),
    captures: z
      .array(
        z.object({
          route,
          widgets: z
            .array(
              z.object({
                file: z.string().min(1).max(500),
                line: z.number().int().positive(),
                column: z.number().int().nonnegative(),
                name: z.string().max(120),
                label: z.string().max(100),
                anchor: Anchor,
              }),
            )
            .max(500)
            .optional(),
          links: z
            .array(
              z.object({
                label: z.string().trim().min(1).max(100),
                route,
                anchor: Anchor,
                shared: z.boolean().optional(),
                inferred: z.boolean().optional(),
              }),
            )
            .max(100),
        }),
      )
      .max(250),
  })
  .strict();

/** Only refresh links owned by the scanner. Keep recorded, planned and hand-edited links. */
export function mergeScan(flow: Flow, input: z.infer<typeof ScanMap>) {
  const pages = addFoundPages(
    flow,
    input.routes.map((route) => ({
      route,
      name: nameFromRoute(route),
      kind: 'go_router' as const,
      source: '',
    })),
  ).flow.pages;
  const byRoute = new Map(pages.filter((p) => p.route).map((p) => [routeKey(p.route ?? ''), p.id]));
  const links = [...flow.links];
  const ids = new Set(links.map((l) => l.id));
  let wired = 0;
  let inferred = 0;
  for (const capture of input.captures) {
    const from = byRoute.get(routeKey(capture.route));
    if (!from) continue;
    const seen = new Set<string>();
    const controls = new Set<string>();
    for (const pin of capture.links) {
      const to = byRoute.get(routeKey(pin.route)) ?? pageForPath({ ...flow, pages }, pin.route)?.id;
      if (!to || to === from) continue;
      const trigger = `tap ${pin.label}`;
      // Repeated cards can all say "View" and point at the same route template.
      const control = JSON.stringify([to, trigger, pin.anchor.x, pin.anchor.y]);
      if (controls.has(control)) continue;
      controls.add(control);
      const index = links.findIndex(
        (l) => l.from === from && l.to === to && l.trigger === trigger && !seen.has(l.id),
      );
      const old = links[index];
      if (old && !old.scanned) continue;
      const id = old?.id ?? uniqueId(`${from}-to-${to}`, ids);
      seen.add(id);
      ids.add(id);
      const link: Link = {
        id,
        from,
        to,
        trigger,
        status: 'built',
        scanned: true,
        ...(pin.inferred && { inferred: true }),
        anchor: pin.anchor,
        shared: pin.shared,
      };
      if (old) links[index] = link;
      else links.push(link);
      wired++;
      if (pin.inferred) inferred++;
    }
    for (let i = links.length - 1; i >= 0; i--) {
      const l = links[i];
      if (l?.scanned && l.from === from && !seen.has(l.id)) links.splice(i, 1);
    }
  }
  return { flow: { ...flow, pages, links }, wired, inferred };
}

/**
 * Marks the links from `from` to `to` that are still waiting to be built (`pending`) as `built`.
 * Returns the changed flow, or `undefined` when nothing changed.
 */
export function markLinkBuilt(flow: Flow, from: string, to: string): Flow | undefined {
  let changed = false;
  const links = flow.links.map((link) => {
    if (link.from !== from || link.to !== to || link.status !== 'pending') return link;
    changed = true;
    return { ...link, status: 'built' as const };
  });
  return changed ? { ...flow, links } : undefined;
}

/* --------------------------------------------------- pages from addresses */

const escapeRe = (s: string) => s.replace(/[.+*?^$()[\]{}|\\]/g, '\\$&');

/** Regex for a route such as `/order/:id` or `/docs/:slug*`, and how specific it is. */
function routePattern(route: string): { re: RegExp; score: number } {
  const parts = route.split('/').filter(Boolean);
  let score = 0;
  const body = parts
    .map((part) => {
      if (part.startsWith(':') && part.endsWith('*')) return '(?:/.*)?';
      if (part.startsWith(':')) {
        score += 1;
        return '/[^/]+';
      }
      score += 10;
      return `/${escapeRe(part)}`;
    })
    .join('');
  return { re: new RegExp(`^${body}/?$`, 'i'), score };
}

/**
 * The page of `flow.json` whose route matches an address such as `/order/42?x=1`.
 * A route without parameters wins over one with them (`/order/new` before `/order/:id`).
 */
export function pageForPath(flow: Flow, address: string): Page | undefined {
  let path = address.split(/[?#]/)[0] || '/';
  try {
    path = decodeURI(path);
  } catch {
    // keep it as it is
  }
  let best: { page: Page; score: number } | undefined;
  for (const page of flow.pages) {
    if (!page.route) continue;
    const { re, score } = routePattern(page.route);
    if (re.test(path) && (!best || score > best.score)) best = { page, score };
  }
  return best?.page;
}

export interface RecordedVisit {
  flow: Flow;
  link: Link;
  /** `added`: a new link; `built`: a planned or "to build" link is now built. */
  change: 'added' | 'built' | 'anchored';
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

/**
 * The developer went from page `from` to page `to` in the running app.
 * Adds the link if the flow does not have it yet, or marks a planned or "to build" link as built.
 * Repeated visits can attach or refresh a component pin. Unchanged visits return undefined.
 */
export function recordVisit(
  flow: Flow,
  from: string,
  to: string,
  trigger?: string,
  anchor?: Link['anchor'],
): RecordedVisit | undefined {
  const toPage = flow.pages.find((p) => p.id === to);
  if (from === to || !toPage || !flow.pages.some((p) => p.id === from)) return undefined;
  const existing = flow.links.filter((l) => l.from === from && l.to === to);
  const cleaned = trigger?.replace(/\s+/g, ' ').trim().slice(0, 80);
  const match = existing.find((l) => l.trigger === cleaned);
  const open = match ?? existing.find((l) => !l.anchor) ?? (!anchor ? existing[0] : undefined);
  if (!anchor && existing.some((l) => l.status === 'built')) return undefined;
  if (open) {
    if (open.status === 'built' && open.anchor && !open.recorded) return undefined;
    if (open.status === 'built' && open.anchor?.x === anchor?.x && open.anchor?.y === anchor?.y)
      return undefined;
    const link = {
      ...open,
      ...(anchor && { anchor }),
      ...(anchor && open.recorded && cleaned && { trigger: cleaned }),
      status: 'built' as const,
    };
    return {
      flow: { ...flow, links: flow.links.map((l) => (l === open ? link : l)) },
      link,
      change: open.status === 'built' ? 'anchored' : 'built',
    };
  }
  const link: Link = {
    ...(anchor && { anchor }),
    id: uniqueId(`${from}-to-${to}`, new Set(flow.links.map((l) => l.id))),
    from,
    to,
    trigger: cleaned || `open ${toPage.name}`,
    status: 'built',
    recorded: true,
  };
  return { flow: { ...flow, links: [...flow.links, link] }, link, change: 'added' };
}

/* ----------------------------------------------------------------- export */

/** Text that is safe inside a quoted Mermaid label. */
const mermaidText = (s: string) =>
  s.replace(/\s+/g, ' ').replace(/"/g, '#quot;').replace(/</g, '#lt;').replace(/>/g, '#gt;');

/** The flow as a Mermaid flowchart, for a README, SPEC.md or any Mermaid viewer. */
export function flowToMermaid(flow: Flow): string {
  const ids = new Map<string, string>();
  const taken = new Set<string>();
  for (const page of flow.pages) {
    const id = uniqueId(`p_${page.id.replace(/[^a-z0-9_]/gi, '_')}`, taken);
    taken.add(id);
    ids.set(page.id, id);
  }
  const lines = ['flowchart LR'];
  for (const page of flow.pages) {
    const label = mermaidText(page.name) + (page.route ? `<br/>${mermaidText(page.route)}` : '');
    const cls = page.status === 'built' ? '' : `:::${page.status}`;
    lines.push(`  ${ids.get(page.id)}["${label}"]${cls}`);
  }
  for (const link of flow.links) {
    const arrow = link.status === 'built' ? '-->' : '-.->';
    lines.push(`  ${ids.get(link.from)} ${arrow}|"${mermaidText(link.trigger)}"| ${ids.get(link.to)}`);
  }
  const used = new Set(flow.pages.map((p) => p.status));
  if (used.has('planned')) lines.push('  classDef planned stroke-dasharray: 5 5');
  if (used.has('found')) lines.push('  classDef found stroke-dasharray: 2 2');
  return `${lines.join('\n')}\n`;
}

const cell = (s: string | undefined) => (s ? s.replace(/\s+/g, ' ').replace(/\|/g, '\\|') : '');
const PAGE_STATUS = { built: 'built', planned: 'planned', found: 'found by scan' } as const;
const LINK_STATUS = { built: 'built', planned: 'planned', pending: 'to build' } as const;

/** The flow as Markdown: a Mermaid diagram, then tables of pages and links. */
export function flowToMarkdown(flow: Flow, title = 'App flow'): string {
  const name = (id: string) => flow.pages.find((p) => p.id === id)?.name ?? id;
  const out = [`# ${title}`, '', '```mermaid', flowToMermaid(flow).trimEnd(), '```', '', '## Pages', ''];
  if (flow.pages.length) {
    out.push('| Page | Route | Source | Status | Description |', '|---|---|---|---|---|');
    for (const p of flow.pages)
      out.push(
        `| ${cell(p.name)} (\`${p.id}\`) | ${p.route ? `\`${cell(p.route)}\`` : ''} | ${p.source ? `\`${cell(p.source)}\`` : ''} | ${PAGE_STATUS[p.status]} | ${cell(p.description)} |`,
      );
  } else out.push('No pages yet.');
  out.push('', '## Links', '');
  if (flow.links.length) {
    out.push('| From | To | Trigger | Status | Description |', '|---|---|---|---|---|');
    for (const l of flow.links)
      out.push(
        `| ${cell(name(l.from))} | ${cell(name(l.to))} | ${cell(l.trigger)} | ${LINK_STATUS[l.status]}${l.recorded ? ' (recorded)' : ''} | ${cell(l.description)} |`,
      );
  } else out.push('No links yet.');
  return `${out.join('\n')}\n`;
}

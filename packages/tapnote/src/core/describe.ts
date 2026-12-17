import type { Flow, Link, Note, Page } from './schema.js';
import { formatSource } from './source.js';

export interface PageContext {
  page?: Page;
  outgoing: Link[];
  incoming: Link[];
}

export function pageContext(flow: Flow, pageId: string): PageContext {
  return {
    page: flow.pages.find((p) => p.id === pageId),
    outgoing: flow.links.filter((l) => l.from === pageId),
    incoming: flow.links.filter((l) => l.to === pageId),
  };
}

function pageLabel(flow: Flow, id: string): string {
  const page = flow.pages.find((p) => p.id === id);
  if (!page) return `"${id}"`;
  return `"${page.name}"${page.route ? ` (${page.route})` : ''}`;
}

/** Plain-text description of a note, with the flow around it, for an AI worker to act on. */
export function describeNote(note: Note, flow: Flow): string {
  const out = [`Note #${note.id}`, '', `Request: ${note.text}`];
  const t = note.target;

  const where: string[] = [];
  if (t.component) where.push(`element <${t.component}>`);
  if (t.source) where.push(`source ${formatSource(t.source)}`);
  if (t.selector) where.push(`selector ${t.selector}`);
  if (t.platform) where.push(`platform ${t.platform}`);
  if (where.length) out.push(`${t.area ? 'Area inside' : 'Where'}: ${where.join(', ')}`);
  if (t.area) {
    const { shape, x, y, width, height } = t.area;
    const size = `${Math.round(width)}x${Math.round(height)} px at ${Math.round(x)},${Math.round(y)}`;
    out.push(
      `Drawn ${shape === 'circle' ? 'circle' : 'box'}: ${size} of the viewport. The note is about everything inside it.`,
    );
  }
  if (t.elements?.length) {
    out.push('Elements inside the drawn area:');
    for (const e of t.elements) {
      const bits: string[] = [];
      if (e.component) bits.push(`<${e.component}>`);
      if (e.source) bits.push(formatSource(e.source));
      if (e.selector) bits.push(`selector ${e.selector}`);
      if (bits.length) out.push(`- ${bits.join(', ')}`);
    }
  }
  if (t.page) out.push(`Page: ${pageLabel(flow, t.page)}`);
  if (t.url) {
    const size = t.viewport ? ` (window ${t.viewport.width}x${t.viewport.height})` : '';
    out.push(`Picked on: ${t.url}${size}`);
  }
  if (t.steps?.length) {
    const clicks = t.steps.map((s) => s.label ?? `click ${s.selector}`);
    out.push(`To reach it on that page: ${clicks.join(', then ')}`);
  }
  if (t.screenshot) out.push(`Screenshot: .tapnote/${t.screenshot}`);
  if (note.linkTo) {
    out.push(`Navigation: using this element should take the user to ${pageLabel(flow, note.linkTo)}.`);
  }

  const answered = note.exchanges.filter((e) => e.answer);
  if (answered.length) {
    out.push('', 'Earlier questions and the developer’s answers:');
    for (const e of answered) out.push(`- Q: ${e.question}`, `  A: ${e.answer}`);
  }

  if (t.page) {
    const ctx = pageContext(flow, t.page);
    if (ctx.page?.description || ctx.outgoing.length || ctx.incoming.length) {
      out.push('', 'Agreed flow around this page (from .tapnote/flow.json):');
      if (ctx.page?.description) out.push(`- Purpose: ${ctx.page.description}`);
      for (const l of ctx.outgoing) {
        const state = l.status === 'built' ? '' : ` [${l.status}]`;
        out.push(`- Leads to ${pageLabel(flow, l.to)} on: ${l.trigger}${state}`);
      }
      for (const l of ctx.incoming) out.push(`- Reached from ${pageLabel(flow, l.from)} on: ${l.trigger}`);
    }
  }
  return out.join('\n');
}

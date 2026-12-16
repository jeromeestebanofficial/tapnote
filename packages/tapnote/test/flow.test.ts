import { describe, expect, it } from 'vitest';
import {
  flowToMarkdown,
  flowToMermaid,
  mergeScan,
  pageForPath,
  recordVisit,
  ScanMap,
} from '../src/core/flow.js';
import type { Flow } from '../src/core/schema.js';

const flow = (): Flow => ({
  version: 1,
  pages: [
    { id: 'home', name: 'Home', route: '/', status: 'built' },
    { id: 'order', name: 'Order', route: '/order/:id', status: 'built' },
    { id: 'new-order', name: 'New "order"', route: '/order/new', status: 'planned' },
    { id: 'docs', name: 'Docs', route: '/docs/:slug*', status: 'found' },
    { id: 'pay', name: 'Pay', route: '/pay', status: 'built' },
  ],
  links: [{ id: 'plan', from: 'order', to: 'pay', trigger: 'tap Pay', status: 'planned' }],
});

describe('preview scan', () => {
  it('keeps distinct buttons with the same label on repeated cards across scans', () => {
    const left = { route: '/order/42/', label: 'View', anchor: { x: 0.2, y: 0.7 } };
    const right = { ...left, route: '/order/43/', anchor: { x: 0.8, y: 0.7 } };
    const input = {
      origin: 'http://localhost:3000',
      routes: [],
      captures: [{ route: '/', links: [left, right, left] }],
    };
    const result = mergeScan(flow(), input);
    expect(result.wired).toBe(2);
    expect(result.flow.links.slice(1).map((l) => l.anchor)).toEqual([left.anchor, right.anchor]);
    expect(mergeScan(result.flow, input)).toEqual(result);
  });
  it('updates measured pins without duplicating links or losing user edits on rescan', () => {
    const pin = { route: '/order/42', label: 'View', anchor: { x: 0.2, y: 0.6 }, shared: true };
    const input = {
      origin: 'http://localhost:3000',
      routes: ['/extra', '/order/:key'],
      captures: [
        { route: '/', links: [pin, pin] },
        { route: '/order/:id', links: [{ ...pin, label: 'Pay', route: '/pay' }] },
      ],
    };
    const first = mergeScan(flow(), input);
    expect(first.flow.pages).toHaveLength(6);
    expect(first.wired).toBe(1);
    expect(first.flow.links[0]).toEqual(flow().links[0]);
    expect(first.flow.links[1]).toMatchObject({
      to: 'order',
      shared: true,
      scanned: true,
      anchor: pin.anchor,
    });
    expect(mergeScan(first.flow, input)).toEqual(first);
    expect(mergeScan(first.flow, { ...input, captures: [] }).flow.links).toEqual(first.flow.links);
    expect(mergeScan(first.flow, { ...input, captures: [{ route: '/', links: [] }] }).flow.links).toEqual(
      flow().links,
    );
  });
  it('rejects external destinations and invalid coordinates', () => {
    const input = { origin: 'http://localhost:3000', routes: ['//other.test'], captures: [] };
    expect(ScanMap.safeParse(input).success).toBe(false);
    expect(
      ScanMap.safeParse({
        ...input,
        routes: [],
        captures: [{ route: '/', links: [{ route: '/pay', label: 'Pay', anchor: { x: 2, y: 0 } }] }],
      }).success,
    ).toBe(false);
  });
});

describe('pageForPath', () => {
  it('matches routes with parameters, preferring the most specific one', () => {
    const f = flow();
    expect(pageForPath(f, '/')?.id).toBe('home');
    expect(pageForPath(f, '/order/42?tab=items#top')?.id).toBe('order');
    expect(pageForPath(f, '/order/new/')?.id).toBe('new-order');
    expect(pageForPath(f, '/ORDER/7')?.id).toBe('order');
    expect(pageForPath(f, '/docs/a/b/c')?.id).toBe('docs');
    expect(pageForPath(f, '/nowhere')).toBeUndefined();
  });
});

describe('recordVisit', () => {
  it('pins legacy links, updates moved buttons and separates distinct triggers', () => {
    const first = recordVisit(flow(), 'home', 'order');
    if (!first) throw new Error('Expected a recorded visit');
    const pin = { x: 0.2, y: 0.75 };
    const next = recordVisit(first.flow, 'home', 'order', 'tap Login', pin);
    if (!next) throw new Error('Expected a recorded visit');
    expect(next.link).toMatchObject({ id: first.link.id, trigger: 'tap Login', anchor: pin });
    expect(recordVisit(next.flow, 'home', 'order', 'tap Login', pin)).toBeUndefined();
    const moved = recordVisit(next.flow, 'home', 'order', 'tap Login', { x: 0.4, y: 0.6 });
    if (!moved) throw new Error('Expected a recorded visit');
    expect(moved.link.id).toBe(first.link.id);
    const another = recordVisit(moved.flow, 'home', 'order', 'tap Continue', pin);
    if (!another) throw new Error('Expected a recorded visit');
    expect(another.link.id).not.toBe(first.link.id);
  });
  it('adds a recorded link with the trigger, once', () => {
    const first = recordVisit(flow(), 'home', 'order', '  tap   Open order ');
    expect(first?.change).toBe('added');
    expect(first?.link).toEqual({
      id: 'home-to-order',
      from: 'home',
      to: 'order',
      trigger: 'tap Open order',
      status: 'built',
      recorded: true,
    });
    if (!first) throw new Error('expected a link');
    expect(recordVisit(first.flow, 'home', 'order', 'tap again')).toBeUndefined();
  });

  it('names the link after the page when nothing was clicked', () => {
    expect(recordVisit(flow(), 'pay', 'home')?.link.trigger).toBe('open Home');
  });

  it('turns a planned link into a built one', () => {
    const result = recordVisit(flow(), 'order', 'pay', 'tap Checkout');
    expect(result?.change).toBe('built');
    expect(result?.flow.links).toEqual([
      { id: 'plan', from: 'order', to: 'pay', trigger: 'tap Pay', status: 'built' },
    ]);
  });

  it('ignores the same page and unknown pages', () => {
    expect(recordVisit(flow(), 'home', 'home')).toBeUndefined();
    expect(recordVisit(flow(), 'home', 'missing')).toBeUndefined();
  });
});

describe('export', () => {
  it('writes Mermaid with escaped labels and dashed planned parts', () => {
    const text = flowToMermaid(flow());
    expect(text).toContain('flowchart LR');
    expect(text).toContain('p_new_order["New #quot;order#quot;<br/>/order/new"]:::planned');
    expect(text).toContain('p_order -.->|"tap Pay"| p_pay');
    expect(text).toContain('classDef planned');
    expect(text).toContain('classDef found');
  });

  it('keeps Mermaid ids unique', () => {
    const f: Flow = {
      version: 1,
      pages: [
        { id: 'a-b', name: 'One', status: 'built' },
        { id: 'a_b', name: 'Two', status: 'built' },
      ],
      links: [{ id: 'x', from: 'a-b', to: 'a_b', trigger: 'go', status: 'built' }],
    };
    expect(flowToMermaid(f)).toContain('p_a_b -->|"go"| p_a_b-2');
  });

  it('writes Markdown with the diagram and tables', () => {
    const recorded = recordVisit(flow(), 'home', 'order', 'tap A | B');
    if (!recorded) throw new Error('expected a link');
    const text = flowToMarkdown(recorded.flow);
    expect(text).toMatch(/^# App flow\n\n```mermaid\nflowchart LR/);
    expect(text).toContain('| New "order" (`new-order`) | `/order/new` |  | planned |  |');
    expect(text).toContain('| Home | Order | tap A \\| B | built (recorded) |  |');
    expect(text).toContain('| Order | Pay | tap Pay | planned |  |');
  });
});

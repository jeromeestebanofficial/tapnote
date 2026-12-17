import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, readFlow, resolveWorker, writeFlow } from '../src/core/config.js';
import { describeNote } from '../src/core/describe.js';
import { isTapnoteError } from '../src/core/errors.js';
import { findProjectRoot, tapnotePaths } from '../src/core/paths.js';
import { type Flow, NewNote, type Note } from '../src/core/schema.js';
import { formatSource, parseSource, projectRelative } from '../src/core/source.js';
import { detectProject, initProject } from '../src/init/init.js';
import { type TempProject, tempProject } from './helpers.js';

const projects: TempProject[] = [];
async function project(init = true) {
  const p = await tempProject({ init });
  projects.push(p);
  return p.root;
}
afterEach(async () => {
  await Promise.all(projects.splice(0).map((p) => p.cleanup()));
});

describe('parseSource', () => {
  it.each([
    ['src/App.tsx', { file: 'src/App.tsx' }],
    ['src/App.tsx:12', { file: 'src/App.tsx', line: 12 }],
    ['src/App.tsx:12:5', { file: 'src/App.tsx', line: 12, column: 5 }],
    ['C:\\work\\app\\main.dart:42', { file: 'C:\\work\\app\\main.dart', line: 42 }],
  ])('parses %s', (input, expected) => {
    expect(parseSource(input)).toEqual(expected);
    expect(formatSource(parseSource(input))).toBe(input);
  });
});

const flow: Flow = {
  version: 1,
  pages: [
    {
      id: 'order',
      name: 'Order',
      route: '/order',
      status: 'built',
      description: 'Take an order for a table',
    },
    { id: 'payment', name: 'Payment', route: '/payment', status: 'built' },
    { id: 'tables', name: 'Tables', status: 'built' },
  ],
  links: [
    { id: 'l1', from: 'tables', to: 'order', trigger: 'tap a table', status: 'built' },
    { id: 'l2', from: 'order', to: 'payment', trigger: 'tap Pay', status: 'pending' },
  ],
};

describe('describeNote', () => {
  it('includes the element, the page flow and earlier answers', () => {
    const note: Note = {
      id: 12,
      text: 'Ask before charging',
      status: 'running',
      rank: 0,
      target: {
        component: 'PayButton',
        source: { file: 'src/Order.tsx', line: 88 },
        page: 'order',
        platform: 'web',
      },
      linkTo: 'payment',
      exchanges: [{ question: 'Dialog or sheet?', answer: 'Dialog', askedAt: 'x', answeredAt: 'y' }],
      createdAt: 'x',
      updatedAt: 'x',
    };
    const text = describeNote(note, flow);
    expect(text).toContain('Request: Ask before charging');
    expect(text).toContain('element <PayButton>, source src/Order.tsx:88, platform web');
    expect(text).toContain('Page: "Order" (/order)');
    expect(text).toContain('should take the user to "Payment" (/payment)');
    expect(text).toContain('- Q: Dialog or sheet?\n  A: Dialog');
    expect(text).toContain('- Purpose: Take an order for a table');
    expect(text).toContain('- Leads to "Payment" (/payment) on: tap Pay [pending]');
    expect(text).toContain('- Reached from "Tables" on: tap a table');
  });

  it('lists every element inside a drawn area', () => {
    const target = NewNote.parse({
      text: 'Line these up',
      target: {
        selector: 'main > section',
        platform: 'web',
        area: { shape: 'circle', x: 10.4, y: 20, width: 300, height: 120 },
        elements: [
          { component: 'PayButton', source: { file: 'src/Order.tsx', line: 88 } },
          { selector: 'main > section > p' },
        ],
      },
    }).target as Note['target'];
    const note: Note = {
      id: 3,
      text: 'Line these up',
      status: 'queued',
      rank: 0,
      target,
      exchanges: [],
      createdAt: 'x',
      updatedAt: 'x',
    };
    const text = describeNote(note, flow);
    expect(text).toContain('Area inside: selector main > section, platform web');
    expect(text).toContain('Drawn circle: 300x120 px at 10,20');
    expect(text).toContain('- <PayButton>, src/Order.tsx:88');
    expect(text).toContain('- selector main > section > p');
  });

  it('tells the agent which clicks on the page led to the element', () => {
    const target = NewNote.parse({
      text: 'Bigger close button',
      target: {
        selector: 'dialog > button',
        url: '/orders',
        steps: [{ selector: 'main > button', label: 'tap Settings' }, { selector: '#tab-2' }],
      },
    }).target as Note['target'];
    const note: Note = {
      id: 4,
      text: 'Bigger close button',
      status: 'queued',
      rank: 0,
      target,
      exchanges: [],
      createdAt: 'x',
      updatedAt: 'x',
    };
    expect(describeNote(note, flow)).toContain('To reach it on that page: tap Settings, then click #tab-2');
    const step = { selector: 'button' };
    expect(() => NewNote.parse({ text: 'x', target: { steps: Array(11).fill(step) } })).toThrow();
    expect(() => NewNote.parse({ text: 'x', target: { steps: [{ selector: '' }] } })).toThrow();
  });
});

describe('flow and config files', () => {
  it('round-trips a valid flow and rejects links to unknown pages', async () => {
    const paths = tapnotePaths(await project());
    expect(await readFlow(paths)).toEqual({ version: 1, pages: [], links: [] });
    await writeFlow(paths, flow);
    expect(await readFlow(paths)).toEqual(flow);

    const broken = { ...flow, links: [{ id: 'x', from: 'order', to: 'nowhere', trigger: 'tap' }] };
    await expect(writeFlow(paths, broken)).rejects.toSatisfy(
      (e) => isTapnoteError(e, 'INVALID') && e.message.includes('unknown page "nowhere"'),
    );
  });

  it('resolves built-in and custom workers', async () => {
    const config = await loadConfig(tapnotePaths(await project()));
    expect(resolveWorker(config)).toMatchObject({ name: 'claude', command: 'claude' });
    expect(resolveWorker(config, 'codex')).toMatchObject({
      command: 'codex',
      args: ['exec', '--sandbox', 'workspace-write', '-'],
    });
    expect(() => resolveWorker(config, 'nope')).toThrow(/Unknown worker "nope"/);
  });

  it('finds the project root from a subfolder', async () => {
    const root = await project();
    const deep = join(root, 'src', 'screens');
    await mkdir(deep, { recursive: true });
    expect(findProjectRoot(deep)).toBe(tapnotePaths(root).root);
    expect(findProjectRoot(await project(false))).toBeNull();
  });
});

describe('init', () => {
  it('creates the .tapnote folder and keeps existing files on a second run', async () => {
    const root = await project(false);
    const first = await initProject(root);
    expect(first.created).toEqual(['.tapnote/config.json', '.tapnote/flow.json', '.tapnote/.gitignore']);
    const second = await initProject(root);
    expect(second.created).toEqual([]);
    expect(second.kept).toHaveLength(3);
    expect((await loadConfig(tapnotePaths(root))).port).toBe(4711);
  });

  it('detects Flutter', async () => {
    const root = await project(false);
    await writeFile(join(root, 'pubspec.yaml'), 'name: pos\ndependencies:\n  flutter:\n    sdk: flutter\n');
    await mkdir(join(root, 'android'));
    expect(await detectProject(root)).toEqual({ platforms: ['flutter'], frameworks: ['Flutter'] });
  });

  it('detects web frameworks', async () => {
    const root = await project(false);
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { next: '15', react: '19' } }),
    );
    expect(await detectProject(root)).toEqual({ platforms: ['web'], frameworks: ['Next.js', 'React'] });
  });

  it('detects Expo as React Native, not web', async () => {
    const root = await project(false);
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { expo: '52', react: '19' } }),
    );
    expect(await detectProject(root)).toEqual({ platforms: ['react-native'], frameworks: ['Expo'] });
  });
});

describe('projectRelative', () => {
  it('makes absolute paths and file URIs inside the project relative', () => {
    expect(projectRelative('C:\\work\\app', 'file:///C:/work/app/lib/pay.dart')).toBe('lib/pay.dart');
    expect(projectRelative('C:\\work\\app', 'c:\\Work\\App\\lib\\a%20b.dart')).toBe('lib/a%20b.dart');
    expect(projectRelative('C:\\work\\app', 'file:///C:/work/app/lib/a%20b.dart')).toBe('lib/a b.dart');
    expect(projectRelative('/home/me/app', '/home/me/app/lib/main.dart')).toBe('lib/main.dart');
    expect(projectRelative('/home/me/app', '/home/me/other/x.dart')).toBe('/home/me/other/x.dart');
    expect(projectRelative('/home/me/app', 'src/App.tsx')).toBe('src/App.tsx');
  });
});

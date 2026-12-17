import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTapnoteError } from '../src/core/errors.js';
import { tapnotePaths } from '../src/core/paths.js';
import { TapnoteClient } from '../src/daemon/client.js';
import { type Daemon, startDaemon } from '../src/daemon/server.js';
import { type TempProject, tempProject } from './helpers.js';

let project: TempProject;
let daemon: Daemon;
beforeEach(async () => {
  project = await tempProject();
  daemon = await startDaemon({ root: project.root, version: 'test', port: 0 });
});
afterEach(async () => {
  await daemon.close();
  await project.cleanup();
});

/** Raw request, so tests can send headers that fetch() does not allow, such as Host. */
function raw(path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: daemon.port, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => {
        body += c;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('daemon security', () => {
  it('only accepts fixed project actions and reports missing dev apps without spawning', async () => {
    const action = async (body: unknown) =>
      fetch(`${daemon.url}/api/studio/project`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${daemon.token}`,
          origin: daemon.url,
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify(body),
      });
    expect((await action({ action: 'start', command: 'something' })).status).toBe(400);
    expect(await (await action({ action: 'start' })).json()).toMatchObject({
      state: 'error',
      managed: false,
    });
    expect(await (await action({ action: 'disable' })).json()).toMatchObject({ auto: false });
    expect(await (await action({ action: 'enable' })).json()).toMatchObject({ auto: true });
  });
  it('limits Live app requests to the authenticated local dashboard', async () => {
    const origin = 'http://localhost:3333';
    await writeFile(tapnotePaths(project.root).config, JSON.stringify({ allowedOrigins: [origin] }));
    const page = await fetch(daemon.url);
    expect(page.headers.get('content-security-policy')).toContain(`frame-src ${origin};`);
    const headers = {
      authorization: `Bearer ${daemon.token}`,
      origin: daemon.url,
      'sec-fetch-site': 'same-origin',
    };
    const post = (route: string, h: Record<string, string>) =>
      fetch(`${daemon.url}/api/studio/${route}`, { method: 'POST', headers: h, body: '{}' });
    expect((await post('origins', {})).status).toBe(401);
    expect(await (await post('origins', headers)).json()).toEqual({ origins: [origin] });
    for (const route of [
      'project',
      'origins',
      'android',
      'frame',
      'input',
      'reverse',
      'codex-auto',
      'agents',
      'start',
      'stop',
      'mcp',
    ]) {
      expect((await post(route, { ...headers, origin })).status).toBe(403);
      expect((await post(route, { ...headers, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    }
    expect((await post('input', headers)).status).toBe(400);
    await writeFile(tapnotePaths(project.root).config, JSON.stringify({ allowedOrigins: [] }));
    expect(await (await post('origins', headers)).json()).toEqual({ origins: [] });
  });

  it('answers health checks without a token but nothing else', async () => {
    expect((await fetch(`${daemon.url}/api/health`)).status).toBe(200);
    expect((await fetch(`${daemon.url}/api/notes`)).status).toBe(401);
    const wrong = await fetch(`${daemon.url}/api/notes`, { headers: { authorization: 'Bearer nope' } });
    expect(wrong.status).toBe(401);
    const right = await fetch(`${daemon.url}/api/notes`, {
      headers: { authorization: `Bearer ${daemon.token}` },
    });
    expect(right.status).toBe(200);
  });

  it('registers project components for the picker behind the token', async () => {
    await mkdir(join(project.root, 'src'), { recursive: true });
    await writeFile(
      join(project.root, 'src', 'Card.tsx'),
      'export function Card() {\n  return <div />;\n}\n',
    );
    expect((await fetch(`${daemon.url}/api/components`)).status).toBe(401);
    const res = await fetch(`${daemon.url}/api/components`, {
      headers: { authorization: `Bearer ${daemon.token}` },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { components: Record<string, unknown> }).components.Card).toEqual([
      { file: 'src/Card.tsx', line: 1 },
    ]);
    const foreign = await fetch(`${daemon.url}/api/components`, {
      headers: { authorization: `Bearer ${daemon.token}`, origin: 'http://evil.example' },
    });
    expect(foreign.status).toBe(403);
  });

  it('serves redesign mockups behind the token and removes them with the note', async () => {
    const auth = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };
    const created = await fetch(`${daemon.url}/api/notes`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: 'Redesign page · Home' }),
    });
    const { note } = (await created.json()) as { note: { id: number } };
    const folder = join(project.root, '.tapnote', 'proposals', `note-${note.id}`);
    await mkdir(join(folder, 'option-3.html'), { recursive: true });
    await writeFile(join(folder, 'option-2.html'), '<title>Option 2 · Bold</title>');
    await writeFile(join(folder, 'option-1.html'), '<title>Option 1 · Calm</title>');
    await writeFile(join(folder, 'notes.html'), 'ignored');
    await writeFile(join(folder, 'option-4.html'), ' ');
    const url = `${daemon.url}/api/notes/${note.id}/proposals`;
    expect((await fetch(url)).status).toBe(401);
    const res = await fetch(url, { headers: auth });
    const { proposals, drafts } = (await res.json()) as {
      proposals: { name: string; path: string; html: string }[];
      drafts: unknown[];
    };
    expect(drafts).toEqual([]);
    expect(proposals).toEqual([
      {
        name: 'option-1.html',
        path: `.tapnote/proposals/note-${note.id}/option-1.html`,
        html: '<title>Option 1 · Calm</title>',
      },
      {
        name: 'option-2.html',
        path: `.tapnote/proposals/note-${note.id}/option-2.html`,
        html: '<title>Option 2 · Bold</title>',
      },
    ]);
    expect((await fetch(`${daemon.url}/api/notes/999/proposals`, { headers: auth })).status).toBe(404);
    await fetch(`${daemon.url}/api/notes/${note.id}`, { method: 'DELETE', headers: auth });
    expect(existsSync(folder)).toBe(false);
    expect(await readFile(join(project.root, '.tapnote', '.gitignore'), 'utf8')).toMatch(/^proposals\/$/m);
  });

  it('lists redesign drafts built in the app and removes only their draft files with the note', async () => {
    const auth = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };
    const created = await fetch(`${daemon.url}/api/notes`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: 'Redesign page · Home' }),
    });
    const { note } = (await created.json()) as { note: { id: number } };
    const draftDir = join(project.root, 'app', 'tapnote-draft', `note-${note.id}`, 'option-1');
    await mkdir(draftDir, { recursive: true });
    await writeFile(join(draftDir, 'page.tsx'), 'export default function Draft() {}');
    await writeFile(join(project.root, 'app', 'page.tsx'), 'real page');
    const folder = join(project.root, '.tapnote', 'proposals', `note-${note.id}`);
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, 'drafts.json'),
      JSON.stringify([
        { option: 2, title: 'Bold', summary: 'Big hero.', path: '//evil.example/x', files: [] },
        {
          option: 1,
          title: 'Calm',
          summary: 'Quiet list.',
          path: `/tapnote-draft/note-${note.id}/option-1`,
          files: [`app/tapnote-draft/note-${note.id}/option-1/page.tsx`, 'app/page.tsx', '../outside.txt'],
        },
      ]),
    );
    const res = await fetch(`${daemon.url}/api/notes/${note.id}/proposals`, { headers: auth });
    const { drafts } = (await res.json()) as { drafts: unknown[] };
    expect(drafts).toEqual([
      {
        option: 1,
        title: 'Calm',
        summary: 'Quiet list.',
        path: `/tapnote-draft/note-${note.id}/option-1`,
        files: [`app/tapnote-draft/note-${note.id}/option-1/page.tsx`],
      },
    ]);
    await fetch(`${daemon.url}/api/notes/${note.id}`, { method: 'DELETE', headers: auth });
    expect(existsSync(join(project.root, 'app', 'tapnote-draft'))).toBe(false);
    expect(await readFile(join(project.root, 'app', 'page.tsx'), 'utf8')).toBe('real page');
    expect(existsSync(folder)).toBe(false);
  });

  it('serves and removes Flutter drafts under a tapnote_draft folder', async () => {
    const auth = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };
    const created = await fetch(`${daemon.url}/api/notes`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: 'Redesign page · Today' }),
    });
    const { note } = (await created.json()) as { note: { id: number } };
    const file = `lib/tapnote_draft/note_${note.id}/option_1.dart`;
    await mkdir(join(project.root, 'lib', 'tapnote_draft', `note_${note.id}`), { recursive: true });
    await writeFile(join(project.root, file), 'class TapnoteDraft {}');
    const folder = join(project.root, '.tapnote', 'proposals', `note-${note.id}`);
    await mkdir(folder, { recursive: true });
    const path = `/?tapnote-draft=note-${note.id}-option-1`;
    await writeFile(
      join(folder, 'drafts.json'),
      JSON.stringify([{ option: 1, title: 'Calm', path, files: [file] }]),
    );
    const res = await fetch(`${daemon.url}/api/notes/${note.id}/proposals`, { headers: auth });
    const { drafts } = (await res.json()) as { drafts: { path: string; files: string[] }[] };
    expect(drafts.map((d) => [d.path, d.files])).toEqual([[path, [file]]]);
    await fetch(`${daemon.url}/api/notes/${note.id}`, { method: 'DELETE', headers: auth });
    expect(existsSync(join(project.root, 'lib', 'tapnote_draft'))).toBe(false);
    expect(existsSync(join(project.root, 'lib'))).toBe(true);
  });

  it('serves the Inbox app at the root address with a strict content policy', async () => {
    const res = await fetch(`${daemon.url}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await res.text();
    expect(html).toContain('<title>tapnote</title>');
    expect(html).not.toContain(daemon.token);
  });

  it('lets its own page call the API, but still asks for the token', async () => {
    const own = { host: `127.0.0.1:${daemon.port}`, origin: `http://127.0.0.1:${daemon.port}` };
    expect((await raw('/api/notes', { ...own, authorization: `Bearer ${daemon.token}` })).status).toBe(200);
    expect((await raw('/api/notes', own)).status).toBe(401);
  });

  it('serves screenshots only with the token and only with safe names', async () => {
    await mkdir(tapnotePaths(project.root).shotsDir, { recursive: true });
    await writeFile(join(tapnotePaths(project.root).shotsDir, 'a.png'), 'png-bytes');
    const host = { host: `127.0.0.1:${daemon.port}` };
    expect((await raw('/api/shots/a.png', host)).status).toBe(401);
    const ok = await raw(`/api/shots/a.png?token=${daemon.token}`, host);
    expect(ok.status).toBe(200);
    expect(ok.body).toBe('png-bytes');
    expect((await raw(`/api/shots/..%2Fconfig.json?token=${daemon.token}`, host)).status).toBe(404);
    expect((await raw(`/api/shots/missing.png?token=${daemon.token}`, host)).status).toBe(404);
  });

  it('keeps agent output per note and drops it when the note is queued again', async () => {
    const client = new TapnoteClient(daemon.url, daemon.token);
    const note = await client.addNote({ text: 'make it blue' });
    const { note: owner } = await client.claim({ worker: 'test' });
    if (!owner) throw new Error('Expected claim');
    await client.postOutput(note.id, 'step 1\n', owner.claim);
    await client.postOutput(note.id, 'step 2\n', owner.claim);
    expect(await client.getOutput(note.id)).toBe('step 1\nstep 2\n');
    await client.requeue(note.id);
    expect(await client.getOutput(note.id)).toBe('');
  });

  it('redoes a finished note over the API and refuses one that is not done', async () => {
    const client = new TapnoteClient(daemon.url, daemon.token);
    const note = await client.addNote({ text: 'make it blue' });
    await expect(client.redo(note.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    const { note: owner } = await client.claim({ worker: 'test' });
    if (!owner) throw new Error('Expected claim');
    await client.complete(note.id, { summary: 'Made it red' }, owner.claim);
    const redone = await client.redo(note.id, 'Blue please');
    expect(redone).toMatchObject({ status: 'queued' });
    expect(redone.exchanges.at(-1)?.answer).toBe('Blue please');
  });

  it('keeps the claim private and rejects stale output after same-name reassignment', async () => {
    const client = new TapnoteClient(daemon.url, daemon.token);
    const { id } = await client.addNote({ text: 'one' });
    const { note: old } = await client.claim({ worker: 'same' });
    if (!old) throw new Error('Expected first claim');
    await client.requeue(id);
    const { note: fresh } = await client.claim({ worker: 'same' });
    if (!fresh) throw new Error('Expected second claim');
    expect(await client.getNote(id)).not.toHaveProperty('claim');
    expect((await client.listNotes())[0]).not.toHaveProperty('claim');
    expect(await client.requeue(id, old.claim)).not.toHaveProperty('claim');
    await expect(client.checkClaim(id, old.claim)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(client.postOutput(id, 'late', old.claim)).rejects.toMatchObject({ code: 'CONFLICT' });
    await client.checkClaim(id, fresh.claim);
    await client.postOutput(id, 'new', fresh.claim);
    expect(await client.getOutput(id)).toBe('new');
  });

  it('refuses requests for another host name (DNS rebinding)', async () => {
    const res = await raw('/api/health', { host: `evil.example:${daemon.port}` });
    expect(res.status).toBe(403);
  });

  it('refuses browser requests from origins that are not allowed', async () => {
    const res = await raw('/api/notes', {
      host: `127.0.0.1:${daemon.port}`,
      origin: 'https://evil.example',
      authorization: `Bearer ${daemon.token}`,
    });
    expect(res.status).toBe(403);
    expect(res.body).toContain('allowedOrigins');
  });

  it('serves the web overlay with the token only to allowed origins', async () => {
    const host = { host: `127.0.0.1:${daemon.port}` };
    const devOrigin = 'http://localhost:5173';
    // No Origin header (a plain <script> tag, or another page without crossorigin): refused.
    expect((await raw('/tapnote.js', host)).status).toBe(403);
    // An origin that is not allowed: refused, so other sites can't read the token.
    const evil = await raw('/tapnote.js', { ...host, origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(evil.body).not.toContain(daemon.token);
    // The dev server's origin is added to config.json while the daemon runs (as the Vite plugin does).
    const paths = tapnotePaths(project.root);
    const config = JSON.parse(await readFile(paths.config, 'utf8'));
    await writeFile(paths.config, JSON.stringify({ ...config, allowedOrigins: [devOrigin] }));
    const ok = await raw('/tapnote.js', { ...host, origin: devOrigin });
    expect(ok.status).toBe(200);
    expect(ok.body).toContain(daemon.token);
    expect(ok.body).toContain('Alt + right-click');
  });

  it('stops allowing an origin once it is removed from config.json', async () => {
    const host = { host: `127.0.0.1:${daemon.port}` };
    const devOrigin = 'http://localhost:5173';
    const paths = tapnotePaths(project.root);
    const config = JSON.parse(await readFile(paths.config, 'utf8'));
    await writeFile(paths.config, JSON.stringify({ ...config, allowedOrigins: [devOrigin] }));
    expect((await raw('/tapnote.js', { ...host, origin: devOrigin })).status).toBe(200);
    await writeFile(paths.config, JSON.stringify({ ...config, allowedOrigins: [] }));
    expect((await raw('/tapnote.js', { ...host, origin: devOrigin })).status).toBe(403);
    const gone = await raw('/api/queue', {
      ...host,
      origin: devOrigin,
      authorization: `Bearer ${daemon.token}`,
    });
    expect(gone.status).toBe(403);
    // The daemon's own address (the Inbox) stays allowed.
    const own = await raw('/api/queue', {
      ...host,
      origin: `http://127.0.0.1:${daemon.port}`,
      authorization: `Bearer ${daemon.token}`,
    });
    expect(own.status).toBe(200);
  });

  it('closes revoked streams before delivering new notes and denies unreadable permissions', async () => {
    const { config } = tapnotePaths(project.root);
    const origin = 'http://localhost:5173';
    const allowed = JSON.stringify({ allowedOrigins: [origin] });
    await writeFile(config, allowed);
    const headers = { origin, authorization: `Bearer ${daemon.token}` };
    const res = await fetch(`${daemon.url}/api/events`, { headers, signal: AbortSignal.timeout(4000) });
    const reader = res.body?.getReader();
    if (!reader) throw new Error('Expected event stream');
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: hello');
    await daemon.queue.add({ text: 'visible' });
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('visible');
    await writeFile(config, JSON.stringify({ allowedOrigins: [] }));
    await daemon.queue.add({ text: 'private' });
    expect((await reader.read()).done).toBe(true);
    await writeFile(config, allowed);
    const overlay = () => raw('/tapnote.js', { host: `127.0.0.1:${daemon.port}`, origin });
    expect((await overlay()).status).toBe(200);
    await writeFile(config, '{');
    expect((await overlay()).status).toBe(403);
    expect(
      (await fetch(`${daemon.url}/api/queue`, { headers: { ...headers, origin: daemon.url } })).status,
    ).toBe(200);
    await writeFile(config, allowed);
    expect((await overlay()).status).toBe(200);
  });

  it('revokes idle streams and rechecks permissions before granting a waiting claim', async () => {
    const { config } = tapnotePaths(project.root);
    const origin = 'http://localhost:5173';
    await writeFile(config, JSON.stringify({ allowedOrigins: [origin] }));
    const headers = { origin, authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };
    const signal = AbortSignal.timeout(4500);
    const res = await fetch(`${daemon.url}/api/events`, { headers, signal });
    const reader = res.body?.getReader();
    if (!reader) throw new Error('Expected event stream');
    await reader.read();
    const claim = vi.spyOn(daemon.queue, 'claim');
    const waiting = fetch(`${daemon.url}/api/queue/claim`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({ worker: 'waiting', waitSeconds: 4 }),
    });
    await expect.poll(() => claim.mock.calls.length).toBe(1);
    await writeFile(config, JSON.stringify({ allowedOrigins: [] }));
    expect((await reader.read()).done).toBe(true);
    await daemon.queue.add({ text: 'still waiting' });
    expect((await waiting).status).toBe(403);
    expect(daemon.queue.counts().queued).toBe(1);
  });

  it('rejects an upload after revocation even with a successful preflight and a valid token', async () => {
    const { config, shotsDir } = tapnotePaths(project.root);
    const origin = 'http://localhost:5173';
    const url = `${daemon.url}/api/notes`;
    await writeFile(config, JSON.stringify({ allowedOrigins: [origin] }));
    const preflight = await fetch(url, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    await writeFile(config, JSON.stringify({ allowedOrigins: [] }));
    const denied = await fetch(url, {
      method: 'POST',
      headers: { origin, authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'revoked', screenshot: 'data:image/png;base64,cG5n' }),
    });
    expect(denied.status).toBe(403);
    expect(denied.headers.has('access-control-allow-origin')).toBe(false);
    expect(daemon.queue.list()).toEqual([]);
    expect(existsSync(shotsDir) ? await readdir(shotsDir) : []).toEqual([]);
  });

  it('retains an uploaded screenshot across restart until its last reference is removed', async () => {
    const uploaded = await fetch(`${daemon.url}/api/notes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'original', screenshot: 'data:image/png;base64,cG5n' }),
    });
    expect(uploaded.status).toBe(201);
    const { note } = (await uploaded.json()) as { note: { id: number; target: { screenshot: string } } };
    const file = join(tapnotePaths(project.root).dir, note.target.screenshot);
    const shared = await daemon.queue.add({ text: 'shared', target: note.target });
    await daemon.close();
    daemon = await startDaemon({ root: project.root, version: 'test', port: 0 });
    const client = await TapnoteClient.connect(project.root);
    await client.removeNote(note.id);
    expect(await readFile(file, 'utf8')).toBe('png');
    await client.removeNote(shared.id);
    expect(existsSync(file)).toBe(false);
  });

  it('preserves shared and manually supplied images when deleting notes', async () => {
    const client = await TapnoteClient.connect(project.root);
    const { shotsDir } = tapnotePaths(project.root);
    await mkdir(shotsDir, { recursive: true });
    for (const name of ['shot-1234567890123-deadbeef.jpg', 'manual.png']) {
      const file = join(shotsDir, name);
      await writeFile(file, 'image');
      const target = { screenshot: `shots/${name}` };
      const a = await client.addNote({ text: 'first', target });
      const b = await client.addNote({ text: 'second', target });
      await client.removeNote(a.id);
      expect(await readFile(file, 'utf8')).toBe('image');
      await client.removeNote(b.id);
      expect(existsSync(file)).toBe(name === 'manual.png');
    }
  });

  it('retries cleanup after a failed note deletion, ID reuse and a locked screenshot', async () => {
    const { notesDir, shotsDir } = tapnotePaths(project.root);
    await mkdir(shotsDir, { recursive: true });
    const name = 'shot-1234567890123-deadbeef.webp';
    const file = join(shotsDir, name);
    await writeFile(file, 'original');
    const client = await TapnoteClient.connect(project.root);
    const note = await client.addNote({ text: 'old', target: { screenshot: `shots/${name}` } });
    const record = join(notesDir, '0001.json');
    await rename(record, `${record}.bak`);
    await mkdir(record);
    await expect(client.removeNote(note.id)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(await readFile(file, 'utf8')).toBe('original');
    await rename(file, `${file}.bak`);
    await mkdir(file);
    await rmdir(record);
    await rename(`${record}.bak`, record);
    const replacement = await client.addNote({ text: 'new' });
    expect(replacement.id).toBe(note.id);
    await rmdir(file);
    await rename(`${file}.bak`, file);
    await expect.poll(() => existsSync(file), { timeout: 4000 }).toBe(false);
    expect(JSON.parse(await readFile(record, 'utf8')).text).toBe('new');
  });

  it('deletes the screenshot of a refused or deleted note', async () => {
    const { shotsDir } = tapnotePaths(project.root);
    const shots = async () => (existsSync(shotsDir) ? (await readdir(shotsDir)).length : 0);
    const post = (body: unknown) =>
      fetch(`${daemon.url}/api/notes`, {
        method: 'POST',
        headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const screenshot = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
    // Valid picture, but the note is refused (empty text): no picture is left behind.
    expect((await post({ text: '  ', screenshot })).status).toBe(400);
    expect(await shots()).toBe(0);

    const res = await post({ text: 'round corners', screenshot });
    const { note } = (await res.json()) as { note: { id: number } };
    expect(await shots()).toBe(1);
    await new TapnoteClient(daemon.url, daemon.token).removeNote(note.id);
    expect(await shots()).toBe(0);
  });

  it('stores a before-and-after proof for a done note and deletes its picture when the note runs again', async () => {
    const { shotsDir } = tapnotePaths(project.root);
    const shots = async () => (existsSync(shotsDir) ? (await readdir(shotsDir)).length : 0);
    const post = (path: string, body: unknown) =>
      fetch(`${daemon.url}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const screenshot = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
    const client = new TapnoteClient(daemon.url, daemon.token);
    const note = await client.addNote({
      text: 'round corners',
      target: { url: '/orders?tab=pay', viewport: { width: 1280, height: 800 }, selector: 'button' },
    });
    expect(note.target.url).toBe('/orders?tab=pay');
    // Only a done note can be checked, and a refused proof leaves no picture behind.
    expect((await post(`/api/notes/${note.id}/proof`, { screenshot, found: true })).status).toBe(409);
    expect(await shots()).toBe(0);

    const { note: claimed } = await client.claim({ worker: 'test' });
    await client.complete(note.id, { summary: 'Rounded' }, claimed?.claim);
    const res = await post(`/api/notes/${note.id}/proof`, { screenshot, found: true });
    expect(res.status).toBe(200);
    const { note: proven } = (await res.json()) as { note: { proof: { after: string; found: boolean } } };
    expect(proven.proof.found).toBe(true);
    expect(await shots()).toBe(1);

    // A recheck names the later note that finished; a note cannot break itself, and nothing is saved.
    expect(
      (await post(`/api/notes/${note.id}/proof`, { screenshot, found: false, afterNote: note.id })).status,
    ).toBe(400);
    expect(await shots()).toBe(1);

    // Checking again replaces the picture.
    await post(`/api/notes/${note.id}/proof`, { found: false });
    expect((await client.getNote(note.id)).proof).toMatchObject({ found: false });
    expect(await shots()).toBe(0);

    await post(`/api/notes/${note.id}/proof`, { screenshot, found: true });
    expect(await shots()).toBe(1);
    await post(`/api/notes/${note.id}/redo`, {});
    expect((await client.getNote(note.id)).proof).toBeUndefined();
    expect(await shots()).toBe(0);
  });

  it('refuses a page address that leaves the app', async () => {
    const client = new TapnoteClient(daemon.url, daemon.token);
    await expect(client.addNote({ text: 'x', target: { url: '//evil.test/a' } })).rejects.toThrow(
      /path inside the app/,
    );
    await expect(client.addNote({ text: 'x', target: { url: 'https://evil.test' } })).rejects.toThrow(
      /path inside the app/,
    );
  });

  it('retries an idle queue after storage recovers and retains the screenshot', async () => {
    const { notesDir, dir } = tapnotePaths(project.root);
    await rename(notesDir, `${notesDir}-away`);
    await writeFile(notesDir, 'blocked');
    try {
      const res = await fetch(`${daemon.url}/api/notes`, {
        method: 'POST',
        headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'recover', screenshot: 'data:image/png;base64,cG5n' }),
      });
      expect(await res.json()).toMatchObject({ error: { code: 'IO_ERROR' } });
    } finally {
      await rm(notesDir);
      await rename(`${notesDir}-away`, notesDir);
    }
    const file = join(notesDir, '0001.json');
    await expect.poll(() => existsSync(file), { timeout: 4000 }).toBe(true);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved.text).toBe('recover');
    expect(await readFile(join(dir, saved.target.screenshot), 'utf8')).toBe('png');
  });

  it('saves a screenshot sent with a new note', async () => {
    const client = new TapnoteClient(daemon.url, daemon.token);
    const png = Buffer.from('fake-png').toString('base64');
    const res = await fetch(`${daemon.url}/api/notes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'make it round',
        target: { selector: 'button', platform: 'web' },
        screenshot: `data:image/png;base64,${png}`,
      }),
    });
    expect(res.status).toBe(201);
    const { note } = (await res.json()) as { note: { id: number; target: { screenshot: string } } };
    expect(note.target.screenshot).toMatch(/^shots\/shot-[\w-]+\.png$/);
    const file = join(tapnotePaths(project.root).dir, note.target.screenshot);
    expect(await readFile(file, 'utf8')).toBe('fake-png');
    expect((await client.getNote(note.id)).target.selector).toBe('button');

    const bad = await fetch(`${daemon.url}/api/notes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x', screenshot: 'data:text/html;base64,PGI+' }),
    });
    expect(bad.status).toBe(400);
  });

  it('refuses a second daemon for the same project and cleans up on close', async () => {
    await expect(startDaemon({ root: project.root, version: 'test', port: 0 })).rejects.toSatisfy((e) =>
      isTapnoteError(e, 'DAEMON_ALREADY_RUNNING'),
    );
    const runtime = tapnotePaths(project.root).runtime;
    expect(existsSync(runtime)).toBe(true);
    await daemon.close();
    expect(existsSync(runtime)).toBe(false);
    await expect(TapnoteClient.connect(project.root)).rejects.toSatisfy((e) =>
      isTapnoteError(e, 'DAEMON_NOT_RUNNING'),
    );
  });
});

describe('daemon API through the client', () => {
  it('grants a single claim when independent clients race with the same worker name', async () => {
    const clients = await Promise.all([
      TapnoteClient.connect(project.root),
      TapnoteClient.connect(project.root),
    ]);
    const first = await daemon.queue.add({ text: 'first' });
    const second = await daemon.queue.add({ text: 'second' });
    const results = await Promise.all(clients.map((client) => client.claim({ worker: 'same' })));
    const winners = results.filter((result) => result.note);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.note).toMatchObject({ id: first.id, status: 'running' });
    expect(results.find((result) => !result.note)).toEqual({
      note: null,
      reason: 'busy',
      runningId: first.id,
      runningWorker: 'same',
    });
    expect(daemon.queue.get(second.id).status).toBe('queued');
  });

  it('runs a note from start to finish, including a question', async () => {
    const client = await TapnoteClient.connect(project.root);

    // A worker waits on an empty queue; adding a note wakes it up.
    const waiting = client.claim({ worker: 'claude-code', waitSeconds: 5 });
    await new Promise((r) => setTimeout(r, 50));
    const added = await client.addNote({
      text: 'Make the Pay button bigger',
      target: { component: 'PayButton' },
    });
    const claimed = await waiting;
    expect(claimed).toMatchObject({
      note: { id: added.id, status: 'running', worker: 'claude-code' },
      resumed: false,
    });

    await client.ask(added.id, 'How much bigger?', claimed.note?.claim);
    expect((await client.listNotes(['needs_answer'])).map((n) => n.id)).toEqual([added.id]);

    await client.reply(added.id, '56 px tall');
    const again = await client.claim({ worker: 'claude-code' });
    expect(again.note?.exchanges[0]?.answer).toBe('56 px tall');

    const done = await client.complete(
      added.id,
      { summary: 'Raised the height to 56 px', filesChanged: ['src/Pay.tsx'] },
      again.note?.claim,
    );
    expect(done.status).toBe('done');
    expect((await client.queueStatus()).counts).toEqual({ queued: 0, running: 0, needs_answer: 0, done: 1 });
  });

  it('scans routes into the flow and tells open pages', async () => {
    await mkdir(join(project.root, 'src'), { recursive: true });
    await writeFile(
      join(project.root, 'src/App.tsx'),
      `import { Route } from 'react-router-dom';\n<Route path="/" element={<Home />} /><Route path="/cart" element={<Cart />} />`,
    );
    const client = await TapnoteClient.connect(project.root);
    await client.putFlow({
      version: 1,
      pages: [{ id: 'cart', name: 'Cart', route: '/cart', status: 'built' }],
      links: [],
    });
    const first = await client.scanFlow();
    expect(first.found.map((f) => f.route)).toEqual(['/', '/cart']);
    expect(first.added).toEqual([
      { id: 'home', name: 'Home', route: '/', source: 'src/App.tsx:2', status: 'found' },
    ]);
    expect((await client.getFlow()).pages.map((p) => p.id)).toEqual(['cart', 'home']);
    expect((await client.scanFlow()).added).toEqual([]);
  });

  it('marks a pending link built only when the current owner completes its note', async () => {
    const client = await TapnoteClient.connect(project.root);
    await client.putFlow({
      version: 1,
      pages: [
        { id: 'receipt', name: 'Receipt', status: 'built' },
        { id: 'tables', name: 'Tables', status: 'built' },
      ],
      links: [{ id: 'print', from: 'receipt', to: 'tables', trigger: 'tap Print', status: 'pending' }],
    });
    const note = await client.addNote({
      text: 'Go back after printing',
      target: { page: 'receipt' },
      linkTo: 'tables',
    });
    const { note: stale } = await client.claim({ worker: 'w' });
    if (!stale) throw new Error('Expected an initial claim');
    await client.requeue(note.id);
    const { note: claimed } = await client.claim({ worker: 'w' });
    await expect(client.complete(note.id, { summary: 'stale' }, stale.claim)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect((await client.getNote(note.id)).status).toBe('running');
    expect((await client.getFlow()).links[0]?.status).toBe('pending');
    await client.complete(note.id, { summary: 'Done' }, claimed?.claim);
    await expect.poll(async () => (await client.getFlow()).links[0]?.status).toBe('built');
  });

  it('records links while the developer navigates, unless recording is off', async () => {
    const client = await TapnoteClient.connect(project.root);
    await client.putFlow({
      version: 1,
      pages: [
        { id: 'menu', name: 'Menu', route: '/menu', status: 'built' },
        { id: 'order', name: 'Order', route: '/order/:id', status: 'built' },
      ],
      links: [],
    });
    const call = async (method: string, path: string, body: unknown) => {
      const res = await fetch(`${daemon.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const visit = { from: '/menu', to: '/order/12', trigger: 'tap Burger' };
    expect((await call('POST', '/api/flow/visit', visit)).body).toMatchObject({
      from: 'menu',
      to: 'order',
      change: 'added',
    });
    expect((await client.getFlow()).links).toEqual([
      {
        id: 'menu-to-order',
        from: 'menu',
        to: 'order',
        trigger: 'tap Burger',
        status: 'built',
        recorded: true,
      },
    ]);
    expect((await call('POST', '/api/flow/visit', visit)).body.change).toBeUndefined();
    expect((await call('POST', '/api/flow/visit', { from: '/x', to: '/menu' })).body).toMatchObject({
      from: null,
    });

    expect((await call('PUT', '/api/flow/recording', { recording: false })).body).toEqual({
      recording: false,
    });
    expect((await client.queueStatus()).recording).toBe(false);
    expect((await call('POST', '/api/flow/visit', { from: '/order/1', to: '/menu' })).body).toEqual({
      recording: false,
    });
    expect((await client.getFlow()).links).toHaveLength(1);
    expect((await call('POST', '/api/flow/visit', { to: '/menu' })).status).toBe(400);
  });

  it('exports the flow as Mermaid and Markdown', async () => {
    const client = await TapnoteClient.connect(project.root);
    await client.putFlow({ version: 1, pages: [{ id: 'menu', name: 'Menu', status: 'built' }], links: [] });
    expect(await client.exportFlow('mermaid')).toBe('flowchart LR\n  p_menu["Menu"]\n');
    expect(await client.exportFlow('markdown')).toContain('## Links\n\nNo links yet.');
    await expect(client.exportFlow('pdf' as never)).rejects.toSatisfy((e) => isTapnoteError(e, 'INVALID'));
  });

  it('pauses and resumes the queue', async () => {
    const client = await TapnoteClient.connect(project.root);
    await client.addNote({ text: 'one' });
    await client.setPaused(true);
    expect(await client.claim({ worker: 'w' })).toMatchObject({ note: null, reason: 'paused' });
    await client.setPaused(false);
    expect((await client.claim({ worker: 'w' })).note?.text).toBe('one');
  });

  it('returns clear errors for bad input', async () => {
    const client = await TapnoteClient.connect(project.root);
    await expect(client.addNote({ text: '' })).rejects.toSatisfy((e) => isTapnoteError(e, 'INVALID'));
    await expect(client.getNote(999)).rejects.toSatisfy((e) => isTapnoteError(e, 'NOT_FOUND'));
    await expect(client.complete(999, { summary: 'x' })).rejects.toSatisfy((e) =>
      isTapnoteError(e, 'NOT_FOUND'),
    );
    const bad = { version: 1, pages: [], links: [{ id: 'a', from: 'x', to: 'y', trigger: 't' }] };
    await expect(client.putFlow(bad as never)).rejects.toSatisfy((e) => isTapnoteError(e, 'INVALID'));
  });

  it('streams queue events', async () => {
    const res = await fetch(`${daemon.url}/api/events?token=${daemon.token}`);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body?.getReader();
    if (!reader) throw new Error('no body');
    const client = await TapnoteClient.connect(project.root);
    await client.addNote({ text: 'streamed' });
    let text = '';
    while (!text.includes('streamed')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    expect(text).toContain('event: hello');
    expect(text).toContain('event: note');
    await reader.cancel();
  });
});

describe('pairing devices', () => {
  const auth = (key: string) => ({ authorization: `Bearer ${key}`, 'content-type': 'application/json' });
  async function newCode(): Promise<string> {
    const res = await fetch(`${daemon.url}/api/pair/code`, { method: 'POST', headers: auth(daemon.token) });
    expect(res.status).toBe(200);
    return ((await res.json()) as { code: string }).code;
  }
  const pair = (code: string, headers: Record<string, string> = {}) =>
    fetch(`${daemon.url}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ code, name: 'Pixel 9', platform: 'flutter-android' }),
    });

  it('trades a pairing code for a device key that can send notes and read the flow only', async () => {
    expect((await fetch(`${daemon.url}/api/pair/code`, { method: 'POST' })).status).toBe(401);
    const code = await newCode();
    expect(code).toMatch(/^\d{6}$/);
    const res = await pair(code);
    expect(res.status).toBe(201);
    const { key, device } = (await res.json()) as { key: string; device: { id: string; name: string } };
    expect(key).toMatch(/^tnd_/);
    expect(device.name).toBe('Pixel 9');
    // The code works once.
    expect((await pair(code)).status).toBe(403);

    const me = await fetch(`${daemon.url}/api/device`, { headers: auth(key) });
    expect(((await me.json()) as { device: { id: string } }).device.id).toBe(device.id);
    expect((await fetch(`${daemon.url}/api/flow`, { headers: auth(key) })).status).toBe(200);
    const note = await fetch(`${daemon.url}/api/notes`, {
      method: 'POST',
      headers: auth(key),
      body: JSON.stringify({ text: 'from the phone', target: { component: 'PayButton' } }),
    });
    expect(note.status).toBe(201);
    const added = ((await note.json()) as { note: { target: { platform?: string } } }).note;
    expect(added.target.platform).toBe('flutter-android');
    // Everything else stays with the token.
    expect((await fetch(`${daemon.url}/api/notes`, { headers: auth(key) })).status).toBe(403);
    expect((await fetch(`${daemon.url}/api/pair/code`, { method: 'POST', headers: auth(key) })).status).toBe(
      403,
    );
    // Not from a web page.
    const fromPage = await fetch(`${daemon.url}/api/flow`, {
      headers: { ...auth(key), origin: `http://127.0.0.1:${daemon.port}` },
    });
    expect(fromPage.status).toBe(403);

    // The key is stored hashed, ignored by git, and survives a restart.
    const paths = tapnotePaths(project.root);
    const stored = await readFile(paths.devices, 'utf8');
    expect(stored).not.toContain(key);
    expect(await readFile(paths.gitignore, 'utf8')).toContain('devices.json');
    await daemon.close();
    daemon = await startDaemon({ root: project.root, version: 'test', port: 0 });
    expect((await fetch(`${daemon.url}/api/flow`, { headers: auth(key) })).status).toBe(200);

    // Revoked keys stop working.
    const list = await fetch(`${daemon.url}/api/devices`, { headers: auth(daemon.token) });
    expect(((await list.json()) as { devices: unknown[] }).devices).toHaveLength(1);
    const del = await fetch(`${daemon.url}/api/devices/${device.id}`, {
      method: 'DELETE',
      headers: auth(daemon.token),
    });
    expect(del.status).toBe(200);
    expect((await fetch(`${daemon.url}/api/flow`, { headers: auth(key) })).status).toBe(401);
  });

  it('tells the Inbox when a device pairs or is removed', async () => {
    const res = await fetch(`${daemon.url}/api/events?token=${daemon.token}`);
    const reader = res.body?.getReader();
    if (!reader) throw new Error('no body');
    const paired = await pair(await newCode());
    expect(paired.status).toBe(201);
    const { device } = (await paired.json()) as { device: { id: string } };
    const removed = await fetch(`${daemon.url}/api/devices/${device.id}`, {
      method: 'DELETE',
      headers: auth(daemon.token),
    });
    expect(removed.status).toBe(200);
    let text = '';
    while ((text.match(/event: devices/g) ?? []).length < 2) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    await reader.cancel();
    const events = text.split('\n\n').filter((e) => e.startsWith('event: devices'));
    const lists = events.map((e) => JSON.parse(e.split('data: ')[1] ?? '{}').devices as { id: string }[]);
    expect(lists[0]?.some((d) => d.id === device.id)).toBe(true);
    expect(lists[1]?.some((d) => d.id === device.id)).toBe(false);
  });

  it('closes a pairing code after five wrong tries and refuses browsers', async () => {
    expect((await pair('123456')).status).toBe(403); // no code open
    const code = await newCode();
    expect((await pair(code, { origin: `http://127.0.0.1:${daemon.port}` })).status).toBe(403);
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) expect((await pair(wrong)).status).toBe(403);
    expect((await pair(code)).status).toBe(403);
    const fresh = await newCode();
    expect((await pair(fresh)).status).toBe(201);
  });

  it('refuses a made-up device key', async () => {
    const res = await fetch(`${daemon.url}/api/flow`, { headers: auth(`tnd_00000000_${'0'.repeat(48)}`) });
    expect(res.status).toBe(401);
  });
});

describe('LAN mode', () => {
  it('lets other machines pair and use device keys, but never the token or the Inbox', async (ctx) => {
    await daemon.close();
    try {
      daemon = await startDaemon({ root: project.root, version: 'test', port: 0, lan: true });
    } catch (error) {
      if (isTapnoteError(error, 'INVALID')) {
        daemon = await startDaemon({ root: project.root, version: 'test', port: 0 });
        ctx.skip(); // this machine is on no local network
      }
      throw error;
    }
    const lan = daemon.lanUrls[0] ?? '';
    expect(lan).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:\d+$/);
    const token = { authorization: `Bearer ${daemon.token}` };
    // Requests to the LAN address come from this machine's LAN address, not from loopback.
    expect((await fetch(`${lan}/`)).status).toBe(403);
    expect((await fetch(`${lan}/api/notes`, { headers: token })).status).toBe(403);
    // This machine still gets everything on 127.0.0.1.
    expect((await fetch(`${daemon.url}/api/notes`, { headers: token })).status).toBe(200);

    const { code } = (await (
      await fetch(`${daemon.url}/api/pair/code`, { method: 'POST', headers: token })
    ).json()) as { code: string };
    const paired = await fetch(`${lan}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name: 'iPhone' }),
    });
    expect(paired.status).toBe(201);
    const { key } = (await paired.json()) as { key: string };
    expect((await fetch(`${lan}/api/flow`, { headers: { authorization: `Bearer ${key}` } })).status).toBe(
      200,
    );
    const fromPage = await fetch(`${lan}/api/flow`, {
      headers: { authorization: `Bearer ${key}`, origin: 'http://evil.test' },
    });
    expect(fromPage.status).toBe(403);
    const runtime = JSON.parse(await readFile(tapnotePaths(project.root).runtime, 'utf8')) as {
      lan?: string[];
    };
    expect(runtime.lan).toEqual(daemon.lanUrls);
  });
});

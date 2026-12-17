import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { free, ProjectRunner, usualPort } from '../src/daemon/project.js';
import { tempProject } from './helpers.js';

describe('temporary preview origin', () => {
  let blocker: Server | undefined;
  afterEach(() => new Promise<void>((done) => (blocker ? blocker.close(() => done()) : done())));

  const runner = () => new ProjectRunner(process.cwd(), 'a1b2'.padEnd(64, '0'), () => false);

  it('uses the stable port when it is free', async () => {
    const project = runner();
    expect(await project.temporaryOrigin(4711)).toBe(project.candidate());
  });

  it('moves to the next port when the stable one cannot be used', async () => {
    const project = runner();
    const taken = Number(new URL(project.candidate()).port);
    blocker = createServer();
    await new Promise<void>((done) => blocker?.listen(taken, '127.0.0.1', done));
    expect(await project.temporaryOrigin(4711)).toBe(project.candidate(1));
  });

  it('never picks the daemon port', async () => {
    const project = runner();
    const daemonPort = Number(new URL(project.candidate()).port);
    expect(await project.temporaryOrigin(daemonPort)).toBe(project.candidate(1));
  });

  it('skips long contiguous reservations after trying adjacent ports', async () => {
    const project = runner();
    const base = Number(new URL(project.candidate()).port);
    project.candidate = (offset = 0) => `http://127.0.0.1:${offset < 400 ? 4711 : base}`;
    expect(await project.temporaryOrigin(4711)).toBe(`http://127.0.0.1:${base}`);
  });
});

describe('usual preview address', () => {
  it('reads the port from the dev script or vite.config, else uses the framework default', async () => {
    const fixture = await tempProject();
    try {
      const cwd = fixture.root;
      const dev = (script: string) =>
        writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { dev: script } }));
      await dev('next dev');
      expect(await usualPort({ cwd, kind: 'Next.js' })).toBe(3000);
      await dev('next dev -p 3456');
      expect(await usualPort({ cwd, kind: 'Next.js' })).toBe(3456);
      await dev('vite --port=4321');
      expect(await usualPort({ cwd, kind: 'Vite' })).toBe(4321);
      await dev('vite');
      expect(await usualPort({ cwd, kind: 'Vite' })).toBe(5173);
      await writeFile(join(cwd, 'vite.config.ts'), 'export default { server: { host: true, port: 8080 } }');
      expect(await usualPort({ cwd, kind: 'Vite' })).toBe(8080);
      expect(await usualPort({ cwd, kind: 'Flutter' })).toBeUndefined();
    } finally {
      await fixture.cleanup();
    }
  });

  it('runs a fresh project on localhost at its usual port, and on its own port when that is busy', async () => {
    const fixture = await tempProject();
    const busy = createServer();
    try {
      await new Promise<void>((done) => busy.listen(0, '127.0.0.1', done));
      const taken = (busy.address() as { port: number }).port;
      const probe = createServer();
      await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
      const open = (probe.address() as { port: number }).port;
      await new Promise<void>((done) => probe.close(() => done()));

      const project = new ProjectRunner(fixture.root, 'c3d4'.padEnd(64, '0'), () => false);
      const dev = (port: number) =>
        writeFile(
          join(fixture.root, 'package.json'),
          JSON.stringify({ scripts: { dev: `next dev -p ${port}` } }),
        );
      await dev(open);
      expect(await project.temporaryOrigin(4711)).toBe(`http://localhost:${open}`);
      expect(await project.previewOrigins(4711)).toContain(`http://localhost:${open}`);
      await dev(taken);
      expect(await project.temporaryOrigin(4711)).toBe(project.candidate());
      expect(project.candidate()).toMatch(/^http:\/\/localhost:\d+$/);
    } finally {
      await new Promise<void>((done) => busy.close(() => done()));
      await fixture.cleanup();
    }
  });
});

describe('port check', () => {
  it('reuses a configured Next server on all interfaces without taking ownership', async () => {
    const fixture = await tempProject();
    const runner = new ProjectRunner(fixture.root, '1234', () => false);
    try {
      await writeFile(join(fixture.root, 'package.json'), JSON.stringify({ scripts: { dev: 'next dev' } }));
      server = createServer();
      await new Promise<void>((resolve) => server?.listen(0, '0.0.0.0', resolve));
      const port = (server.address() as { port: number }).port;
      const origin = `http://localhost:${port}`;
      expect(await runner.start([origin], 4711)).toMatchObject({ state: 'external', managed: false, origin });
      runner.stop();
      expect(server.listening).toBe(true);
    } finally {
      runner.close();
      await fixture.cleanup();
    }
  });
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

  it('sees a server listening on all interfaces as taken, also through localhost', async () => {
    server = createServer();
    await new Promise<void>((done) => server?.listen(0, '0.0.0.0', done));
    const port = (server.address() as { port: number }).port;
    expect(await free(new URL(`http://localhost:${port}`))).toBe(false);
    expect(await free(new URL(`http://127.0.0.1:${port}`))).toBe(false);
  });

  it('reports a closed port as free', async () => {
    server = createServer();
    await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((done) => server?.close(() => done()));
    server = undefined;
    expect(await free(new URL(`http://127.0.0.1:${port}`))).toBe(true);
  });
});

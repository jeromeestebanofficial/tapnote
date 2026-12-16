import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { free, ProjectRunner } from '../src/daemon/project.js';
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

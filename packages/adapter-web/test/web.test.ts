import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformAsync } from '@babel/core';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import tapnoteBabel from '../src/babel.js';
import { TapnoteScript, withTapnote } from '../src/next.js';
import { allowOrigins, overlayTag } from '../src/project.js';
import { tapnote } from '../src/vite.js';

let root: string;
const configFile = () => join(root, '.tapnote', 'config.json');
const config = () => JSON.parse(readFileSync(configFile(), 'utf8')) as { allowedOrigins?: string[] };

beforeEach(() => {
  // Inside the package, so the example app can import react from node_modules.
  root = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.tmp-'));
  cpSync(new URL('./fixtures/vite-app', import.meta.url), root, { recursive: true });
  mkdirSync(join(root, '.tapnote'));
  writeFileSync(configFile(), JSON.stringify({ port: 4799, worker: 'claude' }, null, 2));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('babel plugin', () => {
  it('tags HTML elements with their source line, but not components', async () => {
    const code = 'const a = <main>\n  <PayButton />\n  <button data-x="1">Pay</button>\n</main>;';
    const out = await transformAsync(code, {
      filename: join(root, 'src', 'Page.jsx'),
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ['jsx'] },
      plugins: [[tapnoteBabel, { root }]],
    });
    expect(out?.code).toContain('<main data-tapnote-source="src/Page.jsx:1:11">');
    expect(out?.code).toContain('<button data-x="1" data-tapnote-source="src/Page.jsx:3:3">');
    expect(out?.code).toContain('<PayButton />');
  });
});

describe('project helpers', () => {
  it('adds each origin once and keeps the rest of the config', () => {
    expect(allowOrigins(root, ['http://localhost:5173/', 'http://localhost:5173'])).toEqual([
      'http://localhost:5173',
    ]);
    expect(allowOrigins(root, ['http://localhost:5173'])).toEqual([]);
    expect(config()).toMatchObject({ port: 4799, allowedOrigins: ['http://localhost:5173'] });
  });

  it('points the script at the running daemon, else at the configured port', () => {
    expect(overlayTag(root)).toBe(
      '<script src="http://127.0.0.1:4799/tapnote.js" crossorigin="anonymous" async></script>',
    );
    writeFileSync(join(root, '.tapnote', 'runtime.json'), JSON.stringify({ port: 4800 }));
    expect(overlayTag(root)).toContain('127.0.0.1:4800/tapnote.js');
  });
});

describe('vite plugin (example app)', () => {
  let server: ViteDevServer;
  afterEach(async () => {
    await server?.close();
  });

  it('loads the overlay, allows the dev server and tags JSX with source lines', async () => {
    server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [tapnote()],
      server: { port: 0, host: '127.0.0.1' },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    await server.listen();
    const port = (server.httpServer?.address() as AddressInfo | null)?.port ?? 0;
    const base = `http://127.0.0.1:${port}`;

    const html = await (await fetch(`${base}/`)).text();
    expect(html).toMatch(
      /<script src="http:\/\/127\.0\.0\.1:4799\/tapnote\.js" crossorigin="anonymous" async/,
    );

    expect(config().allowedOrigins).toEqual(
      expect.arrayContaining([`http://localhost:${port}`, `http://127.0.0.1:${port}`]),
    );

    const app = await (await fetch(`${base}/src/App.tsx`)).text();
    expect(app).toContain('"data-tapnote-source": "src/App.tsx:3:5"');
    expect(app).toContain('"data-tapnote-source": "src/App.tsx:11:5"');
  });
});

describe('next.js helpers', () => {
  it('allows the dev server in `next dev` only and keeps the user config', async () => {
    const wrapped = withTapnote({ reactStrictMode: true }, { root, port: 3100 });
    expect(await wrapped('phase-production-build', { defaultConfig: {} as never })).toEqual({
      reactStrictMode: true,
    });
    expect(config().allowedOrigins).toBeUndefined();
    await wrapped('phase-development-server', { defaultConfig: {} as never });
    expect(config().allowedOrigins).toEqual(['http://localhost:3100', 'http://127.0.0.1:3100']);
  });

  it('renders the script tag in development only', () => {
    const env = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      expect(TapnoteScript({ root })?.props).toMatchObject({
        src: 'http://127.0.0.1:4799/tapnote.js',
        crossOrigin: 'anonymous',
      });
      process.env.NODE_ENV = 'production';
      expect(TapnoteScript({ root })).toBeNull();
    } finally {
      process.env.NODE_ENV = env;
    }
  });
});

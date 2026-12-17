import type { ChildProcess } from 'node:child_process';
import { existsSync, type FSWatcher, readFileSync, watch } from 'node:fs';
import { connect, createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { spawn } from 'cross-spawn';
import { TapnoteError } from '../core/errors.js';
import { readJson } from '../core/fs.js';
import { killTree } from '../runner/runner.js';
import { prepareNextPicker } from './next-picker.js';

export async function detectApp(root: string) {
  const dirs = [root, join(root, 'app'), join(root, 'web'), join(root, 'frontend')];
  for (const cwd of dirs) {
    if (existsSync(join(cwd, 'pubspec.yaml')) && existsSync(join(cwd, 'lib/main.dart')))
      return { cwd, kind: 'Flutter' };
  }
  for (const cwd of dirs) {
    const pkg = (await readJson(join(cwd, 'package.json')).catch(() => null)) as {
      scripts?: { dev?: unknown };
    } | null;
    const dev = pkg?.scripts?.dev;
    if (typeof dev !== 'string') continue;
    if (/^vite(?:\s|$)/.test(dev)) return { cwd, kind: 'Vite' };
    if (/^next dev(?:\s|$)/.test(dev)) return { cwd, kind: 'Next.js' };
  }
}

/**
 * The port the app normally runs on, so Run project opens the familiar address (such as
 * localhost:3000) with no configuration: a port in the dev script or vite.config, else the
 * framework's default. Flutter has no usual port.
 */
export async function usualPort(app: { cwd: string; kind: string }): Promise<number | undefined> {
  if (app.kind === 'Flutter') return undefined;
  const pkg = (await readJson(join(app.cwd, 'package.json')).catch(() => null)) as {
    scripts?: { dev?: unknown };
  } | null;
  const dev = typeof pkg?.scripts?.dev === 'string' ? pkg.scripts.dev : '';
  const valid = (n?: string) => (n && Number(n) >= 1024 && Number(n) <= 65535 ? Number(n) : undefined);
  const fromScript = valid(/(?:^|\s)(?:-p|--port)(?:\s+|=)(\d{2,5})\b/.exec(dev)?.[1]);
  if (fromScript) return fromScript;
  if (app.kind === 'Vite') {
    for (const name of ['vite.config.ts', 'vite.config.js', 'vite.config.mts', 'vite.config.mjs']) {
      let text = '';
      try {
        text = readFileSync(join(app.cwd, name), 'utf8');
      } catch {
        continue;
      }
      const port = valid(/server\s*:\s*\{[^}]*?\bport\s*:\s*(\d{2,5})\b/s.exec(text)?.[1]);
      if (port) return port;
    }
    return 5173;
  }
  return 3000;
}

const OUTPUT_LIMIT = 8192;

/**
 * Turns a dev server's exit code and the end of its output into a message that says what to do.
 * The output is the only place the real cause appears, such as a second Next.js dev server.
 */
export function exitReason(code: number | null, output: string): string {
  const text = stripVTControlCharacters(output.slice(-OUTPUT_LIMIT));
  const conflict = text.search(
    /Another next dev server is already running|Unable to acquire lock at .*\.next[\\/]dev[\\/]lock/i,
  );
  if (conflict >= 0) {
    const details = text.slice(conflict);
    const url = /Local:\s*(http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5})\/?(?=\s|$)/i.exec(details)?.[1];
    const pid = /PID:\s*(\d+)/.exec(details)?.[1];
    const where = url ? ` at ${url}` : '';
    return `Next.js is already running for this project${where}${pid ? ` (PID ${pid})` : ''}. Stop that server and click Run project again${url ? `, or add "${url}" to allowedOrigins in .tapnote/config.json to use it` : ''}.`;
  }
  const port =
    /Port (\d+) is (?:already )?in use/i.exec(text)?.[1] ?? /EADDRINUSE[^\r\n]*:(\d+)\b/i.exec(text)?.[1];
  if (port)
    return `Port ${port} is already in use. Stop the program using it, or set a free port in allowedOrigins.`;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const error = lines.findLast(
    (line) =>
      !/^npm (error|ERR!) (?:code |path |command |A complete log)/i.test(line) &&
      /(^|\s)(⨯|✖|×)\s|error|ERR!|cannot find|not found|is not recognized|failed to compile/i.test(line),
  );
  if (
    error &&
    /password|secret|bearer|authorization|token|api[_-]?key|private[_-]?key|:\/\/\S+@|--dart-define|[a-z0-9_-]{40,}/i.test(
      error,
    )
  )
    return 'Dev server failed. Check the local terminal output for details. A potentially sensitive error was hidden.';
  return error
    ? `Dev server exited (${code}): ${error.slice(0, 300)}`
    : `Dev server exited (${code}). Check dependencies and build errors.`;
}

/** True when something accepts connections at this address. */
function answers(host: string, port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host, port });
    const done = (result: boolean) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(500, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * Whether a dev server can listen at this address. A test bind alone is not enough: on Windows a
 * server on 0.0.0.0 or [::] does not stop another program binding 127.0.0.1 or localhost to the
 * same port, so a running server must also be found by connecting to it.
 */
async function portState(url: URL) {
  const port = Number(url.port);
  const hosts = url.hostname === 'localhost' ? ['127.0.0.1', '::1'] : [url.hostname.replace(/^\[|\]$/g, '')];
  if ((await Promise.all(hosts.map((host) => answers(host, port)))).some(Boolean)) return 'listening';
  return new Promise<'blocked' | 'free'>((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve('blocked'));
    probe.listen(port, url.hostname, () => probe.close(() => resolve('free')));
  });
}

export async function free(url: URL) {
  return (await portState(url)) === 'free';
}

export class ProjectRunner {
  private removePicker?: () => void;
  private child?: ChildProcess;
  private watchers: FSWatcher[] = [];
  private timer?: NodeJS.Timeout;
  private probe?: NodeJS.Timeout;
  private appId?: string;
  private request = 0;
  private dirty = false;
  private state = 'idle';
  private error = '';
  private origin = '';
  private revision = 0;
  private auto = true;
  private closing = false;
  private app?: Awaited<ReturnType<typeof detectApp>>;
  constructor(
    private root: string,
    private key: string,
    private editing: () => boolean,
  ) {}
  // Only grant a temporary origin to a server launched here for a fresh project.
  temporary = '';
  /** This project's stable fallback origin, or the `offset`-th one after it (51000-60999). */
  candidate(offset = 0) {
    const base = Number.parseInt(this.key.slice(0, 4), 16) % 10000;
    return `http://localhost:${51000 + ((base + offset) % 10000)}`;
  }
  /** The app's usual address, such as http://localhost:3000, when it has one. */
  async usualOrigin(daemonPort: number) {
    const app = await detectApp(this.root).catch(() => undefined);
    const port = app && (await usualPort(app));
    return port && port !== daemonPort ? `http://localhost:${port}` : undefined;
  }
  /** Every address the preview may use, for the dashboard's frame policy. */
  async previewOrigins(daemonPort: number) {
    const list = [this.origin, await this.usualOrigin(daemonPort), await this.fallbackOrigin(daemonPort)];
    return [...new Set(list.filter((o): o is string => !!o))];
  }
  /**
   * Where a fresh project runs: its usual address when that port is free, so the developer sees
   * the address they know; otherwise the project's own fallback port.
   */
  async temporaryOrigin(daemonPort: number) {
    const usual = await this.usualOrigin(daemonPort);
    if (usual && (await free(new URL(usual)))) return usual;
    return this.fallbackOrigin(daemonPort);
  }
  /**
   * The first fallback origin that can actually be listened on, starting from the stable one.
   * Windows reserves whole port ranges for Hyper-V and WSL, where listening fails although no
   * process holds the port, so a single fixed port would never start for some projects.
   */
  async fallbackOrigin(daemonPort: number) {
    // Try the adjacent port first, then spread probes across the range. Windows
    // can reserve hundreds of consecutive ports in a single block.
    for (let attempt = 0; attempt < 200; attempt++) {
      const origin = this.candidate(attempt < 2 ? attempt : (attempt - 1) * 503);
      if (Number(new URL(origin).port) !== daemonPort && (await free(new URL(origin)))) return origin;
    }
    return this.candidate();
  }
  status() {
    return {
      key: this.key,
      state: this.state,
      kind: this.app?.kind,
      origin: this.origin,
      revision: this.revision,
      auto: this.auto,
      error: this.error,
      managed: !!this.child,
      nextPicker:
        this.app?.kind === 'Next.js' && this.child
          ? this.removePicker
            ? 'automatic'
            : 'existing'
          : undefined,
    };
  }
  async start(origins: string[], port: number) {
    if (this.child || this.state === 'starting' || this.closing) return this.status();
    this.state = 'starting';
    this.error = '';
    this.origin = '';
    try {
      const app = await detectApp(this.root);
      if (!app)
        throw new TapnoteError(
          'INVALID',
          'No Flutter, Vite or Next.js app found in the project, app, web or frontend folder.',
        );
      this.app = app;
      const origin = origins.length
        ? origins.find(
            (o) => /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(o) && Number(new URL(o).port) >= 1024,
          )
        : await this.temporaryOrigin(port);
      if (!origin || Number(new URL(origin).port) === port)
        throw new TapnoteError('INVALID', 'Choose a local HTTP dev port in allowedOrigins.');
      const url = new URL(origin);
      const availability = await portState(url);
      if (availability === 'blocked')
        throw new TapnoteError(
          'CONFLICT',
          'Cannot bind the preview port. Choose a free, unreserved local port in allowedOrigins.',
        );
      if (availability === 'listening') {
        if (!origins.includes(origin))
          throw new TapnoteError('CONFLICT', 'Preview port in use. Configure a free port in allowedOrigins.');
        this.origin = origin;
        this.state = 'external';
        return this.status();
      }
      if (this.closing) throw new TapnoteError('CONFLICT', 'Dashboard is stopping.');
      this.origin = origin;
      this.temporary = origins.length ? '' : origin;
      const flutter = app.kind === 'Flutter';
      const defines = join(homedir(), '.tapnote', 'flutter', `${this.key}.json`);
      const args = flutter
        ? [
            'run',
            '--machine',
            '-d',
            'web-server',
            `--web-hostname=${url.hostname}`,
            `--web-port=${url.port}`,
            ...(existsSync(defines) ? [`--dart-define-from-file=${defines}`] : []),
            `--dart-define=TAPNOTE_PORT=${port}`,
          ]
        : [
            'run',
            'dev',
            '--',
            app.kind === 'Vite' ? '--host' : '--hostname',
            url.hostname,
            '--port',
            url.port,
            ...(app.kind === 'Vite' ? ['--strictPort'] : []),
          ];
      const next = app.kind === 'Next.js';
      if (next) this.removePicker = prepareNextPicker(app.cwd);
      const child = spawn(flutter ? 'flutter' : 'npm', args, {
        cwd: app.cwd,
        env: next ? { ...process.env, PORT: url.port, NEXT_PUBLIC_TAPNOTE_PORT: String(port) } : process.env,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.child = child;
      child.stdin?.on('error', () => {});
      let output = '';
      const keep = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-OUTPUT_LIMIT);
      };
      child.stderr?.on('data', keep);
      if (!flutter) child.stdout?.on('data', keep);
      child.once('error', () =>
        this.finish(child, `Could not launch ${flutter ? 'Flutter' : 'npm'}. Check your PATH.`),
      );
      // Wait until both pipes drain so the final diagnostic is included.
      child.once('close', (code) =>
        this.finish(child, this.state === 'stopping' ? this.error : exitReason(code, output)),
      );
      if (flutter && child.stdout) {
        createInterface({ input: child.stdout }).on('line', (line) => {
          if (child !== this.child) return;
          if (!line.startsWith('[')) {
            keep(Buffer.from(`${line}\n`));
            return;
          }
          try {
            const [msg] = JSON.parse(line);
            if (msg.event === 'app.log' && msg.params?.error && typeof msg.params.log === 'string')
              keep(Buffer.from(`Error: ${msg.params.log}\n`));
            if (msg.event === 'app.start') this.appId = msg.params.appId;
            if (this.state === 'building' && msg.id === this.request) {
              if (msg.result?.code === 0) this.ready();
              else this.buildError();
            }
          } catch {
            /* Flutter also prints non-protocol lines. */
          }
        });
      }
      const deadline = Date.now() + 180000;
      const probe = async () => {
        let ok = false;
        try {
          const response = await fetch(origin, { signal: AbortSignal.timeout(1800), redirect: 'manual' });
          ok = response.status < 400 || (next && response.status === 404);
          await response.body?.cancel();
        } catch {}
        if (this.child !== child || this.state !== 'starting') return;
        if (ok && (!flutter || this.appId)) {
          this.observe(app.cwd, flutter);
          this.ready();
        } else if (Date.now() > deadline) {
          this.error = 'Dev server did not become ready in three minutes.';
          this.stop();
        } else this.probe = setTimeout(probe, 700);
      };
      this.probe = setTimeout(probe, 600);
      return this.status();
    } catch (e) {
      this.cleanup();
      this.state = 'error';
      this.temporary = '';
      this.error = e instanceof TapnoteError ? e.message : 'Unable to launch project.';
      return this.status();
    }
  }
  private observe(cwd: string, flutter: boolean) {
    const warn = () => {
      this.error = 'File watching unavailable. Use Reload after changes.';
    };
    for (const dir of flutter ? ['lib', 'web', 'assets'] : ['src', 'app', 'pages', 'components', 'public']) {
      const path = join(cwd, dir);
      if (!existsSync(path)) continue;
      try {
        const watcher = watch(path, { recursive: true }, (_, file) => {
          if (!this.auto || !file || /(^|[\\/])(node_modules|\.git|build|\.tapnote)([\\/]|$)/.test(file))
            return;
          this.dirty = true;
          this.schedule();
        });
        this.watchers.push(watcher.on('error', warn));
      } catch {
        warn();
      }
    }
  }
  private schedule() {
    if (!this.dirty || !this.auto || this.state !== 'ready') return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.editing()) {
        this.schedule();
        return;
      }
      this.dirty = false;
      if (this.app?.kind !== 'Flutter') {
        this.ready();
        return;
      }
      this.state = 'building';
      this.error = '';
      this.child?.stdin?.write(
        `${JSON.stringify([
          { id: ++this.request, method: 'app.restart', params: { appId: this.appId, fullRestart: true } },
        ])}\n`,
      );
      this.timer = setTimeout(() => this.buildError(), 90000);
    }, 950);
  }
  private buildError() {
    this.error = 'Flutter rebuild failed. Fix build errors and save again.';
    this.state = 'ready';
    this.schedule();
  }
  private ready() {
    clearTimeout(this.timer);
    this.state = 'ready';
    this.revision++;
    this.schedule();
  }
  setAuto(value: boolean) {
    this.auto = value;
    if (!value) {
      this.dirty = false;
      if (this.state === 'ready') clearTimeout(this.timer);
    }
    return this.status();
  }
  private finish(child: ChildProcess, error: string) {
    if (this.child !== child) return;
    this.cleanup();
    this.child = undefined;
    this.error = error;
    this.state = error ? 'error' : 'idle';
    this.temporary = '';
    this.appId = undefined;
  }
  private cleanup() {
    clearTimeout(this.timer);
    clearTimeout(this.probe);
    for (const watcher of this.watchers) watcher.close();
    this.watchers = [];
    try {
      this.removePicker?.();
    } catch {
      this.error = 'Could not remove the temporary Next.js picker file.';
    }
    this.removePicker = undefined;
    this.dirty = false;
  }
  stop() {
    const child = this.child;
    if (child && this.state !== 'stopping') {
      this.cleanup();
      this.state = 'stopping';
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          child.kill();
        }
      } else killTree(child);
    }
    return this.status();
  }
  close() {
    this.closing = true;
    this.stop();
  }
}

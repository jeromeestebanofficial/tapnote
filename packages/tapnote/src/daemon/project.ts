import type { ChildProcess } from 'node:child_process';
import { existsSync, type FSWatcher, watch } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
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

function free(url: URL) {
  return new Promise<boolean>((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(Number(url.port), url.hostname, () => probe.close(() => resolve(true)));
  });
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
  /** This project's stable temporary origin, or the `offset`-th one after it (51000-60999). */
  candidate(offset = 0) {
    const base = Number.parseInt(this.key.slice(0, 4), 16) % 10000;
    return `http://127.0.0.1:${51000 + ((base + offset) % 10000)}`;
  }
  /**
   * The first temporary origin that can actually be listened on, starting from the stable one.
   * Windows reserves whole port ranges for Hyper-V and WSL, where listening fails although no
   * process holds the port, so a single fixed port would never start for some projects.
   */
  async temporaryOrigin(daemonPort: number) {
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
      if (!(await free(url))) {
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
      child.stderr?.resume();
      child.once('error', () =>
        this.finish(child, `Could not launch ${flutter ? 'Flutter' : 'npm'}. Check your PATH.`),
      );
      child.once('exit', (code) =>
        this.finish(
          child,
          this.state === 'stopping'
            ? this.error
            : `Dev server exited (${code}). Check dependencies and build errors.`,
        ),
      );
      if (flutter && child.stdout) {
        createInterface({ input: child.stdout }).on('line', (line) => {
          if (child !== this.child || !line.startsWith('[')) return;
          try {
            const [msg] = JSON.parse(line);
            if (msg.event === 'app.start') this.appId = msg.params.appId;
            if (this.state === 'building' && msg.id === this.request) {
              if (msg.result?.code === 0) this.ready();
              else this.buildError();
            }
          } catch {
            /* Flutter also prints non-protocol lines. */
          }
        });
      } else child.stdout?.resume();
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

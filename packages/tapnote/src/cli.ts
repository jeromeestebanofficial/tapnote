#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { Command, InvalidArgumentError, Option } from 'commander';
import pc from 'picocolors';
import { readAutorun, setAutorun } from './core/autorun.js';
import { MCP_COMMAND, TAPNOTE } from './core/command.js';
import { loadConfig, readFlow, resolveWorker, writeFlow } from './core/config.js';
import { readDevices, saveDevices } from './core/devices.js';
import { isTapnoteError, TapnoteError } from './core/errors.js';
import { flowToMarkdown, flowToMermaid } from './core/flow.js';
import { readJson } from './core/fs.js';
import { inboxUrl, openInBrowser, runCommand } from './core/open.js';
import { requireProjectRoot, tapnotePaths } from './core/paths.js';
import { addFoundPages, type FoundRoute, scanRoutes } from './core/scan.js';
import { NOTE_STATUSES, type Note, type NoteStatus } from './core/schema.js';
import { formatSource, parseSource } from './core/source.js';
import { TapnoteClient } from './daemon/client.js';
import { detectApp } from './daemon/project.js';
import { startDaemon } from './daemon/server.js';
import { initProject } from './init/init.js';
import { runMcpStdio } from './mcp/server.js';
import { runWorker } from './runner/runner.js';
import { VERSION } from './version.js';

const program = new Command()
  .name('tapnote')
  .description(
    'Point at any element in your running app, say what should happen, and your AI agent builds it.',
  )
  .version(VERSION, '-v, --version')
  .option('-C, --cwd <dir>', 'project folder', process.cwd())
  .showHelpAfterError();

const cwd = () => program.opts<{ cwd: string }>().cwd;
const root = () => requireProjectRoot(cwd());
const connect = () => TapnoteClient.connect(root());

const STATUS_LABEL: Record<NoteStatus, string> = {
  queued: pc.dim('queued'),
  running: pc.cyan('running'),
  needs_answer: pc.magenta('needs answer'),
  done: pc.green('done'),
};

function parseId(value: string): number {
  const id = Number(value.replace(/^#/, ''));
  if (!Number.isInteger(id) || id <= 0) throw new InvalidArgumentError('Use a note number, such as 12.');
  return id;
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new InvalidArgumentError('Use a port from 0 to 65535.');
  return port;
}

function where(note: Note): string {
  const t = note.target;
  const parts = [t.component && `<${t.component}>`, t.source && formatSource(t.source)].filter(Boolean);
  return parts.length ? pc.dim(` ${parts.join(' ')}`) : '';
}

/* -------------------------------------------------------------- init */

program
  .command('init')
  .description('set up tapnote in this project')
  .action(async () => {
    const result = await initProject(cwd());
    const { platforms, frameworks } = result.detection;
    console.log(`\n${pc.bold('tapnote')} is set up in ${pc.cyan(basename(tapnotePaths(cwd()).root))}\n`);
    for (const file of result.created) console.log(`  ${pc.green('+')} ${file}`);
    for (const file of result.kept) console.log(`  ${pc.dim(`= ${file} (kept)`)}`);
    console.log(
      `\n  Detected: ${frameworks.length ? frameworks.join(', ') : pc.dim('no known framework')}${platforms.length ? pc.dim(` (${platforms.join(', ')})`) : ''}`,
    );
    console.log(
      pc.dim('  Point at elements in your app with @tapnote/web, @tapnote/react-native or tapnote_flutter.'),
    );
    console.log(`
${pc.bold('Next steps')}
  1. Start tapnote:            ${pc.cyan(TAPNOTE)}
  2. Connect your AI agent:    ${pc.cyan(`claude mcp add tapnote -- ${MCP_COMMAND}`)}
                               ${pc.cyan(`codex mcp add tapnote -- ${MCP_COMMAND}`)}
  3. Tell the agent:           ${pc.cyan('"work through the tapnote queue"')}

  Optional: ${pc.cyan(`${TAPNOTE} autorun on`)} starts your app and opens Live App with every ${pc.cyan(TAPNOTE)}.
`);
  });

/* ------------------------------------------------------------- start */

program
  .command('start', { isDefault: true })
  .description('start the tapnote daemon for this project (default command)')
  .addOption(new Option('-p, --port <port>', 'port to listen on').argParser(parsePort))
  .option('-o, --open', 'open the Inbox in your browser')
  .option('--lan', 'also listen on your local network, so paired phones on the same Wi-Fi can send notes')
  .option('--run-project', 'launch this trusted web project and open Live App')
  .option('--no-run-project', `don't launch the project this time, even with ${TAPNOTE} autorun on`)
  .action(async (opts: { port?: number; open?: boolean; lan?: boolean; runProject?: boolean }) => {
    const projectRoot = root();
    const runProject = opts.runProject ?? (await readAutorun(projectRoot));
    const daemon = await startDaemon({ root: projectRoot, version: VERSION, port: opts.port, lan: opts.lan });
    const { queue } = daemon;
    for (const warning of queue.warnings) console.warn(pc.yellow(`! ${warning}`));

    const c = queue.counts();
    console.log(`
${pc.bold('tapnote')} ${pc.dim(VERSION)}  ${pc.cyan(basename(projectRoot))}

  Inbox    ${pc.cyan(inboxUrl(daemon.url, daemon.token))}
           ${pc.dim(`or run ${TAPNOTE} open`)}
  Queue    ${c.queued} queued · ${c.needs_answer} need an answer · ${c.done} done${queue.isPaused() ? pc.yellow('  (paused)') : ''}${
    daemon.lanUrls.length
      ? `\n  LAN      ${daemon.lanUrls.map((u) => pc.cyan(u)).join(pc.dim(' or '))}  ${pc.dim(`(paired devices only; pair with ${TAPNOTE} pair)`)}`
      : ''
  }

  Connect your agent once:  ${pc.cyan(`claude mcp add tapnote -- ${MCP_COMMAND}`)}
  Then tell it:             ${pc.cyan('"work through the tapnote queue"')}
  Or run it in the background: ${pc.cyan(`${TAPNOTE} run`)}

  ${pc.dim('Press Ctrl+C to stop.')}
`);
    let live = false;
    if (runProject) {
      try {
        const started = await projectAction(daemon.url, daemon.token, 'start');
        if (started.state === 'error') throw new Error(`Could not start the project: ${started.error}`);
        console.log(`${pc.cyan('…')} Starting ${started.kind ?? 'the project'}. Opening Live App.`);
        live = true;
        void reportWhenReady(daemon.url, daemon.token);
        // Put the project's pages on the Flow map too. Only new routes are added; nothing is changed.
        const scan = await new TapnoteClient(daemon.url, daemon.token).scanFlow().catch(() => undefined);
        if (scan?.added.length)
          console.log(
            `${pc.green('✓')} Flow: added ${scan.added.length} page${scan.added.length === 1 ? '' : 's'} found in your routes.`,
          );
      } catch (error) {
        // The daemon is already serving: say why the app did not start, but keep running.
        console.warn(pc.yellow(`! ${error instanceof Error ? error.message : String(error)}`));
      }
    }
    if (opts.open || runProject) {
      const url = inboxUrl(daemon.url, daemon.token) + (live ? '&live=1' : '');
      if (!(await openInBrowser(url))) console.log(`Open this link in your browser:\n  ${pc.cyan(url)}`);
    }

    const seen = new Map(queue.list().map((n) => [n.id, n.status]));
    queue.subscribe((event) => {
      const time = pc.dim(new Date().toLocaleTimeString());
      if (event.type === 'paused') {
        console.log(`${time} ${event.paused ? pc.yellow('queue paused') : pc.green('queue resumed')}`);
        return;
      }
      if (event.type === 'removed') {
        seen.delete(event.id);
        console.log(`${time} ${pc.dim(`#${event.id} removed`)}`);
        return;
      }
      const n = event.note;
      const before = seen.get(n.id);
      seen.set(n.id, n.status);
      if (before === n.status) return;
      if (n.status === 'queued') console.log(`${time} ${pc.bold(`#${n.id}`)} queued  ${n.text}${where(n)}`);
      if (n.status === 'running')
        console.log(`${time} ${pc.cyan(`#${n.id} ${n.worker ?? 'worker'} started`)}`);
      if (n.status === 'done')
        console.log(`${time} ${pc.green(`#${n.id} done`)}  ${n.result?.summary ?? ''}`);
      if (n.status === 'needs_answer') {
        console.log(
          `${time} ${pc.magenta(`#${n.id} needs your answer:`)} ${n.exchanges.at(-1)?.question ?? ''}`,
        );
        console.log(pc.dim(`         answer with: ${TAPNOTE} reply ${n.id} "..."`));
      }
    });

    const stop = async () => {
      console.log(pc.dim('\nStopping tapnote…'));
      await daemon.close();
      process.exit(0);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });

/* --------------------------------------------------------------- mcp */

program
  .command('mcp')
  .description('run the MCP server over stdio, for Claude Code, Codex and other agents')
  .action(async () => {
    await runMcpStdio({ cwd: cwd(), version: VERSION });
  });

/* --------------------------------------------------------------- run */

program
  .command('run')
  .description('work through the queue in the background with a command-line agent, one process per note')
  .option('-w, --worker <name>', 'worker from .tapnote/config.json, such as claude or codex')
  .option('--once', 'handle one note and exit')
  .option('-q, --quiet', 'hide the agent’s output')
  .action(async (opts: { worker?: string; once?: boolean; quiet?: boolean }) => {
    const projectRoot = root();
    const worker = resolveWorker(await loadConfig(tapnotePaths(projectRoot)), opts.worker);
    const client = await TapnoteClient.connect(projectRoot);
    const controller = new AbortController();
    process.once('SIGINT', () => {
      console.log(pc.dim('\nStopping. The current note goes back to the queue.'));
      controller.abort();
    });

    console.log(
      `${pc.bold('tapnote run')}  worker ${pc.cyan(worker.name)} ${pc.dim(`(${[worker.command, ...worker.args].join(' ')})`)}\n`,
    );
    const { processed } = await runWorker({
      root: projectRoot,
      client,
      worker,
      once: opts.once,
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === 'waiting') console.log(pc.dim('Waiting for notes…'));
        if (event.type === 'start')
          console.log(`${pc.cyan('▶')} ${pc.bold(`#${event.note.id}`)} ${event.note.text}`);
        if (event.type === 'output' && !opts.quiet) process.stdout.write(pc.dim(event.chunk));
        if (event.type === 'finish') {
          const o = event.outcome;
          if (o.kind === 'done') {
            const files = o.filesChanged.length ? pc.dim(` (${o.filesChanged.join(', ')})`) : '';
            console.log(`\n${pc.green('✓')} #${event.note.id} ${o.summary}${files}\n`);
          }
          if (o.kind === 'question')
            console.log(`\n${pc.magenta('?')} #${event.note.id} needs your answer\n`);
          if (o.kind === 'requeued') console.log(`\n${pc.yellow('↺')} #${event.note.id} back in the queue\n`);
        }
      },
    });
    if (opts.once && processed === 0) console.log('The queue is empty.');
  });

/* ------------------------------------------------------------- notes */

program
  .command('add')
  .description('add a note to the queue')
  .argument('<text...>', 'what should happen')
  .option('-f, --file <path[:line]>', 'source file the note is about, such as src/Pay.tsx:42')
  .option('-c, --component <name>', 'component or widget name, such as PayButton')
  .option('-p, --page <id>', 'page id from flow.json, such as order')
  .option('-l, --link-to <page>', 'page id this element should lead to')
  .option('-n, --next', 'put the note at the front of the queue')
  .action(
    async (
      words: string[],
      opts: { file?: string; component?: string; page?: string; linkTo?: string; next?: boolean },
    ) => {
      const client = await connect();
      const note = await client.addNote({
        text: words.join(' '),
        target: {
          source: opts.file ? parseSource(opts.file) : undefined,
          component: opts.component,
          page: opts.page,
        },
        linkTo: opts.linkTo,
        priority: opts.next ? 'next' : 'normal',
      });
      console.log(
        `${pc.green('+')} Note ${pc.bold(`#${note.id}`)} queued${opts.next ? ' at the front' : ''}.`,
      );
      const named = [opts.page, opts.linkTo].filter((p): p is string => Boolean(p));
      if (named.length) {
        const known = new Set((await client.getFlow()).pages.map((p) => p.id));
        for (const page of named.filter((p) => !known.has(p))) {
          console.warn(
            pc.yellow(
              `! There is no page "${page}" in .tapnote/flow.json. The note was added, but your agent won't know where that page is.`,
            ),
          );
        }
      }
    },
  );

interface ProjectStatus {
  state?: string;
  kind?: string;
  origin?: string;
  error?: string;
}

/** Asks the running daemon to start the project's dev server, or (no action) for its status. */
async function projectAction(url: string, token: string, action?: 'start'): Promise<ProjectStatus> {
  const response = await fetch(`${url}/api/studio/project`, {
    method: 'POST',
    headers: {
      origin: url,
      authorization: `Bearer ${token}`,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify(action ? { action } : {}),
  });
  const body = (await response.json().catch(() => ({}))) as Omit<ProjectStatus, 'error'> & {
    error?: { message?: string } | string;
  };
  if (!response.ok) {
    const reason = typeof body.error === 'string' ? body.error : body.error?.message;
    throw new Error(
      `Could not start the project${reason ? `: ${reason}` : '. Restart tapnote and try again.'}`,
    );
  }
  return body as ProjectStatus;
}

/** Prints one line when the launched dev server is up or has failed. Flutter builds can take minutes. */
async function reportWhenReady(url: string, token: string, timeoutMs = 10 * 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 1000).unref());
    const status = await projectAction(url, token).catch(() => undefined);
    if (!status) return; // daemon stopping
    if (status.state === 'ready' || status.state === 'external') {
      console.log(`${pc.green('✓')} ${status.kind ?? 'App'} is running at ${pc.cyan(status.origin ?? '')}`);
      return;
    }
    if (status.state === 'error') {
      console.warn(pc.yellow(`! The app stopped: ${status.error}`));
      return;
    }
  }
}
program
  .command('autorun')
  .description('start your app and open Live App every time you run tapnote in this project')
  .argument('[state]', 'on or off (omit to show the current setting)')
  .action(async (state?: string) => {
    const projectRoot = root();
    if (state === undefined) {
      const on = await readAutorun(projectRoot);
      console.log(
        on
          ? `Autorun is ${pc.green('on')}: ${TAPNOTE} starts your app and opens Live App. Turn it off with ${pc.cyan(`${TAPNOTE} autorun off`)}.`
          : `Autorun is ${pc.dim('off')}. Turn it on with ${pc.cyan(`${TAPNOTE} autorun on`)}.`,
      );
      return;
    }
    if (state !== 'on' && state !== 'off') throw new TapnoteError('INVALID', 'Use "on" or "off".');
    if (state === 'off') {
      await setAutorun(projectRoot, false);
      console.log(`${pc.green('✓')} Autorun is off. ${TAPNOTE} only starts the daemon.`);
      return;
    }
    const app = await detectApp(projectRoot);
    if (!app)
      throw new TapnoteError(
        'INVALID',
        'No Flutter, Vite or Next.js app found in the project, app, web or frontend folder, so there is nothing to run.',
      );
    await setAutorun(projectRoot, true);
    console.log(`${pc.green('✓')} Autorun is on for ${pc.cyan(basename(projectRoot))} (${app.kind}).
  Every ${pc.cyan(TAPNOTE)} now starts the app and opens Live App in your browser.
  This runs the project's dev script, so only use it for projects you trust.
  Skip it once with ${pc.cyan(`${TAPNOTE} --no-run-project`)}; turn it off with ${pc.cyan(`${TAPNOTE} autorun off`)}.`);
  });

program
  .command('open')
  .description('open the Inbox in your browser')
  .option('--run-project', 'launch this trusted web project and open Live App')
  .action(async (opts: { runProject?: boolean }) => {
    const client = await connect();
    const info = (await readJson(tapnotePaths(root()).runtime)) as { token: string };
    let live = false;
    if (opts.runProject) {
      const started = await projectAction(client.url, info.token, 'start');
      if (started.state === 'error')
        console.warn(pc.yellow(`! Could not start the project: ${started.error}`));
      else live = true;
    }
    const url = inboxUrl(client.url, info.token) + (live ? '&live=1' : '');
    if (await openInBrowser(url)) console.log(`${pc.green('✓')} Opened the Inbox in your browser.`);
    else console.log(`Open this link in your browser:\n  ${pc.cyan(url)}`);
  });

/* ----------------------------------------------------------- devices */

program
  .command('pair')
  .description('show a code to pair a phone, emulator or desktop app (Flutter adapter) with tapnote')
  .action(async () => {
    const client = await connect();
    const { code, expiresAt, lan } = await client.newPairCode();
    const minutes = Math.round((Date.parse(expiresAt) - Date.now()) / 60_000);
    const port = new URL(client.url).port;
    const wifi = lan.length
      ? `    Phone on this Wi-Fi            ${lan.map((u) => pc.cyan(u.replace('http://', ''))).join(pc.dim(' or '))}`
      : `    ${pc.dim(`Phone on Wi-Fi: restart tapnote with ${TAPNOTE} start --lan`)}`;
    console.log(`
  Pairing code   ${pc.bold(pc.yellow(`${code.slice(0, 3)} ${code.slice(3)}`))}   ${pc.dim(`works once, for ${minutes} minutes`)}

  In your app, tap the tapnote bubble and enter the code. Address to use:
    Desktop app or iOS simulator   ${pc.cyan(`127.0.0.1:${port}`)}
    Android emulator               ${pc.cyan(`10.0.2.2:${port}`)}
    Android phone over USB         ${pc.cyan(`127.0.0.1:${port}`)}  ${pc.dim(`after ${TAPNOTE} android`)}
${wifi}
`);
  });

program
  .command('devices')
  .description('list paired devices, or take a device’s access away')
  .option('-r, --revoke <id>', 'remove a paired device')
  .action(async (opts: { revoke?: string }) => {
    const paths = tapnotePaths(root());
    const client = await TapnoteClient.connect(paths.root).catch(() => undefined);
    if (opts.revoke) {
      const id = opts.revoke;
      let name: string;
      if (client) name = (await client.revokeDevice(id)).name;
      else {
        const all = await readDevices(paths);
        const device = all.find((d) => d.id === id);
        if (!device) throw new TapnoteError('NOT_FOUND', `No paired device "${id}".`);
        await saveDevices(
          paths,
          all.filter((d) => d !== device),
        );
        name = device.name;
      }
      console.log(`${pc.green('✓')} Removed ${name} (${id}). It has to pair again to send notes.`);
      return;
    }
    const list = client ? await client.listDevices() : await readDevices(paths);
    if (!list.length) {
      console.log(pc.dim(`No paired devices. Pair one with ${TAPNOTE} pair.`));
      return;
    }
    for (const d of list) {
      const seen = d.lastSeenAt ? `last seen ${new Date(d.lastSeenAt).toLocaleString()}` : 'not used yet';
      console.log(`${pc.bold(d.id)}  ${d.name.padEnd(24)} ${pc.dim(`${d.platform ?? ''}  ${seen}`)}`);
    }
    console.log(pc.dim(`\nRemove one with ${TAPNOTE} devices --revoke <id>.`));
  });

program
  .command('android')
  .description('let an Android phone on USB reach tapnote at 127.0.0.1 (runs adb reverse)')
  .action(async () => {
    const paths = tapnotePaths(root());
    const info = (await readJson(paths.runtime).catch(() => undefined)) as { port?: number } | undefined;
    const port = info?.port ?? (await loadConfig(paths)).port;
    const result = await runCommand('adb', ['reverse', `tcp:${port}`, `tcp:${port}`]);
    if (result.code !== 0) {
      throw new TapnoteError(
        'INVALID',
        result.missing
          ? 'adb was not found. Install the Android SDK platform tools, or add them to PATH.'
          : `adb reverse failed: ${result.output.trim() || `exit code ${result.code}`}. Is the phone connected with USB debugging on?`,
      );
    }
    console.log(
      `${pc.green('✓')} The phone can now reach tapnote at ${pc.cyan(`127.0.0.1:${port}`)}. Run this again after you reconnect the phone.`,
    );
  });

program
  .command('list')
  .alias('ls')
  .description('list notes')
  .addOption(new Option('-s, --status <status>', 'only notes with this status').choices([...NOTE_STATUSES]))
  .action(async (opts: { status?: NoteStatus }) => {
    const client = await connect();
    const [notes, status] = await Promise.all([
      client.listNotes(opts.status ? [opts.status] : undefined),
      client.queueStatus(),
    ]);
    const c = status.counts;
    console.log(
      pc.dim(
        `${c.running} running · ${c.queued} queued · ${c.needs_answer} need an answer · ${c.done} done${status.paused ? ' · paused' : ''}\n`,
      ),
    );
    if (!notes.length) console.log(pc.dim('No notes.'));
    for (const n of notes) {
      console.log(
        `${pc.bold(`#${String(n.id).padEnd(4)}`)} ${STATUS_LABEL[n.status].padEnd(22)} ${n.text}${where(n)}`,
      );
      const question = n.status === 'needs_answer' ? n.exchanges.at(-1)?.question : undefined;
      if (question) console.log(`      ${pc.magenta('?')} ${question.replace(/\r?\n/g, '\n        ')}`);
      if (n.status === 'done' && n.result) console.log(`      ${pc.dim(`→ ${n.result.summary}`)}`);
    }
  });

program
  .command('reply')
  .description('answer a question from your agent; the note goes back to the front of the queue')
  .argument('<id>', 'note number', parseId)
  .argument('<answer...>', 'your answer')
  .action(async (id: number, words: string[]) => {
    await (await connect()).reply(id, words.join(' '));
    console.log(`${pc.green('✓')} Note #${id} is back at the front of the queue.`);
  });

program
  .command('requeue')
  .description('put a note back in the queue, at the front')
  .argument('<id>', 'note number', parseId)
  .action(async (id: number) => {
    await (await connect()).requeue(id);
    console.log(`${pc.green('✓')} Note #${id} is back in the queue.`);
  });

program
  .command('remove')
  .alias('rm')
  .description('delete a note')
  .argument('<id>', 'note number', parseId)
  .action(async (id: number) => {
    await (await connect()).removeNote(id);
    console.log(`${pc.green('✓')} Note #${id} removed.`);
  });

program
  .command('pause')
  .description('stop handing out notes; the current note still finishes')
  .action(async () => {
    await (await connect()).setPaused(true);
    console.log(`${pc.yellow('❚❚')} Queue paused.`);
  });

program
  .command('resume')
  .description('hand out notes again')
  .action(async () => {
    await (await connect()).setPaused(false);
    console.log(`${pc.green('▶')} Queue resumed.`);
  });

/* -------------------------------------------------------------- flow */

const flow = program.command('flow').description('the map of pages and links in .tapnote/flow.json');

flow
  .command('scan')
  .description('find the pages in your router code and add the new ones to the flow (status "found")')
  .option('-n, --dry-run', 'only list what would be added')
  .action(async (opts: { dryRun?: boolean }) => {
    const paths = tapnotePaths(root());
    const client = opts.dryRun ? undefined : await TapnoteClient.connect(paths.root).catch(() => undefined);
    let found: FoundRoute[];
    let added: { name: string; route?: string; source?: string }[];
    if (client) {
      try {
        ({ found, added } = await client.scanFlow()); // the daemon writes it and the Flow tab updates
      } catch (error) {
        // A daemon started by an older tapnote has no scan endpoint: scan here, save through it.
        if (!(isTapnoteError(error) && error.code === 'NOT_FOUND' && /endpoint/.test(error.message)))
          throw error;
        found = await scanRoutes(paths.root);
        const result = addFoundPages(await client.getFlow(), found);
        added = result.added;
        if (added.length) await client.putFlow(result.flow);
        console.log(
          pc.dim(
            'Your daemon was started by an older tapnote. Restart it to get the "Scan routes" button.\n',
          ),
        );
      }
    } else {
      found = await scanRoutes(paths.root);
      const result = addFoundPages(await readFlow(paths), found);
      added = result.added;
      if (!opts.dryRun && added.length) await writeFlow(paths, result.flow);
    }
    if (!found.length) {
      console.log(pc.dim('No routes found. Supported: React Router, Next.js app/ and pages/, go_router.'));
      return;
    }
    const isNew = new Set(added.map((p) => p.route));
    for (const f of found) {
      const mark = isNew.has(f.route) ? pc.green('+') : pc.dim('=');
      console.log(`${mark} ${f.route.padEnd(28)} ${f.name.padEnd(22)} ${pc.dim(f.source)}`);
    }
    const verb = opts.dryRun ? 'would add' : 'added';
    console.log(
      `\n${pc.green('✓')} Found ${found.length} route${found.length === 1 ? '' : 's'}, ${verb} ${added.length} new page${added.length === 1 ? '' : 's'}${added.length < found.length ? ` (${pc.dim('=')} already in the flow)` : ''}.`,
    );
  });

flow
  .command('export')
  .description('print the flow as a Mermaid diagram, or as Markdown with tables of pages and links')
  .option('--mermaid', 'Mermaid flowchart (the default)')
  .option('--markdown', 'Markdown: the diagram plus tables, for SPEC.md or a README')
  .option('-o, --out <file>', 'write to a file instead of printing')
  .action(async (opts: { mermaid?: boolean; markdown?: boolean; out?: string }) => {
    if (opts.mermaid && opts.markdown)
      throw new TapnoteError('INVALID', 'Choose --mermaid or --markdown, not both.');
    const flowNow = await readFlow(tapnotePaths(root()));
    const text = opts.markdown ? flowToMarkdown(flowNow) : flowToMermaid(flowNow);
    if (!opts.out) {
      process.stdout.write(text);
      return;
    }
    const file = resolve(opts.out);
    await writeFile(file, text, 'utf8');
    console.log(`${pc.green('✓')} Wrote ${opts.markdown ? 'Markdown' : 'Mermaid'} to ${file}`);
  });

program.parseAsync().catch((error: unknown) => {
  if (error instanceof TapnoteError) {
    console.error(`${pc.red('✖')} ${error.message}`);
  } else {
    console.error(pc.red('✖ Unexpected error'), error);
  }
  process.exitCode = 1;
});

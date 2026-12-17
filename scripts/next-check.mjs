// After pnpm build, run node scripts/next-check.mjs on Windows with Edge installed.
// Install dependencies in a disposable workspace, never in a user's project.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { initProject, startDaemon } from '../packages/tapnote/dist/index.js';

const self = fileURLToPath(import.meta.url);
const execute = promisify(execFile);
if (process.argv[1] === self) {
  const root = await mkdtemp(join(tmpdir(), 'tapnote-next-'));
  let daemon;
  try {
    const pages = process.argv.includes('--pages');
    const dir = pages ? join(root, 'pages') : join(root, 'src', 'app');
    await mkdir(dir, { recursive: true });
    const pkg = JSON.stringify({
      private: true,
      scripts: { dev: 'next dev' },
      dependencies: { next: '16.1.6', react: '19.2.3', 'react-dom': '19.2.3' },
    });
    await writeFile(join(root, 'package.json'), pkg);
    await execute(
      'cmd.exe',
      ['/d', '/c', 'npm install --ignore-scripts --no-fund --no-audit --prefer-offline'],
      { cwd: root, timeout: 120000 },
    );
    const layout =
      'export default function Layout({children}){return <html lang="en"><body>{children}</body></html>}';
    if (!pages) {
      await writeFile(join(dir, 'layout.jsx'), layout);
      await mkdir(join(dir, 'orders', '[id]'), { recursive: true });
      await writeFile(
        join(dir, 'orders', '[id]', 'page.jsx'),
        "export function generateStaticParams(){return [{id:'42'}]} export default function Detail(){return <h1>Order</h1>}",
      );
      await mkdir(join(dir, 'archive', '[slug]'), { recursive: true });
      await writeFile(
        join(dir, 'archive', '[slug]', 'page.jsx'),
        "export function generateStaticParams(){return [{slug:'jan'}]} export default function Archive(){return <h1>Archive</h1>}",
      );
    }
    await writeFile(
      join(dir, pages ? 'index.jsx' : 'page.jsx'),
      `'use client';
    import {useRouter} from '${pages ? 'next/router' : 'next/navigation'}';
    export default function OrderButton(){
      const router=useRouter(), order={id:'42'};
      return <button id="buy" onClick={()=>router.push(\`/orders/\${order.id}\`)} style={{position:'fixed',left:100,top:120,width:160,height:70}}>Order now</button>}`,
    );
    await initProject(root);
    daemon = await startDaemon({ root, version: 'test', port: 0 });
    daemon.queue.setPaused(true);
    const { stdout } = await execute(
      process.execPath,
      ['scripts/ui-check.mjs', `${daemon.url}/#token=${daemon.token}`, self, join(root, '.tapnote', 'edge')],
      { timeout: 180000, env: { ...process.env, TAPNOTE_SCAN_NEXT: pages ? '0' : '1' } },
    );
    assert.doesNotMatch(stdout, /STEP ERROR|EXCEPTION/);
    const notes = daemon.queue.list();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].text, 'Make the order button blue');
    assert.equal(notes[0].target.selector, '#buy');
    assert.equal(notes[0].target.platform, 'web');
    assert.equal(notes[0].target.component, 'OrderButton');
    // React 19 has no _debugSource: the registered component supplies the file.
    assert.deepEqual(notes[0].target.source, {
      file: pages ? 'pages/index.jsx' : 'src/app/page.jsx',
      line: 3,
    });
    if (!pages) assert.equal(await readFile(join(dir, 'layout.jsx'), 'utf8'), layout);
    assert.equal(await readFile(join(root, 'package.json'), 'utf8'), pkg);
    assert.ok(!existsSync(join(root, 'next.config.js')));
    assert.ok(!existsSync(join(root, 'src', 'instrumentation-client.js')));
    assert.ok(!existsSync(join(root, 'instrumentation-client.js')));
    console.log(
      'Next.js Run project, overlay, click, queued note and cleanup passed.',
      notes[0].target.component,
    );
  } finally {
    await daemon?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 300 });
  }
}

export default async function check({ evaluate, wait, send }) {
  const run = (expr) => evaluate(`const $=s=>document.querySelector(s);${expr}`);
  async function until(expr, seconds = 15) {
    for (let i = 0; i < seconds * 4; i++) {
      if (await run(`return ${expr}`)) return;
      await wait(250);
    }
    throw Error(
      expr +
        ' timed out ' +
        (await run("return [$('#webStatus').textContent,$('#projectState').textContent]")),
    );
  }
  await run("$('[data-view=live]').click()");
  await run("$('#runProject').click()");
  await until("!$('#pickWeb').disabled", 105);
  if (process.env.TAPNOTE_SCAN_NEXT === '1') {
    await run("$('[data-view=flow]').click()");
    await until("!$('#scanBtn').disabled");
    await run("$('#scanBtn').click()");
    await until("$('#scanStatus').textContent.includes('3/3 previews')", 60);
    await until("document.querySelectorAll('.previewBox img').length===3");
    assert.ok(
      await run(
        "return $('#scanStatus').textContent.includes('1 from code') && $('.elabel')?.textContent==='tap Order now'",
      ),
    );
    await run("$('[data-view=live]').click()");
  }
  await run("$('#pickWeb').click()");
  await until("$('#pickWeb').getAttribute('aria-pressed')==='true'");
  const box = await run("return $('#liveWeb').getBoundingClientRect().toJSON()");
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', {
      type,
      x: box.x + 180,
      y: box.y + 150,
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
    });
  await until("$('#pickWeb').disabled");
  await send('Input.insertText', { text: 'Make the order button blue' });
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', {
      type,
      key: 'Enter',
      code: 'Enter',
      modifiers: 2,
      windowsVirtualKeyCode: 13,
    });
  await until("$('#liveQueue').textContent.includes('Make the order button blue')");
  await run("$('#stopProject').click()");
  await until("$('#stopProject').hidden");
}

// Run from the repo root after pnpm build with node scripts/screenshot-check.mjs.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { initProject, startDaemon, tapnotePaths } from '../packages/tapnote/dist/index.js';

const self = fileURLToPath(import.meta.url);
if (process.argv[1] === self) {
  const root = await mkdtemp(join(tmpdir(), 'tapnote-crop-'));
  await initProject(root);
  const daemon = await startDaemon({ root, version: 'trial', port: 0 });
  daemon.queue.setPaused(true);
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['scripts/ui-check.mjs', `${daemon.url}/#token=${daemon.token}`, self, join(root, 'edge')],
      { timeout: 40000 },
    );
    assert.doesNotMatch(stdout, /STEP ERROR|EXCEPTION|error:/i);
    const notes = daemon.queue.list();
    assert.equal(notes.length, 2);
    const paths = tapnotePaths(root);
    const files = await readdir(paths.shotsDir);
    assert.equal(files.length, 1);
    assert.equal(notes[0].target.screenshot, `shots/${files[0]}`);
    assert.equal(notes[1].target.screenshot, undefined);
    const png = await readFile(join(paths.shotsDir, files[0]));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [400, 200]);
    console.log('Screenshot crop, cancellation, removal and submission passed.');
  } finally {
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

export default async function check({ evaluate, send, wait, shot }) {
  async function paste() {
    return evaluate(`
      const image = document.createElement('canvas');
      image.width = 800; image.height = 400;
      const ctx = image.getContext('2d');
      ctx.fillStyle = 'red'; ctx.fillRect(0,0,800,400);
      ctx.fillStyle = 'blue'; ctx.fillRect(200,100,400,200);
      const blob = await new Promise(resolve => image.toBlob(resolve));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([blob],'trial.png',{type:'image/png'}));
      document.querySelector('#newText').dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
      for(let i=0;i<50 && !document.querySelector('#cropDialog').open;i++) await new Promise(resolve=>setTimeout(resolve,20));
      return document.querySelector('#cropCanvas').getBoundingClientRect().toJSON();
    `);
  }
  await shot('narrow', 390);
  const rect = await paste();
  assert.ok(rect.width > 0 && rect.width < 390);
  for (const [type, ratio] of [
    ['mousePressed', 0.75],
    ['mouseMoved', 0.25],
    ['mouseReleased', 0.25],
  ]) {
    await send('Input.dispatchMouseEvent', {
      type,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
      x: rect.x + rect.width * ratio,
      y: rect.y + rect.height * ratio,
    });
  }
  await evaluate("document.querySelector('#cropUse').click()");
  await wait(100);
  await paste();
  await evaluate("document.querySelector('#cropCancel').click()");
  await wait(100);
  const submit = async () =>
    evaluate(`
    document.querySelector('#newText').value='crop test';
    document.querySelector('#compose').requestSubmit();
    for(let i=0;i<100 && document.querySelector('#addBtn').disabled;i++) await new Promise(resolve=>setTimeout(resolve,20));
    return document.querySelector('#newText').value;
  `);
  assert.equal(await submit(), '');
  assert.equal(
    await evaluate(`
    const img=document.querySelector('img.shot');
    await img.decode();
    const canvas=document.createElement('canvas');
    canvas.width=400; canvas.height=200;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0);
    const data=ctx.getImageData(0,0,400,200).data;
    return data.every((v,i)=>v===(i%4<2?0:255));
  `),
    true,
  );
  await paste();
  await evaluate("document.querySelector('#cropUse').click(); document.querySelector('#removeShot').click()");
  assert.equal(await submit(), '');
}

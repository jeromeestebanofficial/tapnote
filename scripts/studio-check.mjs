// Run after pnpm build. Set TAPNOTE_TEST_ANDROID to a disposable emulator serial for the screen test.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { initProject, startDaemon, TapnoteClient, tapnotePaths } from '../packages/tapnote/dist/index.js';

const self = fileURLToPath(import.meta.url);
const serial = process.env.TAPNOTE_TEST_ANDROID;
if (serial) assert.match(serial, /^emulator-\d+$/);
if (process.argv[1] === self) {
  const root = await mkdtemp(join(tmpdir(), 'tapnote-live-'));
  await initProject(root);
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
  const fake = fileURLToPath(new URL('../packages/tapnote/test/fixtures/fake-agent.mjs', import.meta.url));
  await writeFile(
    tapnotePaths(root).config,
    JSON.stringify({ worker: 'fixture', workers: { fixture: { command: process.execPath, args: [fake] } } }),
  );
  const daemon = await startDaemon({ root, version: 'trial', port: 0 });
  const session = crypto.randomUUID();
  let beat;
  daemon.queue.setPaused(true);
  const app = createServer((_req, res) => {
    const url = new URL(_req.url, 'http://localhost');
    if (url.pathname === '/receipt' && url.searchParams.has('tapnote-flow-scan')) {
      res.writeHead(308, { Location: `/receipt/${url.search}` });
      return res.end();
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(
      `<!doctype html><button id="buy" data-tapnote-source="src/App.tsx:5:3" style="position:absolute;top:200px;left:100px;width:160px;height:60px" onclick="history.pushState({},'', '/receipt')">Buy</button>
      <canvas style="position:absolute;top:300px;left:100px;width:160px;height:60px"></canvas>
      <a href="/receipt" style="position:absolute;left:120px;top:400px">See receipt</a>
      ${
        url.pathname === '/receipt/'
          ? `<a href="http://[">Malformed</a>
        <style>#detail{top:1000px}@media(min-height:1050px){#detail{top:1200px}}</style>
        <button id="detail" data-tapnote-to="/orders/42/" style="position:absolute;left:100px;width:200px;height:60px">View order</button>`
          : ''
      }
      <input id="draft" style="position:absolute;top:120px;left:100px;width:160px;height:40px">
      <div id="scrollBox" style="position:absolute;left:450px;height:70px;overflow:auto"><div style="height:600px">Test</div></div>
      <script>
        const instance = crypto.randomUUID();
        const attach = Element.prototype.attachShadow;
        let form;
        Element.prototype.attachShadow=function(options){
          const shadow=attach.call(this,options);
          if(this.localName==='tapnote-overlay')form=shadow;
          return shadow;
        };
        window.addEventListener('message',e=>{
          if(e.origin!=='${daemon.url}' || e.data.type!=='test-form')return;
          form.querySelector('.scope button:last-child').click();
          form.querySelector('.fields input').value='Blue button';
          form.querySelector('#endpoint').value='/api/orders';
          form.querySelector('.endpoint select').value='POST';
          requestAnimationFrame(()=>requestAnimationFrame(()=>{
            const rect=form.querySelector('.pop').getBoundingClientRect();
            parent.postMessage({width:rect.width,formFits:rect.top>=0 && rect.left>=0 && rect.right<=innerWidth && rect.bottom<=innerHeight},e.origin);
          }));
        });
        document.querySelector('#buy').addEventListener('click',()=>document.querySelector('#scrollBox').scrollTop=170);
        window.addEventListener('message',e=>{
          if(e.origin!=='${daemon.url}' || e.data.type!=='test-state')return;
          parent.postMessage({instance,path:location.pathname,draft:document.querySelector('#draft').value,
            scroll:document.querySelector('#scrollBox').scrollTop},e.origin);
        });
        // Simulate a Flutter router change with no browser URL change.
        document.querySelector('canvas').onclick = () => {
          window.__tapnoteFlutterPath = () => '/';
          window.__tapnoteFlutterPick = (x,y) => x>=100 && x<=260 && y>=300 && y<=360 ? {
            rect:{left:100,top:300,width:160,height:60},
            target:{platform:'flutter',component:'TextField',source:{file:'lib/form.dart',line:42}}
          } : null;
          window.dispatchEvent(new Event('tapnote:flutter-route'));
        };
      </script><script src="${daemon.url}/tapnote.js" crossorigin></script>`,
    );
  });
  try {
    await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${app.address().port}`;
    await writeFile(tapnotePaths(root).config, JSON.stringify({ allowedOrigins: [origin] }));
    const client = await TapnoteClient.connect(root);
    await client.presence(session, 'codex-mcp-client', true);
    beat = setInterval(() => client.presence(session, 'codex-mcp-client', true).catch(() => {}), 5000);
    beat.unref();
    await client.putFlow({
      version: 1,
      pages: [
        { id: 'cart', name: 'Cart', route: '/', status: 'built' },
        { id: 'order', name: 'Order', route: '/orders/:id', status: 'found', position: { x: 446, y: 360 } },
        { id: 'receipt', name: 'Receipt', route: '/receipt', source: 'src/Receipt.tsx:42', status: 'built' },
      ],
      links: [],
    });
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['scripts/ui-check.mjs', `${daemon.url}/#token=${daemon.token}`, self, join(root, 'edge')],
      { timeout: 60000, env: { ...process.env, TAPNOTE_STUDIO_FIXTURE: root } },
    );
    assert.doesNotMatch(stdout, /STEP ERROR|EXCEPTION|error:/i);
    // Completing a note changes queue order. Validate in submission order.
    const notes = daemon.queue.list().sort((a, b) => a.id - b.id);
    assert.equal(notes.length, serial ? 5 : 4);
    const [flowDesign, liveDesign] = notes.slice(-2);
    assert.equal(flowDesign.target.page, 'order');
    assert.ok(flowDesign.target.screenshot);
    assert.match(flowDesign.text, /Editorial/);
    assert.match(flowDesign.text, /Keep the totals visible/);
    assert.equal(liveDesign.target.page, 'receipt');
    assert.deepEqual(liveDesign.target.source, { file: 'src/Receipt.tsx', line: 42 });
    assert.equal(liveDesign.target.platform, 'web');
    assert.equal(liveDesign.target.screenshot, undefined);
    assert.match(liveDesign.text, /Fresh take/);
    assert.match(liveDesign.text, /permissions, handlers, navigation/);
    assert.match(liveDesign.text, /Never change the real page before the developer chooses a draft/);
    assert.match(liveDesign.text, /Each option is a real, working draft page in the app/);
    assert.match(liveDesign.text, /lib\/tapnote_draft\/note_<id>\/option_1.dart/);
    assert.ok(liveDesign.text.length <= 4000);
    assert.equal(notes.filter((n) => n.status === 'done').length, 1);
    assert.equal(notes[0].target.source.file, 'src/App.tsx');
    assert.equal(notes[0].target.platform, 'web');
    assert.match(notes[0].text, /Scope: Full stack/);
    assert.match(notes[0].text, /Layout and styling: Blue button/);
    assert.match(notes[0].text, /API: POST \/api\/orders/);
    assert.equal(notes[1].text, 'Change the field');
    const links = (await client.getFlow()).links;
    assert.equal(links.length, 6);
    const buy = links.find((l) => l.from === 'order' && l.trigger === 'tap Buy');
    assert.equal(buy.to, 'receipt');
    assert.equal(buy.inferred, true);
    assert.ok(Math.abs(buy.anchor.x - 180 / 1440) < 0.002);
    assert.ok(Math.abs(buy.anchor.y - 230 / 900) < 0.002);
    const order = links.find((l) => l.from === 'receipt' && l.to === 'order');
    assert.equal(order.trigger, 'tap View order');
    assert.ok(Math.abs(order.anchor.x - 200 / 1440) < 0.002);
    assert.ok(Math.abs(order.anchor.y - 1230 / 1260) < 0.002);
    assert.ok(links.some((l) => l.from === 'order' && l.to === 'receipt' && l.scanned));
    assert.equal(links[2].trigger, 'tap See receipt');
    assert.equal(links[2].scanned, true);
    assert.equal(links[0].to, 'receipt');
    assert.ok(Math.abs(links[0].anchor.x - 180 / 1440) < 0.002);
    assert.ok(Math.abs(links[0].anchor.y - 230 / 900) < 0.002);
    assert.equal(links[1].to, 'cart');
    assert.equal(notes[1].target.platform, 'flutter');
    assert.equal(notes[1].target.page, 'cart');
    assert.equal(notes[1].target.component, 'TextField');
    assert.equal(notes[1].target.source.line, 42);
    if (serial) {
      assert.equal(notes[2].target.platform, 'android');
      assert.match(notes[2].target.selector, /Screen region/);
      assert.ok(notes[2].target.screenshot);
    }
    console.log(`Passed Live app web, flow, queue and layout checks${serial ? ' with Android crop.' : '.'}`);
  } finally {
    clearInterval(beat);
    app.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

export default async function check({ evaluate, wait, send }) {
  const run = (expr) => evaluate(`const $=s=>document.querySelector(s);${expr}`);
  const click = (s) => run(`$('${s}').click()`);
  async function until(expr) {
    for (let i = 0; i < 100; i++) {
      if (await run(`return ${expr}`)) return;
      await wait(100);
    }
    throw new Error(`${expr} timed out ${await run("return $('#liveView').innerText.slice(-650)")}`);
  }
  async function mouse(selector, points) {
    const r = await run(`return $('${selector}').getBoundingClientRect().toJSON()`);
    assert.ok(r.width > 0 && r.height > 0);
    for (const [i, [x, y]] of points.entries()) {
      const last = i === points.length - 1;
      await send('Input.dispatchMouseEvent', {
        type: last ? 'mouseReleased' : i ? 'mouseMoved' : 'mousePressed',
        button: 'left',
        buttons: last ? 0 : 1,
        clickCount: 1,
        x: r.x + r.width * x,
        y: r.y + r.height * y,
      });
    }
  }
  await click('[data-view=live]');
  await until("$('#webAddress').value");
  await click('#runProject');
  await until("$('#projectState').textContent.includes('externally') && $('#stopProject').hidden");
  await until("!$('#pickWeb').disabled");
  await until(
    "$('#liveWeb').offsetWidth===$('#webStage').clientWidth && $('#webScale').textContent.includes('100%')",
  );
  assert.ok(await run("return $('#liveQueue').hidden && $('#liveWeb').offsetWidth>1300"));
  await click('#webZoomOut');
  assert.ok(
    await run(
      "return $('#webZoomReset').textContent==='90%' && $('#liveWeb').offsetWidth>$('#webStage').clientWidth",
    ),
  );
  await click('#webZoomReset');
  assert.equal(await run("return $('#webZoomReset').textContent"), '100%');
  await click('#toggleQueue');
  await until("$('#liveWeb').offsetWidth<1100");
  await click('#expandWeb');
  await until("$('#liveWeb').offsetWidth>=1390 && $('#liveWeb').offsetHeight>810");
  await click('#webZoomIn');
  assert.ok(
    await run(
      "return $('#webZoomReset').textContent==='110%' && $('#liveWeb').offsetWidth<1300 && $('#webStage').scrollWidth===$('#webStage').clientWidth",
    ),
  );
  await click('#expandWeb');
  for (const [mode, width] of [
    ['tablet', 768],
    ['mobile', 390],
    ['desktop', 1440],
  ]) {
    await click(`[data-size=${mode}]`);
    assert.equal(await run("return $('#liveWeb').offsetWidth"), width);
  }
  await click('#liveRecord');
  await until("$('#liveRecord').getAttribute('aria-checked')==='false'");
  await click('#liveRecord');
  await until("$('#liveRecord').getAttribute('aria-checked')==='true'");
  const buy = [180 / 1440, 230 / 900];
  await wait(1100);
  const input = [180 / 1440, 140 / 900];
  await mouse('#liveWeb', [input, input]);
  await send('Input.insertText', { text: 'unsaved' });
  await mouse('#liveWeb', [buy, buy]);
  await until("$('#webStatus').textContent.includes('/receipt')");
  await wait(1100);
  await run(`window.addEventListener('message',e=>{
    if(e.source===$('#liveWeb').contentWindow && e.data?.instance)window.previewState=e.data;
  })`);
  async function readPreview() {
    await run(`window.previewState=null;const frame=$('#liveWeb');
      frame.contentWindow.postMessage({type:'test-state'},new URL(frame.src).origin)`);
    await until('!!window.previewState');
    return run('return window.previewState');
  }
  const initial = await readPreview();
  assert.equal(initial.path, '/receipt');
  assert.equal(initial.draft, 'unsaved');
  assert.equal(initial.scroll, 170);
  const fit = await run("return $('#webZoomReset').textContent");
  await run("for(let i=0;i<20;i++)$('#webZoomIn').click()");
  assert.ok(
    await run(
      "return $('#webZoomReset').textContent==='200%' && $('#liveWeb').offsetWidth===1440 && $('#webStage').scrollWidth>=2880",
    ),
  );
  await run("$('#webStage').scrollTo(500,350)");
  await click('#webZoomReset');
  assert.equal(await run("return $('#webZoomReset').textContent"), fit);
  assert.deepEqual(await readPreview(), initial);
  await click('[data-view=inbox]');
  await click('[data-view=flow]');
  await click('[data-view=live]');
  await click('[data-pane=android]');
  await click('[data-pane=web]');
  assert.deepEqual(await readPreview(), initial);
  async function annotate(point, text) {
    await click('#pickWeb');
    await until("$('#pickWeb').getAttribute('aria-pressed')==='true'");
    await mouse('#liveWeb', [point, point]);
    await wait(250);
    await send('Input.insertText', { text });
    if (text === 'Change the button') {
      await run(`const frame=$('#liveWeb');window.addEventListener('message',e=>{
        if(e.source===frame.contentWindow && e.data?.formFits)window.formFits=e.data.width*frame.getBoundingClientRect().width/frame.offsetWidth;
      });frame.contentWindow.postMessage({type:'test-form'},new URL(frame.src).origin)`);
      await until('window.formFits');
      assert.ok(await run('return window.formFits>470'));
      if (process.env.TAPNOTE_FORM_CHECK)
        await writeFile(
          process.env.TAPNOTE_FORM_CHECK,
          Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'),
        );
    }
    for (const type of ['keyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        modifiers: 2,
        windowsVirtualKeyCode: 13,
      });
    await until(`$('#liveQueue').innerText.includes('${text}')`);
  }
  await click('#webZoomOut');
  await annotate(buy, 'Change the button');
  await click('#webZoomReset');
  const field = [180 / 1440, 330 / 900];
  await mouse('#liveWeb', [field, field]);
  await until("$('#webStatus').textContent.endsWith('· /')");
  await annotate(field, 'Change the field');
  await click('[data-pane=both]');
  if (serial) {
    await click('#scanAndroid');
    await until(
      'Array.from($("#androidSerial").options).some(o=>o.value===' +
        JSON.stringify(serial) +
        ' && !o.disabled)',
    );
    await run(`$('#androidSerial').value='${serial}'`);
    await click('#startAndroid');
    await until("!$('#phoneDisplay').hidden");
    assert.ok(await run("return $('#androidBack').disabled"));
    await mouse('#androidScreen', [
      [0.2, 0.3],
      [0.5, 0.5],
      [0.7, 0.6],
    ]);
    await until("$('#cropDialog').open");
    await click('#cropUse');
    await run("$('#newText').value='Change Android'; $('#compose').requestSubmit()");
    await until("$('#liveQueue').innerText.includes('Change Android')");
    await click('[data-mode=control]');
    assert.ok(await run("return !$('#androidBack').disabled"));
    await click('#androidBack');
    await until(
      "performance.getEntriesByType('resource').some(e=>e.name.endsWith('/api/studio/input') && e.responseStatus===200)",
    );
    await click('#startAndroid');
    assert.ok(await run("return $('#androidScreen').width===0"));
  }
  await click('[data-view=flow]');
  await wait(500);
  await until("document.querySelectorAll('.previewBox img').length===2 && !!$('#leaders circle')");
  await click('#zoomIn');
  assert.equal(await run("return $('#flowZoom').textContent"), '125%');
  await mouse('#canvasWrap', [
    [0.12, 0.65],
    [0.3, 0.75],
    [0.4, 0.85],
  ]);
  await mouse('.node[data-id=cart]', [
    [0.5, 0.1],
    [0.1, 0.1],
    [-0.3, 0.1],
  ]);
  assert.ok(await run("return parseFloat($('.node[data-id=cart]').style.left)<0"));
  await click('#fitFlow');
  assert.ok(
    await run(`const pin=$('#leaders circle').getBoundingClientRect();
    const box=$('.node[data-id=cart] .previewBox').getBoundingClientRect();
    return Math.abs(pin.x+pin.width/2-box.x-box.width*0.125)<2`),
  );
  await until("$('#flowSaved').textContent.includes('saved')");
  await click('#scanBtn');
  await until("!$('#cancelScan').hidden");
  await click('#cancelScan');
  await until("$('#scanStatus').textContent==='Scan cancelled'");
  await click('#scanBtn');
  await until("$('#scanStatus').textContent.includes('3/3 previews')");
  await until("document.querySelectorAll('.previewBox img').length === 3");
  const measuredReceipt = await run("return $('.node[data-id=receipt] .previewBox img').src");
  await click('#designFlow');
  await run("$('#designPage').value='order';$('#designPage').dispatchEvent(new Event('change'))");
  await until("!$('#designAttach').hidden");
  await click('#designStyles input[value="2"]');
  await run(
    "$('#designBrief').value='Keep the totals visible';$('#designBrief').dispatchEvent(new Event('input',{bubbles:true}))",
  );
  await click('#designInclude');
  await click('#designSend');
  await until("!$('#redesign').open");
  assert.ok(
    await run("return [...document.querySelectorAll('.elabel')].some(b=>b.textContent==='tap See receipt')"),
  );
  await click('[data-view=live]');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 900,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await wait(350);
  assert.ok(await run('return document.documentElement.scrollWidth<=390'));
  await click('[data-view=live]');
  await click('[data-pane=web]');
  await click('[data-size=browser]');
  await until("$('#liveWeb').offsetWidth===$('#webStage').clientWidth");
  await until("!$('#designWeb').disabled");
  await click('#designWeb');
  assert.ok(
    await run(
      "return $('#designPage').value==='cart' && !$('#designInclude').checked && $('#redesign').scrollWidth<=$('#redesign').clientWidth",
    ),
  );
  await click('#designCancel');
  assert.ok(
    await run(
      "return document.documentElement.scrollWidth<=390 && $('#expandWeb').getBoundingClientRect().right<=390",
    ),
  );
  await click('[data-view=inbox]');
  await click('#pauseBtn');
  await until("$('#pauseBtn').textContent==='Pause queue'");
  await click('#agentsBtn');
  await until("$('#workerName').value==='fixture'");
  await until(
    "$('#codexState').textContent.includes('idle') && $('#mcpBadge').textContent.includes('Codex')",
  );
  assert.equal(await run("return $('#claudeState').textContent"), 'Not registered');
  assert.equal(await run("return $('#codexAuto').textContent"), 'Connect & auto-run');
  assert.equal(await run("return $('#codexAuto').disabled"), false);
  assert.equal(await run("return $('#codexReconnect').checked"), false);
  await run("$('#workerMode').value='once'");
  await click('#workerStart');
  await until("$('#workerInfo').textContent.includes('done')");
  await click('#previewScan');
  await until("!$('#routeReport').hidden");
  await click('#closeAgents');
  assert.ok(
    await run(
      "return $('#liveWeb').hasAttribute('src') && $('#inboxView').innerText.includes('Change the button')",
    ),
  );
  await click('[data-view=live]');
  assert.deepEqual(await readPreview(), initial);
  await send('Page.reload', {});
  await wait(450);
  await until("$('#liveWeb')?.src.endsWith('/receipt') && !$('#pickWeb').disabled");
  await click('#designWeb');
  assert.equal(await run("return $('#designPage').value"), 'receipt');
  await click('#designSend');
  await until("!$('#redesign').open");
  await wait(1200);
  await click('[data-view=flow]');
  await until("document.querySelectorAll('.previewBox img').length === 3");
  assert.ok((await run("return $('.node[data-id=receipt] .previewBox img').src")) === measuredReceipt);
  await click('[data-view=live]');
  await click('#closeWeb');
  assert.ok(await run("return $('#designWeb').disabled"));
  assert.ok(await run("return !$('#liveWeb').hasAttribute('src') && $('#pickWeb').disabled"));
  await send('Page.reload', {});
  await wait(450);
  await until("$('#webAddress')?.value");
  assert.ok(await run("return !$('#liveWeb').hasAttribute('src')"));
  await click('#webGo');
  await until("!$('#pickWeb').disabled");
  await click('[data-view=inbox]');
  await writeFile(tapnotePaths(process.env.TAPNOTE_STUDIO_FIXTURE).config, '{"allowedOrigins":[]}');
  await until(
    "!$('#liveWeb').hasAttribute('src') && $('#webStatus').textContent==='Origin no longer allowed'",
  );
}

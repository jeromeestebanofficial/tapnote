// tapnote web overlay. The daemon serves this at /tapnote.js with `window.__TAPNOTE__` set above it.
// Alt + right-click an element (or click the bubble, or press Alt+Shift+T, then click) to leave a note.
// While picking, drag to draw a box (hold Shift for a circle) around several elements at once.
(() => {
  const settings = window.__TAPNOTE__;
  delete window.__TAPNOTE__;
  if (!settings || window.__tapnoteLoaded) return;
  window.__tapnoteLoaded = true;
  const { url: API, token } = settings;

  /* ------------------------------------------------------------ helpers */

  const api = async (path, init = {}) => {
    const res = await fetch(API + path, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error?.message || `tapnote daemon answered ${res.status}`);
    return body;
  };

  const h = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null) node.append(kid);
    return node;
  };

  /* ---------------------------------------------- what was picked: source */

  const parseLoc = (value) => {
    const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(value || '');
    if (!m) return value ? { file: value } : undefined;
    const loc = { file: m[1] };
    if (Number(m[2]) > 0) loc.line = Number(m[2]);
    if (Number(m[3]) > 0) loc.column = Number(m[3]);
    return loc;
  };

  const fiberOf = (el) => {
    for (const key of Object.keys(el)) if (key.startsWith('__reactFiber$')) return el[key];
    return null;
  };
  const fnName = (type) => {
    if (!type || typeof type === 'string') return null;
    const name = type.displayName || type.name || type.render?.displayName || type.render?.name;
    return name && !/^_+$/.test(name) ? name : null;
  };

  // Every component declared in the project, registered by the daemon from the source code:
  // { Name: [{ file, line }] }. Picking needs no per-element setup, even on React 19 where
  // fibers no longer carry `_debugSource`.
  let registry = {};
  let registryAt = 0;
  function loadRegistry() {
    if (Date.now() - registryAt < 3000) return;
    registryAt = Date.now();
    api('/api/components')
      .then((body) => {
        registry = body?.components && typeof body.components === 'object' ? body.components : {};
      })
      .catch(() => {});
  }
  const registered = (name) => (name && Object.hasOwn(registry, name) ? registry[name][0] : undefined);

  function react(el) {
    const fiber = fiberOf(el);
    if (!fiber) return null;
    let source;
    let first;
    let own;
    for (let f = fiber, i = 0; f && i < 60; f = f.return, i++) {
      if (!source && f._debugSource?.fileName) {
        source = { file: f._debugSource.fileName, line: f._debugSource.lineNumber || undefined };
        if (f._debugSource.columnNumber) source.column = f._debugSource.columnNumber;
      }
      const name = fnName(f.type);
      if (name && !first) first = name;
      // The nearest component from the project's own code, skipping library and framework wrappers.
      if (name && !own && registered(name)) own = name;
      if (source && own) break;
    }
    if (!source && own) {
      const { file, line } = registered(own);
      source = { file, line };
    }
    return { component: own || first, source };
  }

  function vue(el) {
    for (let n = el; n; n = n.parentElement) {
      const inst = n.__vueParentComponent;
      if (inst) {
        const t = inst.type || {};
        const file = t.__file;
        const name =
          t.__name ||
          t.name ||
          (file
            ? file
                .split(/[\\/]/)
                .pop()
                .replace(/\.vue$/, '')
            : null);
        return { component: name || undefined, source: file ? { file } : undefined };
      }
      const vm = n.__vue__; // Vue 2
      if (vm) {
        const o = vm.$options || {};
        return { component: o.name || o._componentTag, source: o.__file ? { file: o.__file } : undefined };
      }
    }
    return null;
  }

  function svelte(el) {
    for (let n = el; n; n = n.parentElement) {
      const loc = n.__svelte_meta?.loc;
      if (loc?.file) {
        // Svelte 4 counts lines from 0 (its loc has `char`); Svelte 5 counts from 1.
        const line = 'char' in loc ? loc.line + 1 : loc.line;
        const source = { file: loc.file };
        if (line > 0) source.line = line;
        if (loc.column >= 0) source.column = loc.column + 1;
        return {
          component: loc.file
            .split(/[\\/]/)
            .pop()
            .replace(/\.svelte$/, ''),
          source,
        };
      }
    }
    return null;
  }

  function cssSelector(el) {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      if (n.id && document.querySelectorAll(`#${CSS.escape(n.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(n.id)}`);
        break;
      }
      let part = n.localName;
      const same = n.parentElement
        ? [...n.parentElement.children].filter((c) => c.localName === n.localName)
        : [];
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(n) + 1})`;
      parts.unshift(part);
      if (parts.length >= 6) break;
    }
    return parts.join(' > ');
  }

  function describe(el) {
    const target = { platform: 'web', selector: cssSelector(el) };
    const tagged = el.closest('[data-tapnote-source]');
    if (tagged) target.source = parseLoc(tagged.getAttribute('data-tapnote-source'));
    const found = react(el) || vue(el) || svelte(el);
    if (found?.component) target.component = found.component;
    if (!target.source && found?.source) target.source = found.source;
    if (!target.component) {
      const name = tagged?.getAttribute('data-tapnote-component');
      if (name) target.component = name;
    }
    return target;
  }

  /* ------------------------------------------------- screenshot of element */

  // Draws the element into an SVG <foreignObject> with its computed styles inlined, then onto a canvas.
  // Best effort: images from other origins taint the canvas, and then the note is sent without a picture.
  async function screenshot(el, viewport = false) {
    const rect = el.getBoundingClientRect();
    if (!viewport && (rect.width < 2 || rect.height < 2)) return undefined;
    const clone = el.cloneNode(true);
    const inline = (src, dst) => {
      const cs = getComputedStyle(src);
      let text = '';
      for (const prop of cs) text += `${prop}:${cs.getPropertyValue(prop)};`;
      dst.setAttribute('style', text);
      if (src instanceof HTMLInputElement || src instanceof HTMLTextAreaElement) {
        dst.removeAttribute('value');
        if (src instanceof HTMLTextAreaElement) dst.textContent = '';
      }
      const a = src.children;
      const b = dst.children;
      for (let i = 0; i < a.length && i < b.length; i++) inline(a[i], b[i]);
    };
    inline(el, clone);
    for (const s of clone.querySelectorAll('script,iframe,tapnote-overlay')) s.remove();
    clone.style.margin = '0';
    if (viewport) {
      clone.style.position = 'absolute';
      clone.style.left = `${rect.left}px`;
      clone.style.top = `${rect.top}px`;
    }
    const w = viewport ? innerWidth : Math.ceil(rect.width);
    const hgt = viewport ? innerHeight : Math.ceil(rect.height);
    const xml = new XMLSerializer().serializeToString(clone);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}"><foreignObject width="100%" height="100%">${xml}</foreignObject></svg>`;
    const img = new Image();
    img.decoding = 'sync';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
    const scale = Math.min(window.devicePixelRatio || 1, 2, (viewport ? 960 : 1600) / Math.max(w, hgt));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(hgt * scale));
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    if (viewport) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, hgt);
      ctx.fillStyle = getComputedStyle(document.documentElement).backgroundColor;
      ctx.fillRect(0, 0, w, hgt);
    }
    ctx.drawImage(img, 0, 0);
    let data = canvas.toDataURL('image/png');
    if (data.length > 3_000_000) data = canvas.toDataURL('image/jpeg', 0.85);
    return data.length > 5_000_000 ? undefined : data;
  }

  /* ----------------------------------------------------------------- UI */

  const host = h('tapnote-overlay', { style: 'all:initial' });
  const root = host.attachShadow({ mode: 'closed' });
  root.append(
    h(
      'style',
      {},
      `
:host{--bg:#0d0e11;--panel:#15171c;--panel2:#1b1e25;--panel3:#232733;--line2:#373d4b;--text:#e9ebef;--muted:#8e95a3;--dim:#626a79;--accent:#ffd24a;--ink:#1d1700;--red:#ff6b6b;
  --sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}
[hidden]{display:none!important}
.box{position:fixed;border:2px solid var(--accent);background:rgba(255,210,74,.08);border-radius:6px;pointer-events:none;z-index:2147483646;display:none}
.box.circle,.draw.circle{border-radius:50%}
.draw{position:fixed;border:2px dashed var(--accent);background:rgba(255,210,74,.12);border-radius:4px;pointer-events:none;z-index:2147483646;display:none}
.pickhint{position:fixed;left:50%;top:12px;transform:translateX(-50%);background:var(--panel);color:var(--muted);border:1px solid var(--line2);border-radius:10px;padding:7px 12px;font:12.5px var(--sans);z-index:2147483647;box-shadow:0 10px 30px rgba(0,0,0,.4);pointer-events:none;white-space:nowrap}
.pickhint b{color:var(--text);font-weight:600}
.box .tag{position:absolute;left:-2px;bottom:100%;margin-bottom:4px;background:var(--accent);color:var(--ink);font:700 11px var(--mono);padding:3px 7px;border-radius:5px;white-space:nowrap}
.pop{position:fixed;z-index:2147483647;width:484px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 16px);background:var(--panel);color:var(--text);border:1px solid var(--line2);border-radius:16px;box-shadow:0 16px 60px #0007;font:15px/1.45 var(--sans);display:none;color-scheme:dark}
.pop.on{display:flex;flex-direction:column}
.pop.on~.toast,.pop.on~.bubble{display:none}
.pop{transform-origin:top left}
.head{cursor:grab;touch-action:none;user-select:none}
.head:active{cursor:grabbing}
.err-msg{padding:0 16px 10px;overflow:auto;max-height:64px}
.thumb{max-width:70px;max-height:40px;object-fit:contain;border-radius:4px}
.body{overflow:auto;overscroll-behavior:contain;padding:0 16px 12px}
.head,.actions{padding:12px 16px;flex:none}
.scope{display:flex;gap:3px;background:var(--bg);padding:4px;border-radius:10px;margin-bottom:12px;flex-wrap:wrap}
.scope button{flex:1;cursor:pointer;padding:7px 4px;white-space:nowrap;background:none;border:0;color:var(--muted);font:600 13px var(--sans);border-radius:7px}
.scope button[aria-pressed=true]{background:var(--panel3);color:var(--accent);box-shadow:0 1px 4px #0005}
.fields{display:grid;gap:9px;margin:10px 0}
.fields label,.option{display:grid;gap:4px;font-size:13px;color:var(--text)}
.fields input,.fields select{min-width:0;width:100%;background:var(--panel2);color:var(--text);border:1px solid var(--line2);border-radius:8px;padding:9px;font:14px var(--sans)}
.fields select{width:96px}
.endpoint,.options{display:flex;align-items:center;gap:8px}
.options{flex-wrap:wrap;gap:8px 16px;margin-top:10px}
.option{display:flex;align-items:center;cursor:pointer}
.option input{accent-color:var(--accent);margin:0}
.pop :focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.actions{border-top:1px solid var(--line2);flex-wrap:wrap;justify-content:flex-end}
@media(max-width:420px){.actions .hint,.actions .ghost{display:none}.scope button{font-size:12px}.head,.actions{padding:9px 12px}.body{padding:0 12px 10px}}
.head{display:flex;align-items:center;gap:8px}
.comp{font:700 13px var(--mono);color:var(--accent);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.x{margin-left:auto;width:28px;height:28px;border-radius:7px;border:0;background:none;color:var(--muted);font-size:18px;cursor:pointer}
.x:hover{background:var(--panel3);color:var(--text)}
.src{color:var(--muted);margin:2px 0 10px;font:12px var(--mono);word-break:break-all}
textarea{display:block;width:100%;height:112px;min-height:70px;resize:vertical;background:var(--panel2);color:var(--text);border:1px solid var(--line2);border-radius:10px;padding:10px;outline:none;font:inherit}
textarea:focus{border-color:var(--accent)}
textarea.err{border-color:var(--red)}
.link{display:flex;align-items:center;gap:10px;margin:10px 0 12px;font-size:13px;color:var(--muted)}
.link select{flex:1;min-width:0;background:var(--panel2);color:var(--text);border:1px solid var(--line2);border-radius:8px;padding:6px 8px;font:inherit}
.actions{display:flex;align-items:center;gap:6px}
.hint{margin-right:auto;color:var(--dim);font-size:12px}
.kbd{font:600 11px var(--mono);border:1px solid var(--line2);border-bottom-width:2px;border-radius:5px;padding:1px 5px;color:var(--muted)}
.btn{height:34px;padding:0 12px;border-radius:8px;border:1px solid var(--line2);background:var(--panel2);color:var(--text);font:600 13px var(--sans);white-space:nowrap;cursor:pointer}
.btn:hover{border-color:var(--muted)}
.btn.primary{background:var(--accent);color:var(--ink);border-color:var(--accent)}
.btn.ghost{background:none;border-color:transparent;color:var(--muted)}
.btn:disabled{opacity:.6;cursor:default}
.err-msg{color:var(--red);font-size:12.5px;margin-top:8px}
.bubble{position:fixed;right:16px;bottom:16px;width:40px;height:40px;border-radius:50%;background:var(--accent);border:0;box-shadow:0 6px 18px rgba(0,0,0,.3);z-index:2147483645;cursor:pointer;display:grid;place-items:center;opacity:.85}
.bubble:hover,.bubble.on{opacity:1}
.bubble i{width:12px;height:12px;border-radius:3px;background:var(--ink)}
.bubble.on i{border-radius:50%}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--panel);color:var(--text);border:1px solid var(--line2);border-radius:10px;padding:9px 14px;font:13px var(--sans);z-index:2147483647;box-shadow:0 10px 30px rgba(0,0,0,.4)}
.toast b{color:var(--accent)}
`,
    ),
  );

  const box = h('div', { class: 'box' }, h('span', { class: 'tag' }));
  const comp = h('span', { class: 'comp' });
  const src = h('div', { class: 'src' });
  const text = h('textarea', {
    placeholder: 'What should happen here?',
    'aria-label': 'Note',
    maxlength: 4000,
  });
  const field = (placeholder) =>
    h('input', { type: 'text', placeholder, autocomplete: 'off', maxlength: 600 });
  const visual = field('E.g. stack the buttons below 480px');
  const behavior = field('E.g. disable Save while the request is pending');
  const endpoint = field('/api/orders');
  const method = h(
    'select',
    { 'aria-label': 'HTTP method' },
    ...['Any', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((v) => h('option', { value: v }, v)),
  );
  const data = field('E.g. orders table, unique order number per store');
  const rules = field('E.g. only managers can issue refunds');
  const verify = field('E.g. submitting twice creates one order');
  const frontend = h(
    'div',
    { class: 'fields' },
    h('label', {}, 'Layout & styling', visual),
    h('label', {}, 'Interaction & states', behavior),
  );
  const backend = h(
    'div',
    { class: 'fields' },
    h('label', { for: 'endpoint' }, 'API endpoint'),
    h('div', { class: 'endpoint' }, method, endpoint),
    h('label', {}, 'Data & constraints', data),
    h('label', {}, 'Validation & permissions', rules),
  );
  endpoint.id = 'endpoint';
  const tests = h('input', { type: 'checkbox' });
  const attach = h('input', { type: 'checkbox', checked: true });
  const attachment = h('label', { class: 'option' }, attach, 'Include screenshot');
  const thumb = h('img', { class: 'thumb', alt: 'Selected element' });
  attachment.append(thumb);
  let scope;
  const scopes = h(
    'div',
    { class: 'scope', role: 'group', 'aria-label': 'Change scope' },
    ...['General', 'Frontend', 'Backend', 'Full stack'].map((name) =>
      h('button', { type: 'button', onclick: () => choose(name) }, name),
    ),
  );
  function choose(name) {
    scope = name;
    for (const button of scopes.children)
      button.setAttribute('aria-pressed', String(button.textContent === scope));
    frontend.hidden = scope !== 'Frontend' && scope !== 'Full stack';
    backend.hidden = scope !== 'Backend' && scope !== 'Full stack';
    verify.parentElement.hidden = scope === 'General';
    text.placeholder = {
      General: 'What should happen here?',
      Frontend: 'What should this element look or feel like?',
      Backend: 'What should the server do for this action?',
      'Full stack': 'Describe the change from the UI through to the server.',
    }[scope];
  }
  const bodyPanel = h(
    'div',
    { class: 'body' },
    src,
    scopes,
    text,
    frontend,
    backend,
    h('label', { class: 'fields' }, 'Acceptance criteria', verify),
  );
  const linkSel = h('select', { 'aria-label': 'Connect to page' });
  const linkRow = h('label', { class: 'link' }, 'Connect to page ', linkSel);
  const errMsg = h('div', { class: 'err-msg', hidden: true });
  const btnNow = h('button', { class: 'btn', type: 'button', onclick: () => send('next') }, 'Send now');
  const btnQueue = h(
    'button',
    { class: 'btn primary', type: 'button', onclick: () => send('normal') },
    'Add to queue',
  );
  const pop = h(
    'div',
    { class: 'pop', role: 'dialog', 'aria-label': 'tapnote note' },
    h(
      'div',
      { class: 'head' },
      comp,
      h('button', { class: 'x', type: 'button', title: 'Cancel', onclick: close }, '×'),
    ),
    bodyPanel,
    errMsg,
    h(
      'div',
      { class: 'actions' },
      h(
        'span',
        { class: 'hint', title: 'Ctrl + Enter adds the note to the queue' },
        h('span', { class: 'kbd' }, 'Ctrl ↵'),
      ),
      h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'Cancel'),
      btnNow,
      btnQueue,
    ),
  );
  bodyPanel.append(
    linkRow,
    h(
      'div',
      { class: 'options' },
      h('label', { class: 'option' }, tests, 'Add regression tests'),
      attachment,
    ),
  );
  const bubble = h(
    'button',
    {
      class: 'bubble',
      type: 'button',
      title: 'tapnote: pick an element or drag a box around several (Alt+Shift+T)',
      onclick: () => setPicking(!picking),
    },
    h('i'),
  );
  const draw = h('div', { class: 'draw' });
  const pickHint = h(
    'div',
    { class: 'pickhint', hidden: true },
    h('b', {}, 'Click'),
    ' an element, or ',
    h('b', {}, 'drag'),
    ' a box around several (',
    h('b', {}, 'Shift'),
    ' for a circle)',
  );
  root.append(box, draw, pickHint, pop, bubble);

  let picking = false;
  let picked = null; // { el, target, shot }
  let flowPages = [];

  function label(target) {
    if (target.area) {
      const n = target.elements?.length ?? 0;
      return `${target.area.shape === 'circle' ? 'Circle' : 'Box'} · ${n} element${n === 1 ? '' : 's'}`;
    }
    return target.component || target.selector?.split(' > ').pop() || 'element';
  }

  function showBox(el, tag, shape) {
    box.classList.toggle('circle', shape === 'circle');
    const r = el.getBoundingClientRect();
    Object.assign(box.style, {
      display: 'block',
      left: `${r.left - 3}px`,
      top: `${r.top - 3}px`,
      width: `${r.width + 6}px`,
      height: `${r.height + 6}px`,
    });
    box.firstChild.textContent = tag;
  }

  function setPicking(on) {
    if (on) loadRegistry();
    picking = on;
    studioStatus();
    bubble.classList.toggle('on', on);
    document.documentElement.style.cursor = on ? 'crosshair' : '';
    pickHint.hidden = !on;
    if (!on) {
      drawing = null;
      draw.style.display = 'none';
    }
    if (!on && !picked) box.style.display = 'none';
  }

  function pageFor(path) {
    const match = (route) => {
      if (!route) return false;
      const re = new RegExp(
        `^${route.replace(/[.+*?^$()[\]{}|\\]/g, '\\$&').replace(/\/:[^/]+/g, '/[^/]+')}/?$`,
      );
      return re.test(path);
    };
    return flowPages.find((p) => match(p.route))?.id;
  }

  // Flutter paints many widgets on a single canvas. Ask its debug inspector
  // for logical-pixel bounds and the widget creation site at the pointer.
  function inspectPointer(event) {
    const hit = window.__tapnoteFlutterPick?.(event.clientX, event.clientY);
    if (!hit) return { el: event.target, target: describe(event.target) };
    const { left, top, width, height } = hit.rect;
    const rect = new DOMRect(left, top, width, height);
    return { el: { getBoundingClientRect: () => rect }, target: hit.target };
  }

  // Cuts a viewport-sized picture down to one rectangle, outlining a drawn shape when given.
  async function crop(url, rect, shape) {
    if (!url?.startsWith('data:image/')) return;
    const { left, top, width, height } = rect;
    const image = new Image();
    image.src = url;
    await image.decode();
    const sx = image.width / innerWidth,
      sy = image.height / innerHeight;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(image.width, Math.round(width * sx));
    canvas.height = Math.min(image.height, Math.round(height * sy));
    if (!canvas.width || !canvas.height) return;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, -left * sx, -top * sy);
    if (shape === 'circle') {
      ctx.strokeStyle = '#ffd24a';
      ctx.lineWidth = Math.max(2, 2 * sx);
      ctx.beginPath();
      ctx.ellipse(
        canvas.width / 2,
        canvas.height / 2,
        canvas.width / 2 - 2,
        canvas.height / 2 - 2,
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    }
    let data = canvas.toDataURL('image/png');
    if (data.length > 3_000_000) data = canvas.toDataURL('image/jpeg', 0.85);
    return data.length > 5_000_000 ? undefined : data;
  }
  const viewportShot = () =>
    window.__tapnoteFlutterPreview ? window.__tapnoteFlutterPreview() : screenshot(document.body, true);

  // Flutter renders to a canvas. Keep only the selected widget from its debug preview.
  async function captureTarget(el) {
    if (el instanceof Element) return screenshot(el);
    if (!window.__tapnoteFlutterPreview) return;
    return crop(await window.__tapnoteFlutterPreview(), el.getBoundingClientRect());
  }

  /* ------------------------------------------------- drawn box or circle */

  let drawing = null; // { id, x0, y0, x, y, shape, active } while dragging in pick mode
  let swallowUntil = 0; // the click that ends a drag must not reach the page
  const MAX_AREA_ELEMENTS = 20;

  function drawnRect(d) {
    const left = Math.min(d.x0, d.x),
      top = Math.min(d.y0, d.y);
    return new DOMRect(left, top, Math.abs(d.x - d.x0), Math.abs(d.y - d.y0));
  }

  // Whether a rectangle lies inside the drawn shape (a few pixels of slack for borders).
  function within(r, area, shape) {
    const slack = 4;
    if (
      r.left < area.left - slack ||
      r.top < area.top - slack ||
      r.right > area.right + slack ||
      r.bottom > area.bottom + slack
    )
      return false;
    if (shape !== 'circle') return true;
    const rx = area.width / 2 + slack,
      ry = area.height / 2 + slack;
    const cx = area.left + area.width / 2,
      cy = area.top + area.height / 2;
    const inEllipse = (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
    // The element's centre and at least half its corners must fall inside the circle.
    const corners = [
      [r.left, r.top],
      [r.right, r.top],
      [r.left, r.bottom],
      [r.right, r.bottom],
    ].filter(([x, y]) => inEllipse(x, y)).length;
    return inEllipse(r.left + r.width / 2, r.top + r.height / 2) && corners >= 2;
  }
  const overlaps = (r, area) =>
    r.right > area.left && r.left < area.right && r.bottom > area.top && r.top < area.bottom;

  // The outermost page elements that sit inside the shape: a drawn box around a card and a
  // button gives the card and the button, not every span inside them.
  function domElementsIn(area, shape) {
    const found = [];
    const walk = (parent) => {
      for (const el of parent.children) {
        if (found.length >= MAX_AREA_ELEMENTS) return;
        if (el === host || el.localName === 'script' || el.localName === 'style') continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) {
          walk(el); // display: contents, or an empty wrapper with visible children
          continue;
        }
        if (!overlaps(r, area)) continue;
        if (within(r, area, shape)) {
          const style = getComputedStyle(el);
          if (style.visibility !== 'hidden' && style.opacity !== '0') found.push(el);
        } else walk(el);
      }
    };
    if (document.body) walk(document.body);
    return found;
  }

  function commonAncestor(els) {
    let anc = els[0];
    while (anc && !els.every((el) => anc.contains(el))) anc = anc.parentElement;
    return anc || document.body;
  }

  const brief = (t) => {
    const out = {};
    if (t.component) out.component = t.component;
    if (t.source) out.source = t.source;
    if (t.selector) out.selector = t.selector;
    return out;
  };
  function unique(targets) {
    const seen = new Set();
    return targets.filter((t) => {
      const key = t.source
        ? `${t.component}|${t.source.file}:${t.source.line}:${t.source.column}`
        : t.selector || t.component;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // Flutter has no DOM to walk: ask the inspector at a grid of points inside the shape.
  function flutterElementsIn(area, shape) {
    const hits = [];
    const steps = 8;
    for (let i = 0; i < steps; i++)
      for (let j = 0; j < steps; j++) {
        const x = area.left + ((i + 0.5) * area.width) / steps;
        const y = area.top + ((j + 0.5) * area.height) / steps;
        if (!within(new DOMRect(x, y, 0, 0), area, shape)) continue;
        const hit = window.__tapnoteFlutterPick(x, y);
        if (!hit?.target) continue;
        const { left, top, width, height } = hit.rect;
        if (within(new DOMRect(left, top, width, height), area, shape)) hits.push(hit.target);
      }
    if (!hits.length) {
      const hit = window.__tapnoteFlutterPick(area.left + area.width / 2, area.top + area.height / 2);
      if (hit?.target) hits.push(hit.target);
    }
    return hits;
  }

  function openArea(rect, shape) {
    const area = { shape, x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    const el = { getBoundingClientRect: () => rect };
    let target;
    if (window.__tapnoteFlutterPick) {
      const hits = unique(flutterElementsIn(rect, shape)).slice(0, MAX_AREA_ELEMENTS);
      target = { platform: hits[0]?.platform || 'flutter', area, elements: hits.map(brief) };
    } else {
      let els = domElementsIn(rect, shape);
      if (!els.length) {
        // Drawn inside one element: the note is about that element's part of the page.
        const inner = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        if (inner && inner !== host) els = [inner];
      }
      const anc = commonAncestor(els.length ? els : [document.body]);
      target = { ...describe(anc), area };
      target.elements = unique(els.map(describe)).map(brief);
    }
    compose(el, target, async () => crop(await viewportShot(), rect, shape), shape);
  }

  function open(event) {
    const { el, target } = inspectPointer(event);
    compose(el, target, () => captureTarget(el));
  }

  async function compose(el, target, capture, shape) {
    setPicking(false);
    moved = null;
    const path = here();
    picked = { el, target, shot: undefined, path, shape };
    studioStatus();
    attachment.hidden = true;
    attach.checked = el instanceof Element || !!target.area;
    tests.checked = false;
    for (const input of [visual, behavior, endpoint, data, rules, verify]) input.value = '';
    method.value = 'Any';
    choose('General');
    // Take the picture before the overlay covers anything.
    capture()
      .then((shot) => {
        if (picked?.el === el && shot) {
          picked.shot = shot;
          thumb.src = shot;
          attachment.hidden = false;
        }
      })
      .catch(() => {});
    showBox(el, label(target), shape);
    comp.textContent = label(target);
    const s = target.source;
    src.textContent = target.area
      ? (target.elements || [])
          .map((e) => e.component || e.selector?.split(' > ').pop())
          .filter(Boolean)
          .join(', ') || 'Nothing recognised inside the shape; the screenshot shows it.'
      : s
        ? `${s.file}${s.line ? `:${s.line}` : ''}`
        : target.selector;
    errMsg.hidden = true;
    text.classList.remove('err');
    text.value = '';
    linkRow.hidden = true;
    pop.classList.add('on');
    bodyPanel.scrollTop = 0;
    place(el);
    text.focus();
    try {
      flowPages = (await api('/api/flow')).flow?.pages ?? [];
    } catch {
      flowPages = [];
    }
    if (picked?.el !== el) return;
    const page = pageFor(path);
    if (page) target.page = page;
    linkSel.replaceChildren(
      h('option', { value: '' }, '—'),
      ...flowPages.filter((p) => p.id !== page).map((p) => h('option', { value: p.id }, p.name || p.id)),
    );
    linkRow.hidden = flowPages.length === 0;
  }

  let panelScale = 1,
    moved = null,
    dragStart;
  const handle = pop.querySelector('.head');
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    const rect = pop.getBoundingClientRect();
    dragStart = { id: e.pointerId, x: e.clientX - rect.left, y: e.clientY - rect.top };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!picked || dragStart?.id !== e.pointerId) return;
    moved = { x: e.clientX - dragStart.x, y: e.clientY - dragStart.y };
    place(picked.el);
  });
  handle.addEventListener('lostpointercapture', () => {
    dragStart = null;
  });
  function place(el) {
    const r = el.getBoundingClientRect();
    // Compensate for the dashboard's fit-to-stage transform without resizing the app.
    const zoom = Math.max(1, Math.min(1 / panelScale, (innerWidth - 16) / 300, (innerHeight - 16) / 320));
    pop.style.transform = `scale(${zoom})`;
    pop.style.maxWidth = `${(innerWidth - 16) / zoom}px`;
    pop.style.maxHeight = `${(innerHeight - 16) / zoom}px`;
    const { width: pw, height: ph } = pop.getBoundingClientRect();
    let left = Math.min(Math.max(8, r.left), window.innerWidth - pw - 8);
    let top = r.bottom + 10;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 10);
    if (r.right + pw + 18 <= innerWidth || r.left >= pw + 18) {
      left = r.right + pw + 18 <= innerWidth ? r.right + 10 : r.left - pw - 10;
      top = r.top - 24;
    }
    top = Math.max(8, Math.min(moved?.y ?? top, innerHeight - ph - 8));
    left = Math.min(moved?.x ?? left, innerWidth - pw - 8);
    if (left < 8) left = 8;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function close() {
    picked = null;
    studioStatus();
    pop.classList.remove('on');
    box.style.display = 'none';
  }

  function toast(node) {
    const t = h('div', { class: 'toast', role: 'status' }, node);
    root.append(t);
    setTimeout(() => t.remove(), 2600);
  }

  async function send(priority) {
    if (!picked || btnQueue.disabled) return;
    const value = text.value.trim();
    if (!value) {
      text.classList.add('err');
      text.focus();
      return;
    }
    const parts = [value];
    if (scope !== 'General') parts.push('', `Scope: ${scope}`, `Page: ${picked.path}`);
    const detail = (label, input) => {
      if (input.value.trim()) parts.push(`${label}: ${input.value.trim()}`);
    };
    if (!frontend.hidden) {
      detail('Layout and styling', visual);
      detail('Interaction and states', behavior);
    }
    if (!backend.hidden) {
      if (endpoint.value.trim() || method.value !== 'Any')
        parts.push(
          'API: ' +
            [method.value === 'Any' ? '' : method.value, endpoint.value.trim()].filter(Boolean).join(' '),
        );
      detail('Data and constraints', data);
      detail('Validation and permissions', rules);
    }
    if (scope !== 'General') detail('Acceptance criteria', verify);
    if (tests.checked) parts.push('Add and run regression tests for this change.');
    const noteText = parts.join('\n');
    if (noteText.length > 4000) {
      errMsg.textContent = `Shorten the note and details by ${noteText.length - 4000} characters.`;
      errMsg.hidden = false;
      return;
    }
    btnNow.disabled = btnQueue.disabled = true;
    errMsg.hidden = true;
    try {
      // Where the element was, so the dashboard can open the same page to check the result.
      const url = location.pathname + location.search + (location.hash.startsWith('#/') ? location.hash : '');
      const viewport = {
        width: Math.min(4000, Math.max(200, Math.round(innerWidth))),
        height: Math.min(4000, Math.max(200, Math.round(innerHeight))),
      };
      const target = { ...picked.target, viewport };
      if (trail.length) target.steps = trail.slice();
      if (url.startsWith('/') && !url.startsWith('//') && url.length <= 2048) target.url = url;
      const body = { text: noteText, target, priority };
      if (linkSel.value && !linkRow.hidden) body.linkTo = linkSel.value;
      if (picked.shot && attach.checked) body.screenshot = picked.shot;
      const { note } = await api('/api/notes', { method: 'POST', body: JSON.stringify(body) });
      close();
      toast(
        h(
          'span',
          {},
          'Note ',
          h('b', {}, `#${note.id}`),
          priority === 'next' ? ' is next in the queue' : ' added to the queue',
        ),
      );
    } catch (error) {
      errMsg.textContent = error.message;
      errMsg.hidden = false;
    } finally {
      btnNow.disabled = btnQueue.disabled = false;
    }
  }

  /* ------------------------------------------------------------- events */

  const ours = (e) => e.composedPath().includes(host);

  document.addEventListener(
    'contextmenu',
    (e) => {
      if ((!e.altKey && !studioOrigin) || ours(e)) return;
      e.preventDefault();
      e.stopPropagation();
      open(e);
    },
    true,
  );
  document.addEventListener(
    'mousemove',
    (e) => {
      if (!picking || drawing?.active || ours(e) || !(e.target instanceof Element)) return;
      const { el, target } = inspectPointer(e);
      showBox(el, label(target));
    },
    true,
  );
  for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
    document.addEventListener(
      type,
      (e) => {
        if ((picking || Date.now() < swallowUntil) && !ours(e)) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true,
    );
  }
  // Press and drag while picking draws a box; Shift makes it a circle.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!picking || ours(e) || e.button !== 0) return;
      drawing = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, active: false };
    },
    true,
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      if (!picking || !drawing || e.pointerId !== drawing.id) return;
      drawing.x = e.clientX;
      drawing.y = e.clientY;
      drawing.shape = e.shiftKey ? 'circle' : 'box';
      if (!drawing.active && Math.hypot(drawing.x - drawing.x0, drawing.y - drawing.y0) < 8) return;
      drawing.active = true;
      e.preventDefault();
      box.style.display = 'none';
      const r = drawnRect(drawing);
      draw.classList.toggle('circle', drawing.shape === 'circle');
      Object.assign(draw.style, {
        display: 'block',
        left: `${r.left}px`,
        top: `${r.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
    },
    true,
  );
  const endDraw = (e) => {
    if (!drawing || e.pointerId !== drawing.id) return;
    const d = drawing;
    drawing = null;
    draw.style.display = 'none';
    if (!d.active || e.type === 'pointercancel') return;
    swallowUntil = Date.now() + 400;
    const r = drawnRect(d);
    if (r.width >= 8 && r.height >= 8) openArea(r, d.shape);
  };
  document.addEventListener('pointerup', endDraw, true);
  document.addEventListener('pointercancel', endDraw, true);
  document.addEventListener(
    'click',
    (e) => {
      if (Date.now() < swallowUntil && !ours(e)) {
        swallowUntil = 0;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!picking || ours(e)) return;
      e.preventDefault();
      e.stopPropagation();
      open(e);
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey && e.shiftKey && e.code === 'KeyT') {
        e.preventDefault();
        setPicking(!picking);
      } else if (e.key === 'Escape' && (picking || picked)) {
        setPicking(false);
        close();
      }
    },
    true,
  );
  pop.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send('normal');
    }
  });
  text.addEventListener('input', () => text.classList.remove('err'));
  const follow = () => {
    if (!picked) return;
    showBox(picked.el, label(picked.target), picked.shape);
    place(picked.el);
  };
  window.addEventListener('resize', follow);
  new ResizeObserver(follow).observe(pop);
  window.addEventListener('scroll', follow, true);

  /* ------------------------------------------- record links while navigating */

  // Each page change is sent to the daemon, which adds the link between the two pages of flow.json
  // (when recording is on in the Flow tab). Back and forward with the browser buttons are skipped.
  const here = () =>
    window.__tapnoteFlutterPath?.() ||
    (location.hash.startsWith('#/') ? location.hash.slice(1).split('?')[0] : location.pathname);
  let lastPath = here();
  const scanning =
    window.parent !== window && new URLSearchParams(location.search).get('tapnote-flow-scan') === '1';
  // The dashboard's hidden frame that photographs a done note's element again.
  const proofing =
    window.parent !== window && new URLSearchParams(location.search).get('tapnote-proof') === '1';
  const offscreen = scanning || proofing;
  let lastTap = null; // { label, time } of the last click in the page

  const CLICKABLE =
    'a,button,summary,[role=button],[role=link],[role=tab],[role=menuitem],input[type=submit],input[type=button]';
  function tapLabel(el) {
    const hit = el.closest(CLICKABLE) || el;
    const words = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const text =
      words(hit.getAttribute('aria-label')) || words(hit.textContent) || words(hit.value) || words(hit.title);
    if (text && text.length <= 40) return `tap ${text}`;
    const target = describe(hit);
    return target.component ? `tap ${target.component}` : undefined;
  }
  function rememberTap(e) {
    if (picking || ours(e) || !(e.target instanceof Element) || e.button !== 0) return;
    const hit = e.target.closest(CLICKABLE) || e.target;
    const flutter = window.__tapnoteFlutterPick?.(e.clientX, e.clientY);
    const rect = flutter?.rect || hit.getBoundingClientRect();
    const center = rect.width * rect.height < innerWidth * innerHeight * 0.5;
    const unit = (n) => Math.min(1, Math.max(0, n));
    const anchor = {
      x: unit((center ? rect.left + rect.width / 2 : e.clientX) / innerWidth),
      y: unit((center ? rect.top + rect.height / 2 : e.clientY) / innerHeight),
    };
    const label = flutter?.label || flutter?.target?.component;
    lastTap = { label: label ? `tap ${label}` : tapLabel(hit), anchor, time: Date.now() };
    if (studioOrigin && recordingPreviews && !window.__tapnoteFlutterPreview) capturePage();
  }
  window.addEventListener('pointerdown', rememberTap, true);
  // Clicks on the current page (a menu, a tab, a dialog), so the check after the agent's work can
  // reach the same element again. A page change starts a new trail. Flutter draws on a canvas: skipped.
  let trail = [];
  window.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted || picking || picked || offscreen || ours(e) || !(e.target instanceof Element)) return;
      if (window.__tapnoteFlutterPick) return;
      const hit = e.target.closest(CLICKABLE) || e.target;
      const selector = cssSelector(hit);
      if (!selector || selector.length > 500) return;
      const label = tapLabel(hit);
      trail.push(label && label.length <= 80 ? { selector, label } : { selector });
      if (trail.length > 10) trail.shift();
    },
    true,
  );
  window.addEventListener(
    'click',
    (e) => {
      if (!e.detail) rememberTap(e);
    },
    true,
  );

  async function report(from, to, trigger, anchor) {
    if (offscreen) return;
    try {
      const res = await api('/api/flow/visit', {
        method: 'POST',
        body: JSON.stringify({ from, to, trigger, anchor }),
      });
      if (!res.change || res.change === 'anchored') return;
      toast(
        h(
          'span',
          {},
          res.change === 'added' ? 'Recorded a new link: ' : 'Link built: ',
          h('b', {}, `${res.names?.[0] ?? res.from} → ${res.names?.[1] ?? res.to}`),
        ),
      );
    } catch (error) {
      console.debug('[tapnote] could not record the page change:', error.message);
    }
  }

  function pageChanged(byBrowser) {
    studioStatus();
    const path = here();
    if (path === lastPath) return;
    const from = lastPath;
    lastPath = path;
    trail = [];
    scheduleCapture();
    const tap = lastTap && Date.now() - lastTap.time < 3000 ? lastTap : null;
    lastTap = null;
    // popstate without a click in the page is the browser's back or forward button, not an app link.
    if (byBrowser && !tap) return;
    report(from, path, tap?.label, tap?.anchor);
  }
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      queueMicrotask(() => pageChanged(false));
      return result;
    };
  }
  window.addEventListener('popstate', () => pageChanged(true));
  window.addEventListener('hashchange', () => pageChanged(true));
  window.addEventListener('tapnote:flutter-route', () => pageChanged(false));

  // A full page load (a plain link or a form) starts a new copy of this script: hand over the last page.
  const HANDOVER = 'tapnote-last-page';
  if (!offscreen)
    window.addEventListener('pagehide', () => {
      const tap = lastTap && Date.now() - lastTap.time < 3000 ? lastTap.label : undefined;
      try {
        sessionStorage.setItem(
          HANDOVER,
          JSON.stringify({ path: lastPath, tap, anchor: lastTap?.anchor, time: Date.now() }),
        );
      } catch {}
    });
  try {
    const before = !offscreen && JSON.parse(sessionStorage.getItem(HANDOVER) || 'null');
    if (!offscreen) sessionStorage.removeItem(HANDOVER);
    if (before && Date.now() - before.time < 10000 && before.path !== lastPath && before.tap)
      report(before.path, lastPath, before.tap, before.anchor);
  } catch {}

  const mount = () => document.body.append(host);
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
  // A framed app answers only its own daemon dashboard. Never send its token in a message.
  let studioOrigin;
  let recordingPreviews = false,
    captureTimer;
  async function capturePage() {
    if (!studioOrigin || !recordingPreviews || picking || picked || document.hidden) return;
    const path = here();
    try {
      const image = window.__tapnoteFlutterPreview
        ? await window.__tapnoteFlutterPreview()
        : await screenshot(document.body, true);
      if (recordingPreviews && image && image.length <= 2000000)
        window.parent.postMessage({ type: 'tapnote:preview', path, image }, studioOrigin);
    } catch (error) {
      console.debug('[tapnote] Preview unavailable', error.message);
    }
  }
  function scheduleCapture() {
    clearTimeout(captureTimer);
    captureTimer = setTimeout(capturePage, 700);
  }
  window.addEventListener('resize', scheduleCapture);
  window.addEventListener('scroll', scheduleCapture, true);
  function studioStatus() {
    if (studioOrigin)
      window.parent.postMessage(
        {
          type: 'tapnote:status',
          composing: !!picked,
          picking,
          path: here(),
          href: location.pathname + location.search + (location.hash.startsWith('#/') ? location.hash : ''),
        },
        studioOrigin,
      );
  }

  // Inspect only the handler already bound to the element. No clicks, evaluation or
  // handler source leave the frame. Reject branches and unrelated calls.
  function handlerRoute(node) {
    const props = Object.keys(node).find((key) => key.startsWith('__reactProps$'));
    const vue = Object.getOwnPropertySymbols(node).find((key) => key.description === '_vei');
    const click =
      (props && node[props]?.onClick) ??
      fiberOf(node)?.memoizedProps?.onClick ??
      (vue && node[vue]?.onClick?.value) ??
      node.onclick;
    if (typeof click !== 'function') return;
    const text = Function.prototype.toString.call(click).trim();
    if (text.length > 4096) return;
    const body = text
      .replace(
        /^(?:async\s+)?(?:function(?:\s+[\w$]+)?\s*\([^()]*\)|(?:\([^()]*\)|[\w$]+)\s*=>|[\w$]+\s*\([^()]*\))\s*/,
        '',
      )
      .replace(/^\{([\s\S]*)\}$/, '$1')
      .trim()
      .replace(/^(?:return\s+)?(?:await\s+)?/, '');
    const match =
      /^(?:(?:(?:this\.)?\$?router|Router|history)\.(?:push|replace)|navigate|(?:window\.)?location\.(?:assign|replace))\s*\(\s*(['"`])([^'"`\\]+)\1\s*\)\s*;?$/.exec(
        body,
      ) ??
      /^(?:window\.)?location(?:\.href)?\s*=\s*(['"`])([^'"`\\]+)\1\s*;?$/.exec(body) ??
      /^(?:window\.)?history\.(?:pushState|replaceState)\(\s*(?:null|\{\})\s*,\s*['"]{2}\s*,\s*(['"`])([^'"`\\]+)\1\s*\)\s*;?$/.exec(
        body,
      );
    if (!match) return;
    let path = match[2].split(/[?#]/)[0];
    if (match[1] === '`') path = path.replace(/\/\$\{[\w$.]+\}(?=\/|$)/g, '/:value');
    if (path.length > 512 || !/^\/(?!\/)(?:[\w./-]|:value)*$/.test(path) || /\/\.\.?(?:\/|$)/.test(path))
      return;
    return path;
  }
  let scanRequest;
  async function scanPage(event) {
    const { id, route } = event.data;
    if (typeof id !== 'string' || id === scanRequest) return;
    const reply = (result) =>
      window.parent.postMessage({ type: 'tapnote:scan-result', id, ...result }, event.origin);
    if (route == null) return reply({ web: true });
    // Next.js can canonicalize a page to its trailing-slash form.
    const matches = () => here().replace(/\/$/, '') === route.replace(/\/$/, '');
    if (typeof route !== 'string' || !matches()) return;
    scanRequest = id;
    await new Promise((resolve) => setTimeout(resolve, event.data.expanded ? 150 : 600));
    if (!matches()) return reply({ error: 'Redirected' });
    // Measure and photograph the same viewport, including controls below the fold.
    const height = Math.min(
      3600,
      Math.ceil(
        Math.max(document.documentElement.scrollHeight, document.body.getBoundingClientRect().bottom),
      ),
    );
    if (!event.data.finalSize && height > innerHeight) return reply({ height, viewport: innerHeight });
    const links = [];
    for (const node of document.querySelectorAll(
      'a[href],[data-tapnote-to],button,[role="button"],[onclick],input[type=button],[tabindex],div,span,li,article',
    )) {
      if (node.matches(':disabled,[aria-disabled="true"]')) continue;
      const explicit = node.getAttribute('data-tapnote-to') || node.getAttribute('href');
      let target = explicit;
      if (!target) {
        try {
          target = handlerRoute(node);
        } catch {
          continue;
        }
      }
      if (!target || !URL.canParse(target, document.baseURI) || node.hasAttribute('download')) continue;
      const url = new URL(target, document.baseURI);
      const r = node.getBoundingClientRect(),
        x = (r.left + r.width / 2) / innerWidth,
        y = (r.top + r.height / 2) / innerHeight;
      if (
        url.origin !== location.origin ||
        !r.width ||
        !r.height ||
        x < 0 ||
        x > 1 ||
        y < 0 ||
        y > 1 ||
        !node.contains(document.elementFromPoint(x * innerWidth, y * innerHeight))
      )
        continue;
      if (explicit && (url.pathname.length > 512 || !/^\/(?!\/)[\w/.-]*$/.test(url.pathname))) continue;
      const label = (node.getAttribute('aria-label') || node.textContent || url.pathname).trim().slice(0, 80);
      links.push({
        label: label || url.pathname.slice(0, 80),
        route: url.pathname,
        inferred: !explicit,
        anchor: { x, y },
        shared: !!node.closest('nav, body > header, [role="banner"]'),
      });
      if (links.length === 100) break;
    }
    try {
      reply({ image: await screenshot(document.body, true), links });
    } catch {
      reply({ error: 'Capture failed' });
    }
  }
  // Finds the picked element again after the agent changed the code: by selector when it still
  // belongs to the same source line, else by the source location.
  function findAgain(target) {
    const sameFile = (a, b) => {
      const x = a.replace(/\\/g, '/'),
        y = b.replace(/\\/g, '/');
      return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
    };
    const tagged = (el) => {
      const loc = parseLoc(el.closest('[data-tapnote-source]')?.getAttribute('data-tapnote-source'));
      return loc && target.source && sameFile(loc.file, target.source.file) ? loc : undefined;
    };
    let bySelector;
    try {
      bySelector = target.selector && document.querySelector(target.selector);
    } catch {}
    if (bySelector && (!target.source || tagged(bySelector))) return bySelector;
    if (!target.source) return;
    const inFile = [...document.querySelectorAll('[data-tapnote-source]')].filter((el) => tagged(el));
    return (
      inFile.find((el) => tagged(el).line === target.source.line) ||
      (inFile.length === 1 ? inFile[0] : undefined)
    );
  }
  // Repeats the developer's clicks on the page (opening a menu or a dialog) before looking for the element.
  async function replay(steps) {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let done = 0;
    for (const step of Array.isArray(steps) ? steps.slice(0, 10) : []) {
      if (!step || typeof step.selector !== 'string') break;
      let el = null;
      for (let tries = 0; !el && tries < 6; tries++) {
        try {
          el = document.querySelector(step.selector);
        } catch {}
        if (!el && step.label)
          el = [...document.querySelectorAll(CLICKABLE)].find((c) => tapLabel(c) === step.label) || null;
        if (!el) await wait(250);
      }
      if (!el) break;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      done++;
      await wait(500);
    }
    scrollTo(0, 0);
    return done;
  }
  let proofStarted = false;
  async function proofPage(event) {
    const { id, target } = event.data;
    if (typeof id !== 'string' || !target || typeof target !== 'object') return;
    const reply = (result) =>
      window.parent.postMessage({ type: 'tapnote:proof-result', id, ...result }, event.origin);
    // Give the page time to render data and settle animations.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    try {
      const steps = Array.isArray(target.steps) ? target.steps.length : 0;
      const replayed = steps ? await replay(target.steps) : 0;
      const result = (r) => reply(steps ? { ...r, steps, replayed } : r);
      if (target.area) {
        const { x, y, width, height, shape } = target.area;
        scrollTo(0, 0);
        const image = await crop(await viewportShot(), { left: x, top: y, width, height }, shape);
        return result({ image, found: !!image });
      }
      const el = findAgain(target);
      if (!el) return result({ image: await viewportShot(), found: false });
      el.scrollIntoView({ block: 'center', inline: 'center' });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const image = await screenshot(el);
      result(image ? { image, found: true } : { image: await viewportShot(), found: false });
    } catch {
      reply({ error: 'Capture failed' });
    }
  }

  if (window.parent !== window) {
    window.addEventListener('message', (event) => {
      if (event.source !== window.parent) return;
      if (
        !['127.0.0.1', 'localhost', '[::1]'].some(
          (host) => event.origin === `http://${host}:${new URL(API).port}`,
        )
      )
        return;
      if (scanning && event.data?.type === 'tapnote:scan') {
        scanPage(event);
        return;
      }
      if (proofing && event.data?.type === 'tapnote:proof') {
        if (!proofStarted) proofPage(event);
        proofStarted = true;
        return;
      }
      if (event.data?.type === 'tapnote:ping') {
        studioOrigin = event.origin;
        const scale = event.data.scale;
        if (Number.isFinite(scale) && scale > 0 && scale <= 1 && scale !== panelScale) {
          panelScale = scale;
          follow();
        }
        if (!recordingPreviews && event.data.previews) scheduleCapture();
        recordingPreviews = !!event.data.previews;
        studioStatus();
      } else if (event.origin === studioOrigin && event.data?.type === 'tapnote:pick') {
        if (picked) close();
        setPicking(!picking);
      }
    });
  }
  loadRegistry();
  console.info('[tapnote] ready: Alt + right-click any element to leave a note.');
})();

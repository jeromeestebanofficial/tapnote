// The dashboard owns the token and the shared queue. Previews never receive that token here.
window.createLiveStudio = ({ api, act, toast, frame, annotate, preview, launch, redesign }) => {
  const $ = (id) => document.getElementById(id);
  const post = (route, data = {}) => api('POST', `/api/studio/${route}`, data);
  const web = $('liveWeb'),
    address = $('webAddress'),
    screen = $('androidScreen');
  const serial = $('androidSerial'),
    display = $('phoneDisplay');
  // A running daemon can serve a cached dashboard shell alongside updated Studio assets.
  const closeButton = Object.assign(document.createElement('button'), {
    type: 'button',
    id: 'closeWeb',
    className: 'btn sm',
    title: 'Unload the web preview',
    textContent: 'Close',
    hidden: true,
  });
  $('reloadWeb').after(closeButton);
  let active = false,
    pane = 'web',
    size = $('expandWeb') ? 'browser' : 'desktop',
    origins = [];
  let composing = false;
  let current,
    opened = 0,
    heard = 0,
    timer,
    checking = false;
  let generation = 0,
    sharing = false,
    mode = 'annotate',
    drag,
    poll,
    inputBusy = false;
  function status(id, text, state = '') {
    const node = $(id);
    if (node.textContent !== text) node.textContent = text;
    node.dataset.state = state;
  }
  function select(group, key, value) {
    for (const b of $(group).querySelectorAll('button'))
      b.setAttribute('aria-pressed', String(b.dataset[key] === value));
  }
  function hint() {
    const webHelp = 'Right-click an element or use Pick element to annotate.';
    const phoneHelp =
      mode === 'annotate'
        ? 'Drag a box on Android to attach a crop.'
        : 'Control is on. Taps and swipes go to the device.';
    $('studioHint').textContent = [pane !== 'android' && webHelp, pane !== 'web' && phoneHelp]
      .filter(Boolean)
      .join(' ');
  }

  // Build the toolbar before loading the frame so a cached dashboard shell works too.
  const zoomBar = document.createElement('div');
  zoomBar.id = 'webZoom';
  zoomBar.className = 'segments';
  zoomBar.setAttribute('role', 'group');
  zoomBar.setAttribute('aria-label', 'Project zoom');
  function zoomButton(id, label, title, onclick) {
    const button = Object.assign(document.createElement('button'), {
      type: 'button',
      id,
      textContent: label,
      title,
      onclick,
    });
    button.setAttribute('aria-label', title);
    zoomBar.append(button);
    return button;
  }
  const minus = zoomButton('webZoomOut', '−', 'Zoom out', () => stepZoom(-1));
  const reset = zoomButton('webZoomReset', '100%', 'Reset zoom to fit', () => setZoom(undefined));
  const plus = zoomButton('webZoomIn', '+', 'Zoom in', () => stepZoom(1));
  $('sizes').after(zoomBar);
  const surface = document.createElement('div');
  surface.id = 'webSurface';
  web.before(surface);
  surface.append(web);
  surface.hidden = zoomBar.hidden = true;
  const levels = [10, 15, 20, 25, 33, 40, 50, 60, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
  let manualZoom;
  let previewScale = 1;
  function nextZoom(direction) {
    const percent = Math.round(previewScale * 100);
    return direction > 0
      ? levels.find((n) => n > percent)
      : levels.findLast((n) => n < percent && (size !== 'browser' || n >= 50));
  }
  function stepZoom(direction) {
    const next = nextZoom(direction);
    if (next !== undefined) setZoom(next);
  }
  function setZoom(percent) {
    manualZoom = percent;
    resizePreview();
  }
  function resizePreview() {
    const area = $('webStage');
    if (!web.hidden && area.clientWidth && area.clientHeight) {
      // Measure the stage before scrollbars. Browser zoom reflows the layout, while
      // device presets keep the same CSS viewport and scroll when magnified.
      area.classList.toggle('pannable', size !== 'browser' && manualZoom !== undefined);
      const width = area.clientWidth,
        height = area.clientHeight;
      const [baseW, baseH] = {
        browser: [width, height],
        desktop: [1440, 900],
        tablet: [768, 1024],
        mobile: [390, 844],
      }[size];
      const fit =
        size === 'browser' ? 1 : Math.max(0.01, Math.min((width - 24) / baseW, (height - 24) / baseH, 1));
      const scale = manualZoom === undefined ? fit : manualZoom / 100;
      const w = size === 'browser' ? Math.ceil(width / scale) : baseW;
      const h = size === 'browser' ? Math.ceil(height / scale) : baseH;
      surface.style.width = size === 'browser' ? '100%' : `${w * scale}px`;
      surface.style.height = size === 'browser' ? '100%' : `${h * scale}px`;
      Object.assign(web.style, {
        width: `${w}px`,
        height: `${h}px`,
        transform: `scale(${scale})`,
      });
      reset.textContent = `${Math.round(scale * 100)}%`;
      $('webScale').textContent = `${w} × ${h} · ${reset.textContent}`;
      if (previewScale !== scale) {
        previewScale = scale;
        message('tapnote:ping');
      }
      minus.disabled = nextZoom(-1) === undefined;
      plus.disabled = nextZoom(1) === undefined;
    }
    const phone = $('phoneStage');
    if (!display.hidden && phone.clientWidth) {
      const scale = Math.max(
        0.01,
        Math.min((phone.clientWidth - 32) / screen.width, (phone.clientHeight - 32) / screen.height),
      );
      display.style.width = `${screen.width * scale}px`;
      display.style.height = `${screen.height * scale}px`;
    }
  }
  const observer = new ResizeObserver(resizePreview);
  observer.observe($('webStage'));
  observer.observe($('phoneStage'));
  function showQueue(show) {
    if (!$('toggleQueue')) return;
    $('liveQueue').hidden = !show;
    $('toggleQueue').setAttribute('aria-expanded', String(show));
    $('toggleQueue').textContent = show ? 'Hide queue' : 'Show queue';
    $('liveView').classList.toggle('wide', !show);
  }
  function expand(on) {
    if (!$('expandWeb')) return;
    $('liveView').classList.toggle('expanded', on);
    $('expandWeb').textContent = on ? 'Exit full window' : 'Full window';
    $('expandWeb').setAttribute('aria-pressed', String(on));
  }
  if ($('toggleQueue')) {
    showQueue(localStorage.getItem('tapnote-show-queue') === 'true');
    $('toggleQueue').onclick = () => {
      const show = $('liveQueue').hidden;
      showQueue(show);
      localStorage.setItem('tapnote-show-queue', String(show));
    };
    $('expandWeb').onclick = () => expand(!$('liveView').classList.contains('expanded'));
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') expand(false);
    });
  }
  for (const b of $('sizes').children)
    b.onclick = () => {
      size = b.dataset.size;
      select('sizes', 'size', size);
      setZoom(undefined);
    };

  let livePath = '';
  function disconnected(text, state) {
    livePath = '';
    if ($('designWeb')) $('designWeb').disabled = true;
    $('pickWeb').disabled = true;
    $('pickWeb').setAttribute('aria-pressed', 'false');
    $('pickWeb').textContent = 'Pick element';
    status('webStatus', text, state);
  }
  let memoryKey,
    restored = false;
  function remember(url) {
    if (!memoryKey) return;
    const safe = new URL(url);
    // Avoid replaying authentication callbacks and credentials after a restart.
    for (const key of [...safe.searchParams.keys()])
      if (/token|secret|password|authorization|^code$|api.?key|signature/i.test(key))
        safe.searchParams.delete(key);
    safe.hash = safe.hash.startsWith('#/') ? safe.hash.split('?')[0] : '';
    localStorage.setItem(memoryKey, safe.href);
  }
  function forget() {
    if (memoryKey) localStorage.removeItem(memoryKey);
    closeWeb();
  }
  function closeWeb() {
    composing = false;
    clearInterval(timer);
    current = undefined;
    web.hidden = true;
    surface.hidden = zoomBar.hidden = true;
    $('webStage').classList.remove('pannable');
    web.removeAttribute('src');
    $('webIntro').hidden = false;
    $('reloadWeb').disabled = true;
    closeButton.hidden = true;
    $('webScale').textContent = '';
    disconnected('Not connected', '');
  }
  async function refreshOrigins() {
    const result = await post('origins');
    origins = result.origins;
    $('appOrigins').replaceChildren(...origins.map((origin) => new Option(origin, origin)));
    if (!address.value && origins.length) address.value = origins[0];
    $('webGuide').textContent = origins.length
      ? 'Choose a dev server and press Open. The tapnote web overlay enables picking and route recording.'
      : 'Start your dev server with @tapnote/web or add its origin to allowedOrigins in .tapnote/config.json. Reload the dashboard after adding an origin.';
    if (current && !origins.includes(current.origin)) {
      forget();
      disconnected('Origin no longer allowed', 'error');
    }
  }
  function message(type) {
    if (current && !web.hidden)
      web.contentWindow?.postMessage(
        {
          type,
          scale: Math.min(1, previewScale),
          previews:
            active &&
            pane !== 'android' &&
            !document.hidden &&
            $('liveRecord').getAttribute('aria-checked') === 'true',
        },
        current.origin,
      );
  }
  async function openWeb(raw = address.value.trim()) {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
    await refreshOrigins();
    if (!active || pane === 'android') return;
    if (url.username || url.password || !origins.includes(url.origin)) {
      throw new Error(
        'Choose an origin in allowedOrigins and reload the dashboard after adding new origins.',
      );
    }
    current = url;
    remember(url);
    opened = Date.now();
    heard = 0;
    disconnected('Connecting to overlay…', 'wait');
    address.value = url.href;
    $('webIntro').hidden = true;
    web.hidden = false;
    surface.hidden = zoomBar.hidden = false;
    $('reloadWeb').disabled = false;
    closeButton.hidden = false;
    web.src = url.href;
    clearInterval(timer);
    timer = setInterval(heartbeat, 1500);
    resizePreview();
  }
  $('addressBar').onsubmit = act(async (e) => {
    e.preventDefault();
    await openWeb();
  });
  $('reloadWeb').onclick = act(() => openWeb(current?.href));
  closeButton.onclick = forget;
  $('refreshOrigins').onclick = act(refreshOrigins);
  $('pickWeb').onclick = () => message('tapnote:pick');
  if ($('designWeb')) $('designWeb').onclick = () => redesign({ path: livePath, platform: 'web' });
  if ($('designAndroid')) $('designAndroid').onclick = () => redesign({ platform: 'android' });
  web.onload = () => {
    composing = false;
    if (current) disconnected('Connecting to overlay…', 'wait');
    message('tapnote:ping');
  };
  window.addEventListener('message', (e) => {
    if (
      !active ||
      pane === 'android' ||
      document.hidden ||
      !current ||
      e.source !== web.contentWindow ||
      e.origin !== current.origin ||
      web.hidden
    )
      return;
    if (e.data?.type === 'tapnote:preview') {
      if (typeof e.data.image === 'string' && e.data.image.length <= 2000000)
        preview({ path: e.data.path, image: e.data.image, origin: current.origin });
      return;
    }
    if (e.data?.type !== 'tapnote:status') return;
    composing = e.data.composing === true;
    if (typeof e.data.href === 'string' && e.data.href.startsWith('/') && e.data.href.length <= 4096) {
      const next = new URL(current.origin + e.data.href);
      if (next.origin === current.origin && next.href !== current.href) {
        if (address.value === current.href) address.value = next.href;
        current = next;
        remember(next);
      }
    }
    heard = Date.now();
    const path = typeof e.data.path === 'string' ? e.data.path.slice(0, 512) : '';
    livePath = path.split(/[?#]/)[0];
    if ($('designWeb')) $('designWeb').disabled = composing || e.data.picking === true || !livePath;
    status('webStatus', `Connected · ${path}`, 'on');
    $('pickWeb').disabled = composing;
    $('pickWeb').textContent = e.data.picking ? 'Cancel pick' : 'Pick element';
    $('pickWeb').setAttribute('aria-pressed', String(Boolean(e.data.picking)));
  });
  async function heartbeat() {
    if (!current || checking) return;
    checking = true;
    try {
      await refreshOrigins();
      if (!current || !active || pane === 'android' || document.hidden) return;
      const elapsed = Date.now() - (heard || opened);
      if (!heard && current.origin === flutterOrigin && elapsed > 4000 && elapsed < 60000)
        disconnected('Loading Flutter and waiting for the picker…', 'wait');
      else if (!heard && current.origin === nextOrigin && elapsed > 4000)
        disconnected(
          nextExisting
            ? 'Existing Next.js instrumentation kept. Check the Tapnote integration in your client hook.'
            : 'Waiting for the Next.js picker. Check script permissions and client instrumentation support.',
          'wait',
        );
      else if (elapsed > 4000)
        disconnected('No overlay response. Check the dev server, framing policy and @tapnote/web.', 'error');
      message('tapnote:ping');
    } catch {
      disconnected('Daemon unavailable', 'error');
    } finally {
      checking = false;
    }
  }

  function cancelDrag() {
    drag = undefined;
    $('deviceBox').hidden = true;
  }
  function setMode(value) {
    cancelDrag();
    mode = value;
    select('androidModes', 'mode', value);
    screen.classList.toggle('control', value === 'control');
    $('androidBack').disabled = value !== 'control' || display.hidden;
    hint();
  }
  function stop(error) {
    generation++;
    sharing = false;
    clearTimeout(poll);
    display.hidden = true;
    $('androidModes').querySelector('[data-mode=control]').disabled = true;
    screen.width = screen.height = 0;
    if ($('designAndroid')) $('designAndroid').disabled = true;
    $('deviceSize').textContent = '';
    $('androidIntro').hidden = false;
    $('startAndroid').textContent = 'Start';
    $('startAndroid').disabled = !serial.value;
    $('androidGuide').textContent =
      error ||
      'Choose an authorized emulator or USB device. Start shares its whole screen until you stop or leave this view.';
    status('androidStatus', error ? 'Disconnected' : 'Not sharing', error ? 'error' : '');
    setMode('annotate');
  }
  async function scan() {
    const last = serial.value;
    stop();
    const id = generation;
    serial.replaceChildren(new Option('Looking for devices…', ''));
    $('startAndroid').disabled = true;
    try {
      const { devices } = await post('android');
      if (id !== generation) return;
      serial.replaceChildren(
        ...devices.map((d) => {
          const option = new Option(
            `${d.name} · ${d.serial}${d.state === 'device' ? '' : ` (${d.state})`}`,
            d.serial,
          );
          option.disabled = d.state !== 'device';
          return option;
        }),
      );
      const ready = devices.filter((d) => d.state === 'device');
      serial.value = ready.find((d) => d.serial === last)?.serial || ready[0]?.serial || '';
      if (!ready.length) {
        serial.prepend(new Option('No ready devices', ''));
        serial.value = '';
        stop('Start an emulator or connect a phone and authorize USB debugging, then refresh.');
      } else {
        $('startAndroid').disabled = false;
        status('androidStatus', `Ready · ${ready.length} available`, 'wait');
      }
    } catch (e) {
      if (id !== generation) return;
      serial.replaceChildren(new Option('ADB unavailable', ''));
      stop(e.message);
    }
  }
  serial.onchange = () => stop();
  $('findAndroid').onclick = $('scanAndroid').onclick = scan;
  function start() {
    const id = ++generation;
    const device = serial.value;
    sharing = true;
    $('startAndroid').textContent = 'Stop';
    status('androidStatus', 'Connecting…', 'wait');
    async function tick() {
      if (id !== generation) return;
      if (!drag && !document.hidden && !$('cropDialog').open) {
        try {
          const image = await frame(device);
          try {
            if (id !== generation) return;
            if (!drag) {
              screen.width = image.width;
              screen.height = image.height;
              screen.getContext('2d').drawImage(image, 0, 0);
              $('androidIntro').hidden = true;
              display.hidden = false;
              $('androidModes').querySelector('[data-mode=control]').disabled = false;
              $('deviceSize').textContent = `${image.width} × ${image.height}`;
              $('androidBack').disabled = mode !== 'control';
              if ($('designAndroid')) $('designAndroid').disabled = false;
              status('androidStatus', `Live · ${device}`, 'on');
              resizePreview();
            }
          } finally {
            image.close();
          }
        } catch (e) {
          if (id === generation) stop(e.message);
          return;
        }
      }
      poll = setTimeout(tick, 450);
    }
    tick();
  }
  $('startAndroid').onclick = () => (sharing ? stop() : start());
  for (const b of $('androidModes').children) b.onclick = () => setMode(b.dataset.mode);
  async function input(action) {
    if (!sharing || inputBusy || mode !== 'control' || display.hidden) return;
    inputBusy = true;
    try {
      await post('input', { serial: serial.value, ...action });
    } catch (e) {
      toast(e.message, true);
    } finally {
      inputBusy = false;
    }
  }
  $('androidBack').onclick = () => input({ type: 'back' });
  function point(e) {
    const r = screen.getBoundingClientRect();
    const px = (n, total) => Math.max(0, Math.min(total - 1, Math.floor(n * total)));
    return {
      x: px((e.clientX - r.left) / r.width, screen.width),
      y: px((e.clientY - r.top) / r.height, screen.height),
    };
  }
  function rect(end) {
    return {
      x: Math.min(drag.x, end.x),
      y: Math.min(drag.y, end.y),
      w: Math.abs(drag.x - end.x) + 1,
      h: Math.abs(drag.y - end.y) + 1,
    };
  }
  screen.onpointerdown = (e) => {
    if (!sharing || !e.isPrimary || e.button !== 0) return;
    screen.setPointerCapture(e.pointerId);
    drag = { ...point(e), id: e.pointerId };
  };
  screen.onpointermove = (e) => {
    if (drag?.id !== e.pointerId || mode !== 'annotate') return;
    const { x, y, w, h } = rect(point(e));
    const box = $('deviceBox');
    box.hidden = false;
    Object.assign(box.style, {
      left: `${(x / screen.width) * 100}%`,
      top: `${(y / screen.height) * 100}%`,
      width: `${(w / screen.width) * 100}%`,
      height: `${(h / screen.height) * 100}%`,
    });
  };
  screen.onpointercancel = cancelDrag;
  screen.onpointerup = act(async (e) => {
    if (drag?.id !== e.pointerId) return;
    const { x, y } = drag,
      end = point(e),
      region = rect(end);
    cancelDrag();
    const tap = region.w < 12 && region.h < 12;
    if (mode === 'control') {
      await input(tap ? { type: 'tap', x, y } : { type: 'swipe', x, y, endX: end.x, endY: end.y });
    } else {
      showQueue(true);
      await annotate(screen, tap ? { x: 0, y: 0, w: screen.width, h: screen.height } : region);
    }
  });
  function layout(value) {
    pane = value;
    if ($('projectRun')) $('projectRun').hidden = value === 'android';
    select('liveSources', 'pane', value);
    $('previews').dataset.pane = value;
    $('webPane').hidden = value === 'android';
    $('androidPane').hidden = value === 'web';
    if (value === 'web') stop();
    syncVisibility();
    hint();
    resizePreview();
  }
  for (const b of $('liveSources').children) b.onclick = () => layout(b.dataset.pane);
  // Switching views only hides the frame. Keep checking the allowed origins while it is mounted.
  function syncVisibility() {
    if (!current) return;
    if (active && pane !== 'android' && !document.hidden) {
      opened = Date.now();
      heard = 0;
      heartbeat();
    } else message('tapnote:ping');
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && sharing) stop();
    syncVisibility();
  });
  let revision,
    nextOrigin,
    nextExisting,
    flutterOrigin,
    pendingRun = launch,
    projectTimer,
    sequence = 0;
  async function syncProject(action) {
    if (!$('runProject')) return refreshOrigins();
    const ticket = ++sequence;
    clearTimeout(projectTimer);
    let project;
    try {
      project = await post('project', action ? { action } : {});
    } catch (error) {
      if (active && ticket === sequence) {
        status('projectState', 'Reconnecting…', 'wait');
        projectTimer = setTimeout(() => syncProject().catch(() => {}), 3000);
      }
      throw error;
    }
    if (ticket !== sequence) return;
    memoryKey = `tapnote-live-url:${project.key}`;
    const { state, managed, origin, kind, error } = project;
    flutterOrigin = kind === 'Flutter' ? origin : undefined;
    nextOrigin = project.nextPicker ? origin : undefined;
    nextExisting = project.nextPicker === 'existing';
    if ($('runProject')) {
      $('runProject').disabled = managed || state === 'starting';
      $('stopProject').hidden = !managed;
      $('stopProject').disabled = state === 'stopping';
      $('autoRefresh').checked = project.auto;
      $('autoRefresh').disabled = state === 'external';
      const label = {
        idle: 'Flutter · Vite · Next.js',
        starting: 'Starting…',
        building: 'Rebuilding…',
        ready:
          project.nextPicker === 'automatic'
            ? 'Running · Picker installed'
            : project.nextPicker === 'existing'
              ? 'Running · Existing instrumentation kept'
              : 'Running',
        stopping: 'Stopping…',
        external: 'Already running externally · Use its own reload controls',
      };
      status(
        'projectState',
        error || [state !== 'idle' && kind, label[state]].filter(Boolean).join(' · '),
        error ? 'error' : state === 'ready' ? 'on' : '',
      );
    }
    if (active && (managed || state === 'starting' || state === 'stopping'))
      projectTimer = setTimeout(() => syncProject().catch(() => {}), 1400);
    if (action === 'start') pendingRun = true;
    if (action === 'stop' || state === 'error') pendingRun = false;
    if (action === 'stop' && current?.origin === origin) closeWeb();
    if (!active || pane === 'android') return;
    if (state === 'starting') {
      pendingRun = true;
      return;
    }
    const launch = pendingRun && ['ready', 'external'].includes(state);
    const changed =
      revision !== undefined &&
      project.revision !== revision &&
      state === 'ready' &&
      project.auto &&
      current?.origin === origin;
    if (changed && composing) {
      status('projectState', 'Refresh after note closes', 'wait');
      return;
    }
    revision = project.revision;
    if (!launch && !changed && restored) {
      if (!current && !action && !managed) await refreshOrigins();
      return;
    }
    pendingRun = false;
    await refreshOrigins();
    if (!active || ticket !== sequence) return;
    restored = true;
    if (changed && current) return openWeb(current.href);
    const saved = localStorage.getItem(memoryKey);
    let url;
    if (saved)
      try {
        url = new URL(saved);
      } catch {}
    if (launch && url?.origin !== origin) return openWeb(origin);
    if (current && !launch) return;
    if (!url || !origins.includes(url.origin) || url.username || url.password) {
      localStorage.removeItem(memoryKey);
      return;
    }
    await openWeb(saved);
  }
  if ($('runProject')) {
    $('runProject').onclick = act(() => syncProject('start'));
    $('stopProject').onclick = act(() => syncProject('stop'));
    $('autoRefresh').onchange = act((e) => syncProject(e.target.checked ? 'enable' : 'disable'));
  }
  window.addEventListener('pagehide', () => stop());
  return {
    closeWeb,
    setActive(value) {
      active = value;
      if (!active) {
        expand(false);
        clearTimeout(projectTimer);
        stop();
        syncVisibility();
        // Older dashboard shells hide the app after calling setActive(false) on sign-out.
        queueMicrotask(() => {
          if (current && $('app').hidden) closeWeb();
        });
        return;
      }
      layout(pane);
      act(() => syncProject())();
    },
  };
};

// Page redesign is an ordinary note, so every queue consumer receives the same brief.
window.createRedesign = ({ pages, preview, submit }) => {
  const $ = (id) => document.getElementById(id);
  const dialog = $('redesign'),
    form = $('designForm'),
    select = $('designPage');
  const styles = [
    [
      'Fresh take',
      'Find a new direction that fits the product and improves its main task.',
      '#ffce45',
      '#272938',
      '#fff5de',
    ],
    [
      'Minimal',
      'Simplify the composition with generous space, crisp type and restrained color.',
      '#eceeea',
      '#222e2d',
      '#96b6ab',
    ],
    [
      'Editorial',
      'Use expressive headlines, asymmetric sections and a clear reading rhythm.',
      '#f5e8d5',
      '#ab3e2c',
      '#412622',
    ],
    [
      'Bold',
      'Emphasize the key action with strong contrast, confident scale and a vivid accent.',
      '#b8a5ff',
      '#242040',
      '#e0ff83',
    ],
    [
      'Compact',
      'Optimize for frequent tasks with aligned values, tight grouping and legible controls.',
      '#152944',
      '#65c7d8',
      '#c5dbff',
    ],
    [
      'Warm',
      'Use inviting typography, tactile surfaces and a soft palette with clear focus states.',
      '#f99c77',
      '#763f43',
      '#fff0c4',
    ],
  ];
  let choices,
    platform,
    image,
    busy = false,
    revision = 0;
  for (const [i, [name, description, ...colors]] of styles.entries()) {
    const label = document.createElement('label');
    label.title = description;
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'direction';
    radio.value = String(i);
    radio.defaultChecked = i === 0;
    const palette = document.createElement('span');
    for (const color of colors) {
      const dot = document.createElement('i');
      dot.style.backgroundColor = color;
      palette.append(dot);
    }
    label.append(radio, palette, name);
    $('designStyles').append(label);
  }
  const choice = () => choices.get(select.value);
  function prompt() {
    const entry = choice();
    if (!entry) return '';
    const [name, description, ...palette] = styles[Number(form.elements.direction.value)];
    const brief = $('designBrief').value.trim();
    return [
      `Redesign page · ${entry.label}`,
      `${name} — ${description}`,
      name !== 'Fresh take' &&
        `Palette inspiration: ${palette.join(', ')}. Adapt to brand and contrast requirements.`,
      brief && `Preferences: ${brief}`,
      window.redesignSkill,
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  form.oninput = () => {
    $('designPrompt').textContent = prompt();
  };
  select.onchange = async () => {
    const request = ++revision;
    image = undefined;
    $('designInclude').checked = false;
    $('designAttach').hidden = true;
    $('designImage').removeAttribute('src');
    $('designError').textContent = '';
    $('designSend').disabled = !choice();
    form.oninput();
    const page = choice()?.page;
    if (!page) return;
    try {
      const saved = await preview(page.id);
      if (request !== revision || !saved.image) return;
      image = saved.image;
      $('designImage').src = image;
      $('designAttach').hidden = false;
    } catch {
      /* Saved previews are optional. */
    }
  };
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  $('designCancel').onclick = () => dialog.close();
  dialog.onclose = () => {
    revision++;
    image = undefined;
    $('designImage').removeAttribute('src');
    form.reset();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (busy || !choice()) return;
    const { page } = choice();
    const text = prompt();
    const controls = Array.from(form.elements);
    try {
      if (
        page &&
        !pages().some(
          (p) =>
            p.id === page.id && p.route === page.route && p.source === page.source && p.status !== 'planned',
        )
      )
        throw Error('This page changed. Reopen Redesign page to refresh the target.');
      if (text.length > 4000) throw Error('Shorten your preferences to fit the note.');
      busy = true;
      for (const control of controls) control.disabled = true;
      await submit(page, text, platform, $('designInclude').checked ? image : undefined);
      dialog.close();
    } catch (error) {
      $('designError').textContent = error.message;
    } finally {
      busy = false;
      for (const control of controls) control.disabled = false;
    }
  };
  return ({ path, id, platform: source }) => {
    if (dialog.open || busy) return;
    platform = source;
    form.reset();
    const available = pages().filter((p) => p.status !== 'planned');
    const matched = path
      ? scanPageForPath(
          available.filter((p) => p.route),
          path,
        )
      : undefined;
    const selected = matched?.id ?? id;
    choices = new Map();
    select.replaceChildren(new Option('Choose a page', ''));
    function add(key, label, page) {
      choices.set(key, { label, page });
      select.add(new Option(label, key));
    }
    if (path && !matched) add('@live', `${path} (current page)`);
    for (const page of available)
      add(page.id, page.route ? `${page.name} · ${page.route}` : page.name, structuredClone(page));
    select.value = selected ?? (path ? '@live' : available.length === 1 ? available[0].id : '');
    select.onchange();
    if (!choices.size)
      $('designError').textContent = 'Scan routes in Flow or open a connected web page first.';
    dialog.showModal();
  };
};

function safeScanPath(path) {
  return (
    typeof path === 'string' &&
    path.length <= 512 &&
    /^\/(?!\/)[\w./-]*$/.test(path) &&
    !/(?:^|\/)(?:\.\.?|logout|sign-out|signout|delete|unsubscribe|callback)(?:\/|$)/i.test(path)
  );
}

// Mirror pageForPath's specificity so /orders/new is never a sample for /orders/:id.
function scanPageForPath(pages, path) {
  const parts = path.toLowerCase().split('/').filter(Boolean);
  let best,
    score = -1;
  for (const page of pages) {
    const pattern = page.route.toLowerCase().split('/').filter(Boolean);
    let rank = 0,
      i = 0;
    for (const segment of pattern) {
      if (segment.startsWith(':') && segment.endsWith('*')) {
        i = parts.length;
        break;
      }
      if (i === parts.length || (!segment.startsWith(':') && segment !== parts[i])) {
        i = -1;
        break;
      }
      rank += segment.startsWith(':') ? 1 : 10;
      i++;
    }
    if (i === parts.length && rank > score) {
      best = page;
      score = rank;
    }
  }
  return best;
}

// Use an isolated frame, never drive the interactive Live App or click its controls.
window.scanFlow = async ({ origin, post, save, signal, progress }) => {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.inert = true;
  frame.referrerPolicy = 'no-referrer';
  frame.style.cssText =
    'position:fixed;left:0;top:0;width:1440px;height:900px;border:none;pointer-events:none;opacity:0.001;z-index:-1';
  function load(path) {
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new Error('Invalid preview route');
    url.searchParams.set('tapnote-flow-scan', '1');
    frame.style.height = '900px';
    frame.src = url.href;
  }
  function request(route, timeout = 8000, resize = 0) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const send = () =>
        frame.contentWindow?.postMessage(
          { type: 'tapnote:scan', id, route, expanded: resize > 0, finalSize: resize >= 3 },
          origin,
        );
      function cleanup() {
        clearTimeout(timer);
        clearInterval(retry);
        window.removeEventListener('message', receive);
        signal.removeEventListener('abort', cancel);
      }
      function cancel() {
        cleanup();
        reject(signal.reason);
      }
      function receive(e) {
        if (
          e.origin !== origin ||
          e.source !== frame.contentWindow ||
          e.data?.type !== 'tapnote:scan-result' ||
          e.data.id !== id
        )
          return;
        cleanup();
        resolve(e.data);
      }
      window.addEventListener('message', receive);
      signal.addEventListener('abort', cancel);
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Preview timed out. Check the local app and scan bridge.'));
      }, timeout);
      const retry = setInterval(send, 350);
      send();
    });
  }
  const captures = [],
    missed = [];
  try {
    progress(`Connecting to ${origin}…`);
    load('/');
    document.body.append(frame);
    const hello = await request(undefined, 40000);
    const routes = hello.web ? [] : hello.routes;
    if (!Array.isArray(routes) || routes.length > 250) throw new Error('Invalid scan route list');
    const result = await post('scan-map', { origin, routes, captures: [] });
    const routed = result.flow.pages.filter((p) => p.route);
    const pages = routed.filter((p) => p.status !== 'planned');
    // Prefer rendered links. Only consult static samples if a route is still missing.
    const scheduled = new Map();
    for (const page of pages) {
      if (!hello.web || !page.route.includes(':')) scheduled.set(page, page.route);
    }
    const queue = [...scheduled.keys()];
    const schedule = (path) => {
      if (!safeScanPath(path)) return;
      const target = scanPageForPath(routed, path);
      if (!target || target.status === 'planned' || scheduled.has(target)) return;
      scheduled.set(target, path);
      queue.push(target);
    };
    let checkedSource = false;
    for (let i = 0; i < pages.length; i++) {
      if (i === queue.length && hello.web && !checkedSource) {
        signal.throwIfAborted();
        checkedSource = true;
        progress('Finding dynamic routes in project code…');
        const { samples } = await post('scan-samples', { origin });
        for (const sample of samples) schedule(sample);
      }
      const page = queue[i];
      if (!page) break;
      const path = scheduled.get(page);
      signal.throwIfAborted();
      progress(`Capturing ${captures.length + missed.length + 1} of ${pages.length} · ${page.name}`);
      if (!(await post('origins')).origins.includes(origin))
        throw new Error('Preview origin no longer allowed');
      if (hello.web) {
        if (!safeScanPath(path)) {
          missed.push(page.route);
          continue;
        }
        load(path);
      } else if (!routes.includes(path)) {
        missed.push(path);
        continue;
      }
      try {
        let data = await request(path, hello.web ? 20000 : 8000);
        // Resizing can change the layout again. Bound retries for viewport-relative content.
        for (let resize = 1; hello.web && resize <= 3 && Number.isInteger(data.height); resize++) {
          // A scaled embedded document can see fewer CSS pixels than its parent allocated.
          const current = frame.clientHeight;
          const viewport = Number.isInteger(data.viewport) && data.viewport > 0 ? data.viewport : current;
          const height = Math.min(3600, Math.ceil(current * (data.height / viewport)));
          if (height < current || data.height > 3600) break;
          frame.style.height = `${height}px`;
          if (height === 3600 || height === current) resize = 3;
          data = await request(path, 8000, resize);
        }
        signal.throwIfAborted();
        if (!data.image || !Array.isArray(data.links) || data.error) throw new Error('No image');
        if (
          typeof data.image !== 'string' ||
          !/^data:image\/(png|jpeg|webp);base64,/.test(data.image) ||
          data.image.length > 2000000
        )
          throw new Error('Invalid preview');
        const image = new Image();
        image.src = data.image;
        await image.decode();
        signal.throwIfAborted();
        await save({ id: page.id, image: data.image, origin });
        captures.push({ route: page.route, links: data.links, widgets: data.widgets });
        if (hello.web) {
          for (const link of data.links) schedule(link?.route);
        }
      } catch (_error) {
        signal.throwIfAborted();
        missed.push(page.route);
      }
    }
    for (const page of pages) if (!scheduled.has(page)) missed.push(page.route);
    signal.throwIfAborted();
    const { wired, inferred } = await post('scan-map', { origin, routes: [], captures });
    return { count: captures.length, total: pages.length, missed, wired, inferred };
  } finally {
    frame.remove();
  }
};

// Before and after: open the note's page in a hidden frame of the same size and photograph the element
// again. Never drives the interactive Live App.
window.captureProof = ({ origin, target, timeout = 30000 }) => {
  const url = new URL(target.url, origin);
  if (url.origin !== origin) return Promise.reject(new Error('Invalid page address'));
  url.searchParams.set('tapnote-proof', '1');
  const size = (n, fallback) => (Number.isInteger(n) ? Math.min(2560, Math.max(320, n)) : fallback);
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.inert = true;
  frame.referrerPolicy = 'no-referrer';
  frame.style.cssText = `position:fixed;left:0;top:0;width:${size(target.viewport?.width, 1440)}px;height:${size(
    target.viewport?.height,
    900,
  )}px;border:none;pointer-events:none;opacity:0.001;z-index:-1`;
  const id = crypto.randomUUID();
  const wanted = {
    selector: target.selector,
    source: target.source,
    area: target.area,
    steps: Array.isArray(target.steps) ? target.steps.slice(0, 10) : undefined,
  };
  return new Promise((resolve, reject) => {
    const send = () =>
      frame.contentWindow?.postMessage({ type: 'tapnote:proof', id, target: wanted }, origin);
    function cleanup() {
      clearTimeout(timer);
      clearInterval(retry);
      window.removeEventListener('message', receive);
      frame.remove();
    }
    function receive(e) {
      if (e.origin !== origin || e.source !== frame.contentWindow) return;
      if (e.data?.type !== 'tapnote:proof-result' || e.data.id !== id) return;
      cleanup();
      const { image, found, error, steps, replayed } = e.data;
      if (error) return reject(new Error(error));
      const valid =
        typeof image === 'string' &&
        /^data:image\/(png|jpeg|webp);base64,/.test(image) &&
        image.length < 5000000;
      const result = { image: valid ? image : undefined, found: found === true };
      // How many of the developer's clicks on the page could be repeated before the picture.
      if (Number.isInteger(steps) && Number.isInteger(replayed)) Object.assign(result, { steps, replayed });
      resolve(result);
    }
    window.addEventListener('message', receive);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('The page did not answer. Is the dev server running?'));
    }, timeout);
    const retry = setInterval(send, 400);
    frame.src = url.href;
    document.body.append(frame);
  });
};

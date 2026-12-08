#!/usr/bin/env node
/**
 * Capture real plugin UI states for the promo image set.
 *
 * Uses the same zero-dependency CDP approach as tools/ui-check.js:
 *   - headless Chrome/Edge
 *   - tools/demo-services.js injected before app.js
 *   - 1024x585 CSS viewport, device scale factor 2
 *
 * Output:
 *   docs/promo/shots/<state>.png   (2048x1170 @2x)
 *   docs/promo/shots.json          (state -> screenshot + control rects)
 *
 * Run: node tools/promo-shots.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'docs', 'promo', 'shots');
const SHOTS_JSON = path.join(ROOT, 'docs', 'promo', 'shots.json');

const VIEW = { width: 1024, height: 585 };
const DPR = 2;
const CONFIG_KEY = 'dirnav:demo:config';
const DEMO_SRC = fs.readFileSync(path.join(ROOT, 'tools', 'demo-services.js'), 'utf8');
const APP_URL = 'file:///' + path.join(ROOT, 'app.html').replace(/\\/g, '/');

const BASE_CONFIG = {
  _id: 'dirnav:config',
  anchors: [
    { id: 'a-work', name: 'Work', path: 'C:\\Users\\you\\Work', color: '#0067c0', pinned: true, lastVisited: 1732700000000 },
    { id: 'a-docs', name: '文档', path: 'C:\\Users\\you\\Documents', color: '#d83b3b', pinned: false, lastVisited: 1732690000000 },
    { id: 'a-downloads', name: '下载', path: 'C:\\Users\\you\\Downloads', color: '#2e9e5b', pinned: false, lastVisited: 1732680000000 },
    { id: 'a-shots', name: '截图', path: 'C:\\Users\\you\\Pictures\\Screenshots', color: '#e08a1e', pinned: false, lastVisited: 1732670000000 },
    { id: 'a-assets', name: '素材库', path: 'D:\\素材库', color: '#7c5cd6', pinned: false, lastVisited: 1732660000000 },
  ],
  settings: {
    showFiles: true,
    showHidden: false,
    colWidth: 274,
    lastPath: 'C:\\Users\\you\\Work',
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {}
  }
  throw new Error('Chrome/Edge not found. Set CHROME_PATH.');
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = (e) => reject(new Error('WebSocket error: ' + (e.message || 'unknown')));
    });
    this.ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result);
        return;
      }
      const list = this.handlers.get(msg.method);
      if (list) list.forEach((fn) => fn(msg.params));
    };
  }

  async send(method, params = {}) {
    await this.ready;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  close() {
    try {
      this.ws.close();
    } catch (_) {}
  }
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dirnav-promo-'));
  const child = spawn(chrome, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--allow-file-access-from-files',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--force-device-scale-factor=1',
    '--window-size=1024,585',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let exited = false;
  child.on('exit', () => { exited = true; });

  const portFile = path.join(profile, 'DevToolsActivePort');
  let port = 0;
  const startedAt = Date.now();
  while (Date.now() - startedAt < 15000) {
    if (exited) throw new Error('Chrome exited before DevTools became available.');
    try {
      const raw = fs.readFileSync(portFile, 'utf8').split(/\r?\n/);
      port = parseInt(raw[0], 10);
      if (port) break;
    } catch (_) {}
    await sleep(120);
  }
  if (!port) throw new Error('Timed out waiting for DevToolsActivePort.');

  const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`);
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('No page target found.');

  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const evaluate = async (expression) => {
    const res = await cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      const ex = res.exceptionDetails;
      const desc = ex.exception && (ex.exception.description || ex.exception.value);
      throw new Error('Page evaluate failed: ' + (desc || ex.text));
    }
    return res.result.value;
  };

  const waitFor = async (expression, timeout = 9000) => {
    const t0 = Date.now();
    let lastErr = null;
    while (Date.now() - t0 < timeout) {
      try {
        const value = await evaluate(expression);
        if (value) return value;
      } catch (err) {
        lastErr = err;
      }
      await sleep(120);
    }
    throw new Error('Timed out waiting for: ' + expression + (lastErr ? ' (' + lastErr.message + ')' : ''));
  };

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEW.width,
    height: VIEW.height,
    deviceScaleFactor: DPR,
    mobile: false,
  });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: DEMO_SRC });
  await cdp.send('Page.navigate', { url: APP_URL });

  const ready = async () => {
    await waitFor("document.readyState === 'complete' && document.querySelectorAll('.bm-item').length >= 5");
    await evaluate("document.querySelectorAll('.demo-badge').forEach(el => el.remove())");
    await sleep(260);
  };

  const reset = async () => {
    const json = JSON.stringify(BASE_CONFIG);
    await evaluate(`localStorage.setItem(${JSON.stringify(CONFIG_KEY)}, ${JSON.stringify(json)})`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await ready();
  };

  const colCount = () => evaluate("document.querySelectorAll('.columns .col').length");

  const waitCols = async (n) => {
    await waitFor(`document.querySelectorAll('.columns .col').length === ${n}`);
    await evaluate("document.querySelectorAll('.demo-badge').forEach(el => el.remove())");
    await sleep(240);
  };

  const clickBookmark = async (name) => {
    const ok = await evaluate(`(() => {
      const el = [...document.querySelectorAll('.bm-item')].find(item => (item.querySelector('.bm-name') || item).textContent.trim() === ${JSON.stringify(name)});
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error('Bookmark not found: ' + name);
    await sleep(320);
  };

  const clickLastColItem = async (name) => {
    const ok = await evaluate(`(() => {
      const cols = document.querySelectorAll('.columns .col');
      const col = cols[cols.length - 1];
      if (!col) return false;
      const el = [...col.querySelectorAll('.col-item')].find(item => {
        const n = item.querySelector('.name');
        return n && n.textContent.trim() === ${JSON.stringify(name)};
      });
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error('Column item not found in last column: ' + name);
  };

  const clickById = async (id) => {
    const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify('#' + id)}); if (!el) return false; el.click(); return true; })()`);
    if (!ok) throw new Error('Element not found: #' + id);
    await sleep(320);
  };

  const descend = async (name, expectedCols) => {
    await clickLastColItem(name);
    await waitCols(expectedCols);
  };

  const collectRects = async (extra = {}) => {
    return evaluate(`(() => {
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
      };
      const q = (sel) => rect(document.querySelector(sel));
      const lastBm = (() => { const all = document.querySelectorAll('.bm-item'); return all.length ? rect(all[all.length - 1]) : null; })();
      return {
        toolbar: q('.toolbar'),
        sidebar: q('.sidebar'),
        breadcrumb: q('#breadcrumb'),
        columns: q('.columns'),
        statusbar: q('.statusbar'),
        search: q('.search'),
        addCurrentBtn: q('#addCurrentBtn'),
        thisPcBtn: q('#thisPcBtn'),
        toast: q('#toast.show'),
        ctxMenu: q('#ctxMenu:not(.hidden)'),
        newBookmark: lastBm,
        col1: q('.columns .col:nth-child(1)'),
        col2: q('.columns .col:nth-child(2)'),
        col3: q('.columns .col:nth-child(3)'),
        ...${JSON.stringify(extra)}
      };
    })()`);
  };

  const shots = {};

  await ready();

  // 01 — miller columns: Work -> client-2024 -> src
  await reset();
  await clickBookmark('Work');
  await descend('client-2024', 2);
  await descend('src', 3);
  await sleep(320);
  {
    const file = path.join(OUT_DIR, 'columns.png');
    await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }).then(({ data }) => fs.writeFileSync(file, Buffer.from(data, 'base64')));
    shots.columns = { file: 'shots/columns.png', rects: await collectRects() };
    console.log('captured columns', await colCount(), 'cols');
  }

  // 02 — collect current folder as bookmark
  await reset();
  await clickBookmark('Work');
  await descend('client-2025', 2);
  await descend('src', 3);
  await evaluate("window.services.getCurrentFolder = function () { return 'C:\\\\Users\\\\you\\\\Work\\\\client-2025'; }");
  await clickById('addCurrentBtn');
  await waitFor("document.querySelector('#toast') && document.querySelector('#toast').classList.contains('show')", 3000).catch(() => {});
  await sleep(260);
  {
    const file = path.join(OUT_DIR, 'collect.png');
    await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }).then(({ data }) => fs.writeFileSync(file, Buffer.from(data, 'base64')));
    shots.collect = {
      file: 'shots/collect.png',
      rects: await collectRects(),
      toastText: await evaluate("(document.querySelector('#toast') || {}).textContent || ''"),
    };
    console.log('captured collect');
  }

  // 03 — directory context menu (5 actions)
  await reset();
  await clickBookmark('Work');
  await descend('client-2024', 2);
  await descend('src', 3);
  await sleep(200);
  {
    const ok = await evaluate(`(() => {
      const col = document.querySelectorAll('.columns .col')[1];
      if (!col) return false;
      const el = [...col.querySelectorAll('.col-item')].find(item => {
        const n = item.querySelector('.name');
        return n && n.textContent.trim() === 'src';
      });
      if (!el) return false;
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, button: 2,
        clientX: Math.round(r.right - 10), clientY: Math.round(r.top + 12),
      }));
      return true;
    })()`);
    if (!ok) throw new Error('Could not open context menu on src');
    await waitFor("document.querySelector('#ctxMenu') && !document.querySelector('#ctxMenu').classList.contains('hidden')", 3000);
    await sleep(240);
    const file = path.join(OUT_DIR, 'open.png');
    await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }).then(({ data }) => fs.writeFileSync(file, Buffer.from(data, 'base64')));
    shots.open = {
      file: 'shots/open.png',
      rects: await collectRects(),
      menuItems: await evaluate("[...document.querySelectorAll('#ctxMenu .ctx-item')].map(el => el.textContent.trim())"),
    };
    console.log('captured open', shots.open.menuItems);
  }

  // 04 — Ctrl+F filter current column
  await reset();
  await clickBookmark('Work');
  await descend('client-2024', 2);
  await descend('src', 3);
  await evaluate(`(() => {
    const input = document.querySelector('#filter');
    input.focus();
    input.value = 'tsx';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(420);
  {
    const file = path.join(OUT_DIR, 'filter.png');
    await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }).then(({ data }) => fs.writeFileSync(file, Buffer.from(data, 'base64')));
    shots.filter = {
      file: 'shots/filter.png',
      rects: await collectRects(),
      status: await evaluate("(document.querySelector('.statusbar') || {}).textContent || ''"),
      filterValue: await evaluate("document.querySelector('#filter').value"),
      visibleNames: await evaluate("[...document.querySelectorAll('.columns .col:last-child .col-item .name')].map(el => el.textContent.trim())"),
    };
    console.log('captured filter', shots.filter.status.replace(/\s+/g, ' ').slice(0, 80));
  }

  // 05 — This PC -> C: -> Users
  await reset();
  await clickById('thisPcBtn');
  await waitCols(1);
  await descend('C:', 2);
  await descend('Users', 3);
  await sleep(320);
  {
    const file = path.join(OUT_DIR, 'drives.png');
    await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }).then(({ data }) => fs.writeFileSync(file, Buffer.from(data, 'base64')));
    shots.drives = {
      file: 'shots/drives.png',
      rects: await collectRects(),
      crumbs: await evaluate("[...document.querySelectorAll('#breadcrumb .crumb')].map(el => el.textContent.trim())"),
    };
    console.log('captured drives', shots.drives.crumbs.join(' > '));
  }

  const payload = {
    viewport: VIEW,
    dpr: DPR,
    capturedAt: new Date().toISOString(),
    states: shots,
  };
  fs.writeFileSync(SHOTS_JSON, JSON.stringify(payload, null, 2), 'utf8');
  console.log('wrote', path.relative(ROOT, SHOTS_JSON));

  for (const state of Object.values(shots)) {
    const p = path.join(ROOT, 'docs', 'promo', state.file);
    const st = fs.statSync(p);
    console.log(`  ${state.file}  ${(st.size / 1024).toFixed(0)} KB`);
  }

  cdp.close();
  try { child.kill(); } catch (_) {}
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {}
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});

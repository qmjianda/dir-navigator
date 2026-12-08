#!/usr/bin/env node
/**
 * Render the promo artboards to PNG.
 *
 * Requires docs/promo/promo.html and docs/promo/shots.json (from
 * tools/promo-shots.js). Uses zero-dependency CDP + headless Chrome.
 *
 * Output: docs/promo/01-columns.png ... 05-drives.png (1440x810).
 *
 * Run: node tools/promo-render.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PROMO_DIR = path.join(ROOT, 'docs', 'promo');
const SHOTS_JSON = path.join(PROMO_DIR, 'shots.json');
const PAGE_URL = 'file:///' + path.join(PROMO_DIR, 'promo.html').replace(/\\/g, '/');

const CANVAS = { width: 1440, height: 810 };
const OUT = [
  { index: 0, file: '01-columns.png' },
  { index: 1, file: '02-collect.png' },
  { index: 2, file: '03-open.png' },
  { index: 3, file: '04-filter.png' },
  { index: 4, file: '05-drives.png' },
];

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
    try { this.ws.close(); } catch (_) {}
  }
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function main() {
  if (!fs.existsSync(SHOTS_JSON)) throw new Error('Missing docs/promo/shots.json — run node tools/promo-shots.js first.');
  const shots = JSON.parse(fs.readFileSync(SHOTS_JSON, 'utf8'));

  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dirnav-promo-render-'));
  const child = spawn(chrome, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--allow-file-access-from-files',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--force-device-scale-factor=1',
    '--window-size=1440,900',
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
    });
    if (res.exceptionDetails) {
      const ex = res.exceptionDetails;
      const desc = ex.exception && (ex.exception.description || ex.exception.value);
      throw new Error('Page evaluate failed: ' + (desc || ex.text));
    }
    return res.result.value;
  };

  // Tall viewport so every artboard is inside the captured surface.
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: CANVAS.width,
    height: 4300,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await cdp.send('Page.navigate', { url: PAGE_URL });

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const ready = await evaluate("document.readyState === 'complete'");
    if (ready) break;
    await sleep(120);
  }

  await evaluate(`Promise.all([...document.images].map(img => (img.complete && img.naturalWidth) ? true : new Promise(resolve => {
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
  }))).then(() => true)`);

  await evaluate(`window.__applyRects(${JSON.stringify(shots.states)})`);
  await sleep(350);

  const slides = await evaluate(`[...document.querySelectorAll('.slide')].map(el => ({
    label: el.dataset.screenLabel,
    x: Math.round(el.getBoundingClientRect().left + window.scrollX),
    y: Math.round(el.getBoundingClientRect().top + window.scrollY),
    w: el.offsetWidth,
    h: el.offsetHeight
  }))`);

  if (slides.length !== OUT.length) {
    throw new Error(`Expected ${OUT.length} slides, found ${slides.length}.`);
  }

  for (const item of OUT) {
    const s = slides[item.index];
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      clip: { x: s.x, y: s.y, width: CANVAS.width, height: CANVAS.height, scale: 1 },
    });
    const file = path.join(PROMO_DIR, item.file);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`rendered ${item.file}  ${(fs.statSync(file).size / 1024).toFixed(0)} KB  <- ${s.label}`);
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

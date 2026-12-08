// ============================================================
// bookmark-store.js —— 书签配置的 Node 侧共享逻辑
// 职责：读取/写入 dirnav:config、路径去重、追加书签、读取资源管理器当前目录。
// 使用方：app-preload.js（主界面桥接/收藏指令）、可选的其它 Node 侧入口。
// 说明：这是主进程/预加载环境模块，不要在 app.html 里用 <script> 引用。
// ============================================================

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const CONFIG_ID = "dirnav:config";
const DRIVES_SENTINEL = "__DRIVES__";
// 与 app.js 的 BOOKMARK_COLORS 保持一致
const BOOKMARK_COLORS = ["#0067c0", "#c2395f", "#2e9e5b", "#d97706", "#7a5cd6", "#0e7490"];

// 与 app-preload.js 的 buildConfigDocument 保持同一套白名单/范围。
const MAX_ANCHORS = 500;
const MAX_COL_WIDTHS = 80;
const MAX_NAME = 200;
const MAX_ID = 64;
const MIN_COL_WIDTH = 160;
const MAX_COL_WIDTH = 560;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normPath(p) {
  return String(p || "").replace(/[\\/]+$/, "").toLowerCase();
}

// 书签默认名称：盘符原样，其余取最后一段
function folderName(p) {
  if (p === DRIVES_SENTINEL) return "此电脑";
  const s = String(p || "").replace(/[\\/]+$/, "");
  if (/^[A-Za-z]:$/.test(s)) return s.toUpperCase();
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s;
}

function defaultConfig() {
  return {
    _id: CONFIG_ID,
    version: 1,
    anchors: [],
    settings: { showFiles: true, showHidden: false, colWidth: 212, lastPath: "" }
  };
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitizeColWidths(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  const keys = Object.keys(raw);
  let count = 0;
  for (let i = 0; i < keys.length && count < MAX_COL_WIDTHS; i++) {
    const key = keys[i];
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const value = raw[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    out[key] = clampInt(value, MIN_COL_WIDTH, MAX_COL_WIDTH, 212);
    count++;
  }
  return out;
}

function sanitizeSettings(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  let lastPath = "";
  if (typeof s.lastPath === "string") {
    if (s.lastPath === DRIVES_SENTINEL) lastPath = DRIVES_SENTINEL;
    else if (path.win32.isAbsolute(s.lastPath)) lastPath = path.win32.normalize(s.lastPath);
  }
  return {
    showFiles: s.showFiles !== false,
    showHidden: s.showHidden === true,
    colWidth: clampInt(s.colWidth, MIN_COL_WIDTH, MAX_COL_WIDTH, 212),
    lastPath: lastPath,
    colWidths: sanitizeColWidths(s.colWidths)
  };
}

function sanitizeAnchors(raw) {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_ANCHORS) : [];
  const out = [];
  const seen = Object.create(null);
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a || typeof a !== "object") continue;
    const rawPath = typeof a.path === "string" ? a.path.trim() : "";
    if (!rawPath || !path.win32.isAbsolute(rawPath)) continue;
    const p = path.win32.normalize(rawPath);
    const id = typeof a.id === "string" ? a.id.trim().slice(0, MAX_ID) : "";
    if (!id || seen[id]) continue;
    seen[id] = true;
    const name = typeof a.name === "string" && a.name.trim()
      ? a.name.trim().slice(0, MAX_NAME)
      : folderName(p);
    const color = typeof a.color === "string" && COLOR_RE.test(a.color)
      ? a.color
      : BOOKMARK_COLORS[out.length % BOOKMARK_COLORS.length];
    out.push({
      id: id,
      name: name,
      path: p,
      color: color,
      pinned: a.pinned === true,
      order: Number.isFinite(Number(a.order)) ? Math.round(Number(a.order)) : out.length,
      createdAt: Number.isFinite(Number(a.createdAt)) ? Number(a.createdAt) : Date.now(),
      lastVisited: Number.isFinite(Number(a.lastVisited)) ? Number(a.lastVisited) : Date.now()
    });
  }
  return out;
}

/**
 * 把任意来源的配置文档收敛成可写入 utools.db 的固定结构。
 * 书签路径必须是绝对路径；未知字段、非法颜色/列宽一律丢弃。
 */
function sanitizeConfig(doc) {
  const src = doc && typeof doc === "object" ? doc : {};
  const out = {
    _id: CONFIG_ID,
    version: 1,
    anchors: sanitizeAnchors(src.anchors),
    settings: sanitizeSettings(src.settings)
  };
  if (typeof src._rev === "string" && src._rev) out._rev = src._rev;
  return out;
}

function normalizeConfig(doc) {
  return sanitizeConfig(doc);
}

function readConfig(db) {
  try {
    return sanitizeConfig(db.get(CONFIG_ID));
  } catch (e) {
    return defaultConfig();
  }
}

// 写入失败时用最新 _rev 重试一次；仍失败则交给调用方重读合并。
// 写入前统一走 sanitizeConfig，防止从 db 读出的残留字段原样回写。
function putConfig(db, doc) {
  const clean = sanitizeConfig(doc);
  try {
    let res = db.put(clean);
    if (res && res.ok) {
      doc._rev = res.rev;
      return true;
    }
    const cur = db.get(CONFIG_ID);
    if (cur && cur._rev) {
      clean._rev = cur._rev;
      res = db.put(clean);
      if (res && res.ok) {
        doc._rev = res.rev;
        return true;
      }
    }
  } catch (e) { /* 交给调用方处理 */ }
  return false;
}

function findDuplicate(doc, p) {
  const key = normPath(p);
  return doc.anchors.find(function (a) { return normPath(a.path) === key; }) || null;
}

function pickColor(doc) {
  const used = doc.anchors.map(function (a) { return a.color; });
  for (let i = 0; i < BOOKMARK_COLORS.length; i++) {
    if (used.indexOf(BOOKMARK_COLORS[i]) < 0) return BOOKMARK_COLORS[i];
  }
  return BOOKMARK_COLORS[doc.anchors.length % BOOKMARK_COLORS.length];
}

function addBookmark(doc, p, opts) {
  opts = opts || {};
  const maxOrder = doc.anchors.reduce(function (m, a) {
    return Math.max(m, Number(a.order) || 0);
  }, -1);
  const now = Date.now();
  const bookmark = {
    id: now.toString(36) + Math.random().toString(36).slice(2, 8),
    name: opts.name || folderName(p),
    path: p,
    color: opts.color || pickColor(doc),
    pinned: false,
    order: maxOrder + 1,
    createdAt: now,
    lastVisited: now
  };
  doc.anchors.push(bookmark);
  return bookmark;
}

/**
 * 读取当前活动的资源管理器文件夹并直接加入书签。
 * 返回 { ok:true, bookmark, path } 或 { ok:false, reason, bookmark? }；
 * reason: no-folder / not-dir / duplicate / save-failed。
 */
function collectCurrentFolder(utools) {
  return Promise.resolve()
    .then(function () { return utools.readCurrentFolderPath(); })
    .catch(function () { return ""; })
    .then(function (raw) {
      const p = String(raw == null ? "" : raw).trim();
      if (!p || p === DRIVES_SENTINEL) return { ok: false, reason: "no-folder" };
      if (!path.isAbsolute(p)) return { ok: false, reason: "not-dir" };

      let st;
      try { st = fs.statSync(p); } catch (e) { return { ok: false, reason: "not-dir" }; }
      if (!st || !st.isDirectory()) return { ok: false, reason: "not-dir" };

      // 写入冲突时重读再判重，避免并发下产生重复书签
      for (let i = 0; i < 3; i++) {
        const doc = readConfig(utools.db);
        const dup = findDuplicate(doc, p);
        if (dup) return { ok: false, reason: "duplicate", bookmark: dup };
        const bookmark = addBookmark(doc, p);
        if (putConfig(utools.db, doc)) return { ok: true, bookmark: bookmark, path: p };
      }
      return { ok: false, reason: "save-failed" };
    });
}

module.exports = {
  CONFIG_ID: CONFIG_ID,
  DRIVES_SENTINEL: DRIVES_SENTINEL,
  BOOKMARK_COLORS: BOOKMARK_COLORS,
  normPath: normPath,
  folderName: folderName,
  defaultConfig: defaultConfig,
  sanitizeConfig: sanitizeConfig,
  normalizeConfig: normalizeConfig,
  readConfig: readConfig,
  putConfig: putConfig,
  findDuplicate: findDuplicate,
  addBookmark: addBookmark,
  collectCurrentFolder: collectCurrentFolder
};

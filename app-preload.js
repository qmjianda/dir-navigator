// ============================================================
// app-preload.js —— 插件主界面桥接层
// 职责：只做「本地能力封装」——readdir/stat、打开/定位、选择对话框、
//       utools.db 读写、插件入口事件投递。
//       噪音过滤、自然排序、面包屑拆分、入口排队与导航等业务逻辑全部在 app.js。
// 运行环境：Node.js 20 + uTools API（主窗口 BrowserView 上下文）。
// 遵循「最小暴露原则」：只暴露前端实际需要的、经过校验的接口。
// ============================================================

const fs = require("node:fs");
const path = require("node:path");
const { clipboard, contextBridge } = require("electron");
const bookmarkStore = require("./bookmark-store.js");

// 捕获 preload 加载时的原生 confirm：页面脚本无法用它自己的 window.confirm
// 覆盖这个引用。uTools 当前版本没有把 showMessageBox 暴露给插件，因此这是
// 「确认框由桥接层弹出」的兜底路径（见 confirmOpen）。
const nativeConfirm =
  typeof window !== "undefined" && typeof window.confirm === "function"
    ? window.confirm.bind(window)
    : null;

const CONFIG_ID = "dirnav:config";
const DRIVES_SENTINEL = "__DRIVES__";
const CONFIG_VERSION = 1;

// 配置文档白名单与上限：渲染层只能提交这些字段，_id 固定为 dirnav:config。
const MAX_ANCHORS = 500;
const MAX_COL_WIDTHS = 80;
const MAX_TEXT = 32767;
const MAX_NAME = 200;
const MAX_ID = 64;
const MIN_COL_WIDTH = 160;
const MAX_COL_WIDTH = 560;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

// 可执行 / 脚本类扩展名：交给系统打开前必须由用户二次确认。
// .js 在 Windows 上默认由 WScript 执行，.lnk/.url 会跳转到别处，一并纳入。
const RISKY_EXTENSIONS = new Set([
  ".exe", ".com", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe",
  ".js", ".jse", ".wsf", ".wsh", ".hta", ".scr", ".msi", ".msp",
  ".lnk", ".url", ".reg", ".jar",
  // 控制面板项、Windows 安装包/配置文件、ClickOnce 与诊断包等同样可能执行代码
  ".cpl", ".msc", ".pif", ".scf", ".inf", ".gadget", ".application",
  ".appref-ms", ".diagcab", ".settingcontent-ms"
]);

// ------------------------------------------------------------
// 文件系统（原始枚举；不排序、不过滤、不拼业务路径）
// ------------------------------------------------------------

function statPath(p) {
  try {
    const st = fs.statSync(p);
    return {
      exists: true,
      isDir: st.isDirectory(),
      isFile: st.isFile(),
      size: st.size,
      mtimeMs: st.mtimeMs
    };
  } catch (e) {
    return { exists: false, code: e.code || "", message: e.message || String(e) };
  }
}

/**
 * 枚举目录的原始条目。前端负责隐藏项过滤、噪音过滤、排序和路径拼接。
 * options.files === false 时只跳过文件条目（不排序、不拼路径），用于
 * 「不显示文件」时避免把成千上万个文件条目跨桥接层传一遍。
 * @param {string} dirPath 绝对路径
 * @param {{files?:boolean}} [options]
 * @returns {{ok:true, path:string, items:Array<{name:string,isDir:boolean,isFile:boolean,isLink:boolean}>}
 *          | {ok:false, path:string, code:string, message:string}}
 */
function readDir(dirPath, options) {
  const p = typeof dirPath === "string" ? dirPath : "";
  if (!p) return { ok: false, path: p, code: "EINVAL", message: "路径为空" };
  if (!path.isAbsolute(p)) {
    return { ok: false, path: p, code: "EINVAL", message: "只允许枚举绝对路径" };
  }
  const includeFiles = !options || options.files !== false;

  try {
    const entries = fs.readdirSync(p, { withFileTypes: true });
    const items = [];
    for (const e of entries) {
      let isDir = false;
      let isFile = false;
      let isLink = false;
      if (typeof e.isSymbolicLink === "function" && e.isSymbolicLink()) {
        isLink = true;
        const st = statPath(path.join(p, e.name));
        isDir = !!(st.exists && st.isDir);
        isFile = !!(st.exists && st.isFile);
      } else {
        isDir = e.isDirectory();
        isFile = e.isFile();
      }
      if (!isDir && !isFile) continue; // socket 等特殊类型，连条目都不返回
      if (!includeFiles && isFile) continue;
      items.push({ name: e.name, isDir: isDir, isFile: isFile, isLink: isLink });
    }
    return { ok: true, path: p, items: items };
  } catch (err) {
    return {
      ok: false,
      path: p,
      code: err.code || "",
      message: err.message || String(err)
    };
  }
}

/** 枚举当前可用盘符；排序由前端负责。 */
function listDrives() {
  const drives = [];
  for (let c = 65; c <= 90; c++) {
    const letter = String.fromCharCode(c);
    const root = letter + ":\\";
    try {
      const st = fs.statSync(root);
      if (st && st.isDirectory()) {
        drives.push({
          name: letter + ":",
          path: root,
          isDir: true,
          isFile: false,
          isLink: false,
          isDrive: true
        });
      }
    } catch (e) { /* 盘符不存在或未就绪，跳过 */ }
  }
  return drives;
}

// ------------------------------------------------------------
// 打开 / 定位：统一在 preload 做绝对路径 + 存在性校验
// ------------------------------------------------------------

/**
 * 校验一个准备交给系统打开/定位的路径。
 * @returns {{ok:true, path:string, stat:object} | {ok:false, reason:string, message:string, path?:string}}
 */
function resolveLocalPath(p) {
  const raw = typeof p === "string" ? p.trim() : "";
  if (!raw) return { ok: false, reason: "invalid", message: "路径为空" };
  if (!path.isAbsolute(raw)) {
    return { ok: false, reason: "invalid", message: "只允许打开绝对路径" };
  }

  let normalized;
  try {
    normalized = path.normalize(raw);
  } catch (e) {
    return { ok: false, reason: "invalid", message: "路径无法解析" };
  }

  const st = statPath(normalized);
  if (!st.exists) {
    return {
      ok: false,
      reason: "missing",
      message: "路径不存在或已失效",
      path: normalized
    };
  }
  return { ok: true, path: normalized, stat: st };
}

/**
 * 用系统默认程序打开路径。
 * 可执行/脚本类扩展名不会在这里直接打开，只返回 need-confirm；确认入口是
 * confirmOpen()，由 preload 自己弹原生对话框，渲染层无法用布尔值绕过。
 */
function openPath(p) {
  const target = resolveLocalPath(p);
  if (!target.ok) return target;

  const ext = path.extname(target.path).toLowerCase();
  if (RISKY_EXTENSIONS.has(ext) && target.stat.isFile) {
    return {
      ok: false,
      reason: "need-confirm",
      path: target.path,
      name: path.basename(target.path),
      ext: ext,
      message: "该文件是可执行文件或脚本，打开前需要确认"
    };
  }

  try {
    utools.shellOpenPath(target.path);
    return { ok: true, path: target.path };
  } catch (e) {
    return {
      ok: false,
      reason: "failed",
      path: target.path,
      message: e && e.message ? e.message : String(e)
    };
  }
}

// 确认后真正打开。返回对象或 Promise（兼容 showMessageBox 的同步/异步实现）。
function finishConfirm(target, answer) {
  // 不同 uTools/Electron 版本可能返回 { response } 或直接返回按钮索引。
  if (typeof answer === "number") answer = { response: answer };
  if (!answer || answer.response !== 1) {
    return {
      ok: false,
      reason: "cancelled",
      path: target.path,
      message: "已取消打开"
    };
  }

  // 对话框打开期间文件可能被替换/删除，执行前再校验一次。
  const check = resolveLocalPath(target.path);
  if (!check.ok) return check;

  try {
    utools.shellOpenPath(check.path);
    return { ok: true, path: check.path };
  } catch (e) {
    return {
      ok: false,
      reason: "failed",
      path: check.path,
      message: e && e.message ? e.message : String(e)
    };
  }
}

/**
 * 可执行/脚本文件的受控打开入口：确认框由 preload 弹出（优先 uTools
 * showMessageBox，缺失时用捕获的原生 confirm）。
 * 渲染层只能请求确认，不能传 { confirmed: true } 直接执行。
 */
function confirmOpen(p) {
  const target = resolveLocalPath(p);
  if (!target.ok) return target;

  const ext = path.extname(target.path).toLowerCase();
  if (!RISKY_EXTENSIONS.has(ext) || !target.stat.isFile) return openPath(target.path);

  const name = path.basename(target.path);
  const text =
    "「" + name + "」是可执行文件或脚本\n\n" +
    "打开它可能会运行未知代码。\n\n" + target.path +
    "\n\n只有确认来源可信时才继续。";

  // 部分 uTools 版本可能暴露 showMessageBox；优先使用它，保持原生外观。
  if (typeof utools.showMessageBox === "function") {
    let answer;
    try {
      answer = utools.showMessageBox({
        type: "warning",
        title: "确认打开",
        message: "「" + name + "」是可执行文件或脚本",
        detail:
          "打开它可能会运行未知代码。\n\n" + target.path +
          "\n\n只有确认来源可信时才继续。",
        buttons: ["取消", "打开"],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      });
    } catch (e) {
      return {
        ok: false,
        reason: "confirm-failed",
        path: target.path,
        message: e && e.message ? e.message : String(e)
      };
    }

    if (answer && typeof answer.then === "function") {
      return answer.then(
        function (res) { return finishConfirm(target, res); },
        function (e) {
          return {
            ok: false,
            reason: "confirm-failed",
            path: target.path,
            message: e && e.message ? e.message : String(e)
          };
        }
      );
    }
    return finishConfirm(target, answer);
  }

  // 当前 uTools 的插件 API 没有 showMessageBox；用 preload 捕获的原生
  // confirm 兜底。渲染层仍然只能请求确认，不能传布尔值跳过。
  if (nativeConfirm) {
    let ok = false;
    try {
      ok = nativeConfirm(text);
    } catch (e) {
      return {
        ok: false,
        reason: "confirm-failed",
        path: target.path,
        message: e && e.message ? e.message : String(e)
      };
    }
    return finishConfirm(target, { response: ok ? 1 : 0 });
  }

  return {
    ok: false,
    reason: "confirm-unavailable",
    path: target.path,
    message: "当前环境不支持确认框，已阻止打开可执行文件"
  };
}

/** 在资源管理器中定位文件/文件夹（只定位，不执行文件）。 */
function showItem(p) {
  const target = resolveLocalPath(p);
  if (!target.ok) return target;
  try {
    utools.shellShowItemInFolder(target.path);
    return { ok: true, path: target.path };
  } catch (e) {
    return {
      ok: false,
      reason: "failed",
      path: target.path,
      message: e && e.message ? e.message : String(e)
    };
  }
}

// ------------------------------------------------------------
// 配置读写：渲染层只能提交 anchors + settings 白名单字段
// ------------------------------------------------------------

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function cleanString(v, maxLength) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length > maxLength ? s.slice(0, maxLength) : s;
}

function clampInt(v, min, max, fallback) {
  if (typeof v !== "number" || !isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.round(v)));
}

function buildAnchor(raw, index) {
  if (!isPlainObject(raw)) return { error: "anchors[" + index + "] 不是对象" };

  const id = cleanString(raw.id, MAX_ID);
  if (!id) return { error: "anchors[" + index + "] 缺少 id" };

  const p = cleanString(raw.path, MAX_TEXT);
  if (!p || !path.isAbsolute(p)) {
    return { error: "anchors[" + index + "] 的 path 必须是绝对路径" };
  }

  return {
    anchor: {
      id: id,
      name: cleanString(raw.name, MAX_NAME) || "",
      path: path.normalize(p),
      color: typeof raw.color === "string" && COLOR_RE.test(raw.color) ? raw.color : "#0067c0",
      pinned: raw.pinned === true,
      order: clampInt(raw.order, 0, Number.MAX_SAFE_INTEGER, index),
      createdAt: typeof raw.createdAt === "number" && isFinite(raw.createdAt)
        ? Math.trunc(raw.createdAt) : Date.now(),
      lastVisited: typeof raw.lastVisited === "number" && isFinite(raw.lastVisited)
        ? Math.trunc(raw.lastVisited) : 0
    }
  };
}

function buildSettings(raw) {
  const out = {
    showFiles: true,
    showHidden: false,
    colWidth: 212,
    lastPath: "",
    colWidths: {}
  };
  if (!isPlainObject(raw)) return out;

  if (typeof raw.showFiles === "boolean") out.showFiles = raw.showFiles;
  if (typeof raw.showHidden === "boolean") out.showHidden = raw.showHidden;
  out.colWidth = clampInt(raw.colWidth, MIN_COL_WIDTH, MAX_COL_WIDTH, 212);
  if (typeof raw.lastPath === "string") out.lastPath = raw.lastPath.slice(0, MAX_TEXT);

  if (isPlainObject(raw.colWidths)) {
    Object.keys(raw.colWidths).slice(0, MAX_COL_WIDTHS).forEach(function (key) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") return;
      if (!key || key.length > MAX_TEXT) return;
      const v = raw.colWidths[key];
      if (typeof v === "number" && isFinite(v)) {
        out.colWidths[key] = clampInt(v, MIN_COL_WIDTH, MAX_COL_WIDTH, 212);
      }
    });
  }
  return out;
}

function buildConfigDocument(payload) {
  if (!isPlainObject(payload)) return { ok: false, error: "配置必须是对象" };
  if (!Array.isArray(payload.anchors)) return { ok: false, error: "anchors 必须是数组" };
  if (payload.anchors.length > MAX_ANCHORS) {
    return { ok: false, error: "书签数量超过上限 " + MAX_ANCHORS };
  }

  const anchors = [];
  const seen = new Set();
  for (let i = 0; i < payload.anchors.length; i++) {
    const built = buildAnchor(payload.anchors[i], i);
    if (built.error) return { ok: false, error: built.error };
    if (seen.has(built.anchor.id)) {
      return { ok: false, error: "anchors 里 id 重复: " + built.anchor.id };
    }
    seen.add(built.anchor.id);
    anchors.push(built.anchor);
  }

  // _id / version 由 preload 固定，payload 里的同名字段一律忽略。
  return {
    ok: true,
    doc: {
      _id: CONFIG_ID,
      version: CONFIG_VERSION,
      anchors: anchors,
      settings: buildSettings(payload.settings)
    }
  };
}

// 最近一次读到的文档 rev。渲染层每次导航都会保存 lastPath，如果每次都先
// db.get 再 db.put，会把一次同步数据库往返变成两次；缓存 rev 后常规保存
// 只 put 一次，冲突时再回退到「读最新 rev + 重试」。
let cachedRev = "";

function getConfig() {
  try {
    const doc = utools.db.get(CONFIG_ID);
    if (doc && typeof doc._rev === "string") cachedRev = doc._rev;
    return doc || null;
  } catch (e) {
    return null;
  }
}

function saveConfig(payload) {
  const built = buildConfigDocument(payload);
  if (!built.ok) return { ok: false, reason: "invalid", error: built.error };

  const doc = built.doc;
  try {
    // 首次保存（页面尚未 getConfig）才读一次当前 rev；常规路径只用缓存。
    if (!cachedRev) {
      const cur = utools.db.get(CONFIG_ID);
      if (cur && typeof cur._rev === "string") cachedRev = cur._rev;
    }
    if (cachedRev) doc._rev = cachedRev;

    let res = utools.db.put(doc);
    if (!res || !res.ok) {
      // 别的窗口/收藏指令改过同一文档：取最新 rev 重试一次。
      const latest = utools.db.get(CONFIG_ID);
      if (latest && typeof latest._rev === "string") {
        cachedRev = latest._rev;
        doc._rev = cachedRev;
        res = utools.db.put(doc);
      }
    }
    if (res && res.ok) {
      if (res.rev) cachedRev = res.rev;
      return { ok: true, rev: res.rev || doc._rev || "" };
    }
    return {
      ok: false,
      reason: "save-failed",
      error: (res && (res.message || res.error)) || "utools.db.put 失败"
    };
  } catch (e) {
    return {
      ok: false,
      reason: "save-failed",
      error: e && e.message ? e.message : String(e)
    };
  }
}

// ------------------------------------------------------------
// 插件入口事件：preload 只保留「页面注册前的最新一次目标」，
// 排队/合并/导航由 app.js 处理。
// ------------------------------------------------------------
let pendingEntry = null;
const entryListeners = [];

function publishEntry(entry) {
  if (entryListeners.length) {
    entryListeners.slice().forEach(function (cb) {
      try { cb(entry); } catch (e) { /* 单个监听器异常不影响其它监听器 */ }
    });
    return;
  }
  pendingEntry = entry; // 页面尚未注册：只保留最新一次，避免连续触发时排队堆积
}

function onEntry(cb) {
  if (typeof cb !== "function") return function () {};
  entryListeners.push(cb);
  return function () {
    const i = entryListeners.indexOf(cb);
    if (i >= 0) entryListeners.splice(i, 1);
  };
}

function takePendingEntry() {
  const entry = pendingEntry;
  pendingEntry = null;
  return entry;
}

function showAndOpen(openPathTarget, highlight, refresh) {
  publishEntry({
    path: openPathTarget || null,
    highlight: highlight || null,
    refresh: !!refresh
  });
  try {
    if (typeof utools.showMainWindow === "function") utools.showMainWindow();
  } catch (e) { /* 已在独立窗口时可能不可用，页面仍能收到入口 */ }
}

// ------------------------------------------------------------
// 暴露给前端的服务接口
// ------------------------------------------------------------
const servicesApi = {
  version: 2,

  // 文件系统（原始数据）
  readDir: readDir,
  listDrives: listDrives,
  stat: statPath,

  // 打开 / 定位 / 复制（可执行文件由 confirmOpen 弹原生确认）
  openPath: openPath,
  confirmOpen: confirmOpen,
  showItem: showItem,
  copyText: function (t) {
    clipboard.writeText(String(t == null ? "" : t));
    return true;
  },

  // 对话框
  pickFolder: function (defaultPath) {
    const opts = {
      title: "选择文件夹",
      properties: ["openDirectory"]
    };
    const d = typeof defaultPath === "string" ? defaultPath.trim() : "";
    if (d && path.isAbsolute(d)) {
      try {
        if (fs.statSync(d).isDirectory()) opts.defaultPath = d;
      } catch (e) { /* 默认目录失效就不传，避免对话框报错 */ }
    }
    const arr = utools.showOpenDialog(opts);
    if (Array.isArray(arr) && arr.length) return arr[0];
    return null;
  },
  getCurrentFolder: function () {
    // 读取当前活动资源管理器窗口的路径（非资源管理器时返回空串）
    try {
      const r = utools.readCurrentFolderPath();
      if (r && typeof r.then === "function") {
        return r.then(function (p) { return p || ""; }).catch(function () { return ""; });
      }
      return Promise.resolve(typeof r === "string" ? r : "");
    } catch (e) {
      return Promise.resolve("");
    }
  },

  // 系统路径
  getPath: function (name) {
    try { return utools.getPath(name); } catch (e) { return ""; }
  },

  // 配置持久化（utools.db 文档型存储）
  getConfig: getConfig,
  saveConfig: saveConfig,

  // 插件生命周期
  exitPlugin: function () {
    try {
      if (typeof utools.outPlugin === "function") utools.outPlugin();
    } catch (e) { /* 忽略 */ }
  },

  // 入口事件（页面注册监听 + 取走注册前的最新目标）
  onEntry: onEntry,
  takePendingEntry: takePendingEntry,

  // 常量
  DRIVES_SENTINEL: DRIVES_SENTINEL
};

// ------------------------------------------------------------
// 挂载到页面
// ------------------------------------------------------------
// Electron 20+ 默认 contextIsolation=true：此时 preload 里的 window 与页面
// 的 window 是两个隔离上下文，直接赋值页面看不到（app.js 会误报「桥接层加载
// 失败」）。所以两条腿走路：开启隔离时用 contextBridge，否则直接赋值。
// 主界面现在由 uTools 主窗口承载，隔离开关由宿主决定，这里做兼容处理。
(function exposeServices() {
  const hasBridge = typeof contextBridge !== "undefined" && contextBridge &&
    typeof contextBridge.exposeInMainWorld === "function";
  if (hasBridge) {
    try {
      contextBridge.exposeInMainWorld("services", servicesApi);
      return;
    } catch (e) { /* 未开启隔离时会抛错，落到直接赋值 */ }
  }
  try {
    window.services = servicesApi;
  } catch (e) { /* 忽略 */ }
})();

// ------------------------------------------------------------
// 收藏指令：资源管理器前台 -> 写书签 -> 打开导航器并定位
// ------------------------------------------------------------
function runCollectCommand() {
  let notified = false;
  function notify(text) {
    if (notified) return;
    notified = true;
    try { utools.showNotification(text); } catch (e) { /* 忽略系统通知异常 */ }
  }

  bookmarkStore.collectCurrentFolder(utools).then(function (res) {
    let target = null;
    if (res.ok) {
      notify("已收藏：" + res.bookmark.name);
      target = res.bookmark.path;
    } else if (res.reason === "duplicate") {
      notify("已在书签中：" + (res.bookmark && res.bookmark.name ? res.bookmark.name : "该文件夹"));
      target = res.bookmark && res.bookmark.path ? res.bookmark.path : null;
    } else if (res.reason === "no-folder") {
      notify("没有读到资源管理器文件夹，请先在资源管理器中打开一个文件夹");
    } else if (res.reason === "not-dir") {
      notify("当前路径不是可收藏的文件夹");
    } else {
      notify("收藏失败，请重试");
    }
    // 收藏不是终点：打开导航器，成功/重复时直接定位到目标目录。
    // refresh=true 让页面重读配置，刚写入的书签才会出现在左栏。
    // 失败时也打开（停在上次目录），让用户能继续手动选择。
    showAndOpen(target, null, true);
  }).catch(function () {
    notify("收藏失败，请重试");
    showAndOpen(null, null, true);
  });
}

// ------------------------------------------------------------
// 插件入口
// ------------------------------------------------------------
utools.onPluginEnter(function (action) {
  if (action && action.code === "dirnav-collect") {
    runCollectCommand();
    return;
  }

  // 「在目录导航器中打开」：目录直接定位，文件定位父目录并高亮
  if (action && action.type === "files" && Array.isArray(action.payload) && action.payload.length) {
    const dir = action.payload.find(function (x) {
      return x && x.isDirectory && typeof x.path === "string" && x.path;
    });
    const file = action.payload.find(function (x) {
      return x && x.isFile && typeof x.path === "string" && x.path;
    });
    if (dir) {
      showAndOpen(dir.path, null);
      return;
    }
    if (file) {
      showAndOpen(path.dirname(file.path),
        typeof file.name === "string" && file.name ? file.name : path.basename(file.path));
      return;
    }
  }

  // 普通关键词入口：app.html 已经是插件主页面，直接显示即可。
  // 页面 init() 会按 lastPath / 首个书签恢复上次位置。
});

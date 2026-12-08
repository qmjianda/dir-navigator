// ============================================================
// app.js —— 目录导航器渲染层
// 职责：配置加载/持久化、书签 CRUD、置顶/拖动排序、面包屑、
//       Miller 列下钻、过滤、排序、键盘导航、右键菜单、设置、错误降级、
//       session 恢复、?open&highlight 处理、驱动器视图、入口目标排队。
// 依赖：window.services（app-preload.js 暴露，version >= 2）。
// 说明：preload 只提供原始 readdir/stat 等本地能力；隐藏项与噪音过滤、
//       目录优先的自然排序、路径拆分都在本文件完成，方便单独测试与复用。
// ============================================================

(function () {
  "use strict";

  // ---------- 常量 ----------
  const services = window.services;
  const DRIVES = (services && services.DRIVES_SENTINEL) || "__DRIVES__";
  const CONFIG_ID = "dirnav:config";
  const MIN_SERVICE_VERSION = 2;
  const BOOKMARK_COLORS = ["#0067c0", "#c2395f", "#2e9e5b", "#d97706", "#7a5cd6", "#0e7490"];
  const MAX_ITEMS = 1000;       // 单列最多显示条数，超大目录做截断
  const DBLCLICK_MS = 250;      // 单击/双击消歧延迟
  const MIN_COL_W = 160;        // 拖动列边时的最小列宽
  const MAX_COL_W = 560;        // 拖动列边时的最大列宽
  const MAX_COL_WIDTHS = 80;    // 最多按目录记住多少条自定义列宽
  const PEEK_DELAY = 280;       // 悬停列多久后自动展开，避免划过或拖列边时误触
  const PEEK_RESTORE_DELAY = 160; // 移出列后延迟收起，给横向移动留缓冲
  const PEEK_MAX_W = 720;       // 悬浮展开的最大列宽（只临时生效，不写配置）
  const TIP_DELAY = 600;        // 文件名被截断时，悬停多久后显示 tooltip
  const TIP_GAP = 6;            // tooltip 与行的间距

  // Windows 资源管理器里默认不展示的噪音项（过滤在前端，preload 只读原始目录）
  const DENYLIST = [
    "DESKTOP.INI", "THUMBS.DB", "$RECYCLE.BIN", "SYSTEM VOLUME INFORMATION",
    "RECYCLER", "PAGEFILE.SYS", "HIBERFIL.SYS", "SWAPFILE.SYS"
  ];

  // ---------- DOM ----------
  const $ = function (sel) { return document.querySelector(sel); };
  const els = {
    filter: $("#filter"), upBtn: $("#upBtn"), openInExplorer: $("#openInExplorer"),
    addCurrentBtn: $("#addCurrentBtn"), settingsBtn: $("#settingsBtn"), addBtn: $("#addBtn"),
    bmList: $("#bmList"), bmCount: $("#bmCount"), thisPcBtn: $("#thisPcBtn"),
    breadcrumb: $("#breadcrumb"), columns: $("#columns"), emptyState: $("#emptyState"),
    emptyAdd: $("#emptyAdd"), stTotal: $("#stTotal"), stDetail: $("#stDetail"),
    ctxMenu: $("#ctxMenu"), overlay: $("#overlay"),
    bookmarkModal: $("#bookmarkModal"), bmTitle: $("#bmTitle"), bmPath: $("#bmPath"),
    bmBrowse: $("#bmBrowse"), bmCurrent: $("#bmCurrent"), bmPathHint: $("#bmPathHint"),
    bmName: $("#bmName"), swatches: $("#swatches"), bmCancel: $("#bmCancel"), bmSave: $("#bmSave"),
    settingsModal: $("#settingsModal"), setShowFiles: $("#setShowFiles"),
    setShowHidden: $("#setShowHidden"), setColWidth: $("#setColWidth"),
    setColWidthValue: $("#setColWidthValue"), setCancel: $("#setCancel"), setDone: $("#setDone"),
    toast: $("#toast"), nameTip: $("#nameTip")
  };

  // ---------- 状态 ----------
  let config = null;            // 持久化配置文档（含 _id/_rev）
  let chain = [];               // 导航链 [{path,name,items,error,truncated}]
  let filterText = "";
  let selIndex = -1;            // 键盘/高亮选中项（末列索引）
  let selectedColor = BOOKMARK_COLORS[0];
  let editingBookmarkId = null; // null=新增，否则为编辑目标 id
  let contextTarget = null;     // 右键菜单目标
  let clickTimer = null;        // 单击/双击消歧
  let navSeq = 0;               // 导航序号：丢弃快速连续导航的过期异步结果
  let toastTimer = null;
  let lastPathTimer = null;     // lastPath 延迟写入：不阻塞点击后的渲染
  let colDrag = null;           // 正在拖动的列宽调整状态
  let peekTimer = null;         // 悬停展开列的等待计时
  let peekRestoreTimer = null;  // 移出列后的收起计时
  let peekState = null;         // 当前临时展开的列 { colEl, prevWidth, prevFlex }
  let tipTimer = null;          // 文件名 tooltip 的延迟计时
  let appReady = false;         // 配置加载完、可以安全导航
  let queuedEntry = null;       // 初始化期间到达的入口目标

  // ============================================================
  // 工具
  // ============================================================
  function icon(id) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#" + id);
    svg.appendChild(use);
    return svg;
  }

  // ---------- 路径工具（Windows） ----------
  // 统一成反斜杠；保留 UNC 前缀（\\server\share），去掉重复分隔符与末尾分隔符。
  function normalizePath(p) {
    if (p === DRIVES) return DRIVES;
    let s = String(p == null ? "" : p).replace(/\//g, "\\");
    const unc = s.indexOf("\\\\") === 0;
    s = s.replace(/\\{2,}/g, "\\");
    if (unc) s = "\\" + s; // 折叠后补回一个反斜杠，恢复 \\server\share
    if (/^[A-Za-z]:\\$/.test(s)) return s;
    return s.replace(/\\+$/, "");
  }

  function isAbsolutePath(p) {
    return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(String(p == null ? "" : p));
  }

  function joinPath(dir, name) {
    const base = String(dir == null ? "" : dir);
    if (!base) return String(name == null ? "" : name);
    if (/[\\/]$/.test(base)) return base + name;
    return base + "\\" + name;
  }

  /**
   * 把绝对路径拆成逐级片段，供面包屑和「向上一级」使用。
   * 例：C:\Users\you\Work -> [{name:"C:\",path:"C:\"}, ..., {name:"Work",...}]
   */
  function splitPath(p) {
    const norm = normalizePath(p);
    if (!norm || norm === DRIVES) return [];
    let root = "";
    let rest = "";
    const drive = /^([A-Za-z]:\\)(.*)$/.exec(norm);
    const unc = /^(\\\\[^\\]+\\[^\\]+)\\?(.*)$/.exec(norm);
    if (drive) {
      root = drive[1];
      rest = drive[2];
    } else if (unc) {
      root = unc[1] + "\\";
      rest = unc[2];
    } else {
      return [{ name: norm, path: norm }];
    }

    const parts = [{ name: root, path: root }];
    let acc = root;
    rest.split("\\").forEach(function (seg) {
      if (!seg) return;
      acc = joinPath(acc, seg);
      parts.push({ name: seg, path: acc });
    });
    return parts;
  }

  function basename(p) {
    if (p === DRIVES) return "此电脑";
    const norm = normalizePath(p);
    if (/^[A-Za-z]:\\$/.test(norm)) return norm;
    const s = norm.replace(/\\+$/, "");
    const i = s.lastIndexOf("\\");
    return i >= 0 ? s.slice(i + 1) : s;
  }

  // 路径比较用（大小写不敏感、忽略末尾分隔符）
  function normPath(p) {
    return normalizePath(p).replace(/\\+$/, "").toLowerCase();
  }

  // 自然排序（数字感知、大小写不敏感），贴近资源管理器的排序习惯
  function naturalCompare(a, b) {
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  }

  function isDenylisted(name) {
    return DENYLIST.indexOf(String(name).toUpperCase()) >= 0;
  }

  // 目录优先，再按自然序；驱动器也走同一套逻辑
  function sortDirItems(items) {
    return items.slice().sort(function (a, b) {
      return (Number(b.isDir) - Number(a.isDir)) ||
        naturalCompare(a.name, b.name) ||
        String(a.name).localeCompare(String(b.name));
    });
  }

  // ---------- 启动失败提示 ----------
  // 桥接层缺失时直接说明原因，绝不回退到模拟数据。
  function showFatal(title, detail) {
    const box = document.createElement("div");
    box.style.cssText = "max-width:560px;margin:72px auto;padding:26px 30px;" +
      "border:1px solid #e1e3e8;border-radius:12px;background:#fff;" +
      "font-family:'Segoe UI','Microsoft YaHei',sans-serif;line-height:1.75;color:#242424";
    const h = document.createElement("div");
    h.style.cssText = "font-size:17px;font-weight:600;color:#c42b1c;margin-bottom:10px";
    h.textContent = title;
    const d = document.createElement("div");
    d.style.cssText = "font-size:13px;color:#4b4f56;white-space:pre-wrap";
    d.textContent = detail;
    box.appendChild(h);
    box.appendChild(d);
    document.body.innerHTML = "";
    document.body.appendChild(box);
  }

  function bridgeReady() {
    if (!services) {
      showFatal("桥接层加载失败",
        "没有收到 window.services，本插件无法访问文件系统。\n\n" +
        "请通过 uTools 打开本插件（关键词 folders），或重新安装插件。\n" +
        "如果你是在浏览器里直接双击 app.html，这条提示是预期的——" +
        "发行版不内置任何模拟数据，开发预览请用仓库里的 demo-preview 脚本。");
      return false;
    }
    if (typeof services.readDir !== "function" ||
        typeof services.saveConfig !== "function" ||
        typeof services.version !== "number" ||
        services.version < MIN_SERVICE_VERSION) {
      showFatal("桥接层版本不匹配",
        "当前 preload 提供的接口版本过旧或缺少必要方法，页面无法安全运行。\n" +
        "请关闭窗口后在 uTools 开发者工具里重新载入插件，或重新安装最新版本。");
      return false;
    }
    return true;
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function currentPath() {
    return chain.length ? chain[chain.length - 1].path : null;
  }

  // ---------- 列宽 ----------
  // 按目录记住的列宽；0 表示使用设置里的默认列宽
  function savedColWidth(path) {
    const map = config && config.settings ? config.settings.colWidths : null;
    const w = map ? parseInt(map[normPath(path)], 10) : NaN;
    return isNaN(w) ? 0 : Math.max(MIN_COL_W, Math.min(MAX_COL_W, w));
  }

  function setColWidth(colEl, w) {
    colEl.style.width = w + "px";
    colEl.style.flex = "0 0 " + w + "px";
  }

  function rememberColWidth(path, w) {
    if (!config) return;
    if (!config.settings.colWidths) config.settings.colWidths = {};
    const map = config.settings.colWidths;
    const key = normPath(path);
    delete map[key];
    map[key] = Math.round(w);
    const keys = Object.keys(map);
    while (keys.length > MAX_COL_WIDTHS) delete map[keys.shift()];
    saveConfig();
  }

  function resetColWidth(colEl, path) {
    const map = config && config.settings.colWidths;
    if (map) delete map[normPath(path)];
    // 双击恢复默认应当是“立刻”的，不跟随 hover 展开的过渡动画
    colEl.classList.add("no-col-anim");
    colEl.style.width = "";
    colEl.style.flex = "";
    void colEl.offsetWidth;
    requestAnimationFrame(function () { colEl.classList.remove("no-col-anim"); });
    saveConfig();
  }

  function onColDragMove(e) {
    if (!colDrag) return;
    const dx = e.clientX - colDrag.startX;
    if (Math.abs(dx) > 1) colDrag.moved = true;
    colDrag.width = Math.max(MIN_COL_W, Math.min(MAX_COL_W, colDrag.startW + dx));
    setColWidth(colDrag.colEl, colDrag.width);
  }

  function endColDrag() {
    if (!colDrag) return;
    const d = colDrag;
    colDrag = null;
    document.body.classList.remove("col-resizing");
    if (d.colEl) d.colEl.classList.remove("resizing");
    window.removeEventListener("pointermove", onColDragMove);
    window.removeEventListener("pointerup", endColDrag);
    window.removeEventListener("pointercancel", endColDrag);
    if (d.moved) rememberColWidth(d.path, d.width);
  }

  function buildColResizer(colEl, col) {
    const rz = document.createElement("div");
    rz.className = "col-resizer";
    rz.title = "拖动调整列宽 · 双击恢复默认";
    rz.setAttribute("role", "separator");
    rz.setAttribute("aria-orientation", "vertical");
    rz.setAttribute("aria-label", "调整列宽");
    // 伸手去拖列边时先把悬浮展开收回，避免边在指针下“跑掉”
    rz.addEventListener("mouseenter", cancelHoverImmediately);
    rz.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (colDrag) endColDrag();
      cancelHoverImmediately();
      hideContextMenu();
      const w = Math.round(colEl.getBoundingClientRect().width);
      colDrag = { colEl: colEl, path: col.path, startX: e.clientX, startW: w, width: w, moved: false };
      colEl.classList.add("resizing");
      document.body.classList.add("col-resizing");
      window.addEventListener("pointermove", onColDragMove);
      window.addEventListener("pointerup", endColDrag);
      window.addEventListener("pointercancel", endColDrag);
    });
    rz.addEventListener("dblclick", function (e) {
      e.preventDefault();
      e.stopPropagation();
      cancelHoverImmediately();
      resetColWidth(colEl, col.path);
    });
    return rz;
  }

  // ---------- 悬浮展开列 / 文件名 tooltip ----------
  // 悬浮只临时改列宽，不写入 colWidths；鼠标移开或重新渲染即恢复。
  function currentColWidth(colEl) {
    const inline = parseInt(colEl.style.width, 10);
    if (!isNaN(inline)) return inline;
    return Math.round(colEl.getBoundingClientRect().width);
  }

  // 返回该列为了完整显示文件名所需要的宽度；没有截断时返回 0。
  // scrollWidth 不受当前列宽影响，因此展开动画进行中也能准确测量。
  function naturalColWidth(colEl) {
    let need = 0;
    const names = colEl.querySelectorAll(".col-item .name");
    for (let i = 0; i < names.length; i++) {
      const nm = names[i];
      const item = nm.parentElement;
      if (!item || !item.offsetWidth) continue;
      if (nm.scrollWidth <= nm.clientWidth + 1) continue;
      const w = nm.scrollWidth + (item.offsetWidth - nm.clientWidth);
      if (w > need) need = w;
    }
    return need;
  }

  function clearPeekTimers() {
    clearTimeout(peekTimer);
    peekTimer = null;
    clearTimeout(peekRestoreTimer);
    peekRestoreTimer = null;
  }

  function restorePeek(instant) {
    clearTimeout(peekRestoreTimer);
    peekRestoreTimer = null;
    if (!peekState) return;
    const st = peekState;
    peekState = null;
    hideNameTip();
    if (!st.colEl || !st.colEl.isConnected) return;
    if (instant) st.colEl.classList.add("no-col-anim");
    st.colEl.style.width = st.prevWidth;
    st.colEl.style.flex = st.prevFlex;
    if (instant) {
      // 强制先落回基础宽度，再恢复过渡，避免从展开宽度慢慢收回
      void st.colEl.offsetWidth;
      requestAnimationFrame(function () { st.colEl.classList.remove("no-col-anim"); });
    }
  }

  function schedulePeek(colEl) {
    // 回到同一列时取消收起；切到别的列则让旧列的收起计时继续走，
    // 避免“A→B 快速划过、B 还没展开就离开”时 A 永远停在大宽度。
    if (peekState && peekState.colEl === colEl) {
      clearTimeout(peekRestoreTimer);
      peekRestoreTimer = null;
    }
    clearTimeout(peekTimer);
    peekTimer = setTimeout(function () {
      peekTimer = null;
      if (!colEl.isConnected || colDrag) return;
      if (!els.overlay.classList.contains("hidden")) return;
      if (!els.ctxMenu.classList.contains("hidden")) return;
      // 指针停在列边上时不要触发：用户多半是来调宽度的
      if (colEl.querySelector(".col-resizer:hover")) return;
      const need = naturalColWidth(colEl);
      if (!need) return;
      const base = currentColWidth(colEl);
      if (need <= base + 4) return;
      const colRect = colEl.getBoundingClientRect();
      const wrapRect = els.columns.getBoundingClientRect();
      const avail = Math.floor(wrapRect.right - colRect.left - 16);
      const target = Math.min(PEEK_MAX_W, avail, Math.ceil(need) + 8);
      if (!(target > base + 4)) return;
      // 只保留一个临时展开列；切换列时立即收起旧的，避免两列同时撑开
      if (peekState && peekState.colEl !== colEl) restorePeek(true);
      peekState = {
        colEl: colEl,
        prevWidth: colEl.style.width,
        prevFlex: colEl.style.flex
      };
      setColWidth(colEl, target);
    }, PEEK_DELAY);
  }

  function schedulePeekRestore(colEl) {
    clearTimeout(peekTimer);
    peekTimer = null;
    if (!peekState || peekState.colEl !== colEl) return;
    clearTimeout(peekRestoreTimer);
    peekRestoreTimer = setTimeout(function () {
      peekRestoreTimer = null;
      restorePeek(false);
    }, PEEK_RESTORE_DELAY);
  }

  // 列马上要重建：只清状态，不再操作即将移除的 DOM
  function resetHoverState() {
    clearPeekTimers();
    peekState = null;
    hideNameTip();
  }

  function cancelHoverImmediately() {
    clearTimeout(peekTimer);
    peekTimer = null;
    restorePeek(true);
    hideNameTip();
  }

  function hideNameTip() {
    clearTimeout(tipTimer);
    tipTimer = null;
    if (!els.nameTip) return;
    els.nameTip.classList.remove("show");
    els.nameTip.setAttribute("aria-hidden", "true");
  }

  function showNameTip(rowEl, text) {
    const tip = els.nameTip;
    if (!tip || !text) return;
    tip.textContent = text;
    tip.classList.remove("show");
    // 先放到左上角量出尺寸，再定位，避免从上一行位置滑过来
    tip.style.left = "0px";
    tip.style.top = "0px";
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const r = rowEl.getBoundingClientRect();
    let left = r.left + 8;
    left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
    let top = r.bottom + TIP_GAP;
    if (top + th > window.innerHeight - 8) top = r.top - th - TIP_GAP;
    top = Math.max(8, top);
    tip.style.left = Math.round(left) + "px";
    tip.style.top = Math.round(top) + "px";
    tip.classList.add("show");
    tip.setAttribute("aria-hidden", "false");
  }

  function scheduleNameTip(rowEl, nameEl) {
    hideNameTip();
    tipTimer = setTimeout(function () {
      tipTimer = null;
      if (!rowEl.isConnected || !nameEl.isConnected) return;
      if (nameEl.clientWidth <= 0) return;
      // 悬浮展开可能已经让文件名完整显示，此时不再弹 tooltip
      if (nameEl.scrollWidth <= nameEl.clientWidth + 1) return;
      if (!els.overlay.classList.contains("hidden")) return;
      showNameTip(rowEl, nameEl.textContent);
    }, TIP_DELAY);
  }

  function toast(msg, isErr) {
    clearTimeout(toastTimer);
    els.toast.textContent = "";
    els.toast.className = "toast" + (isErr ? " err" : "");
    els.toast.appendChild(icon(isErr ? "i-close" : "i-check")).classList.add("t-ic");
    const sp = document.createElement("span");
    sp.textContent = msg;
    els.toast.appendChild(sp);
    els.toast.classList.add("show");
    toastTimer = setTimeout(function () { els.toast.classList.remove("show"); }, 2200);
  }

  // ============================================================
  // 配置加载 / 持久化
  // ============================================================
  function defaultSettings() {
    return { showFiles: true, showHidden: false, colWidth: 212, lastPath: "", colWidths: {} };
  }

  // 读取时也收紧一次字段，避免历史脏数据把页面带崩；保存时 preload 还会再校验。
  function normalizeSettings(raw) {
    const out = defaultSettings();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    if (typeof raw.showFiles === "boolean") out.showFiles = raw.showFiles;
    if (typeof raw.showHidden === "boolean") out.showHidden = raw.showHidden;
    const width = parseInt(raw.colWidth, 10);
    if (!isNaN(width)) out.colWidth = Math.max(MIN_COL_W, Math.min(MAX_COL_W, width));
    if (typeof raw.lastPath === "string") out.lastPath = raw.lastPath;
    if (raw.colWidths && typeof raw.colWidths === "object" && !Array.isArray(raw.colWidths)) {
      Object.keys(raw.colWidths).slice(0, MAX_COL_WIDTHS).forEach(function (key) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") return;
        const w = parseInt(raw.colWidths[key], 10);
        if (!isNaN(w)) out.colWidths[key] = Math.max(MIN_COL_W, Math.min(MAX_COL_W, w));
      });
    }
    return out;
  }

  function normalizeLoadedConfig(doc) {
    const src = doc && typeof doc === "object" ? doc : {};
    const anchors = [];
    const seen = new Set();
    (Array.isArray(src.anchors) ? src.anchors : []).forEach(function (a) {
      if (!a || typeof a !== "object") return;
      const pathValue = typeof a.path === "string" ? normalizePath(a.path) : "";
      if (!pathValue || !isAbsolutePath(pathValue)) {
        console.warn("[dirnav] 忽略路径无效的书签：" + (a && a.path));
        return;
      }
      let id = typeof a.id === "string" && a.id.trim() ? a.id.trim() : uid();
      while (seen.has(id)) id = uid();
      seen.add(id);
      anchors.push({
        id: id,
        name: typeof a.name === "string" ? a.name : "",
        path: pathValue,
        color: typeof a.color === "string" && /^#[0-9a-fA-F]{6}$/.test(a.color)
          ? a.color : BOOKMARK_COLORS[0],
        pinned: a.pinned === true,
        order: typeof a.order === "number" && isFinite(a.order) ? a.order : anchors.length,
        createdAt: typeof a.createdAt === "number" && isFinite(a.createdAt) ? a.createdAt : 0,
        lastVisited: typeof a.lastVisited === "number" && isFinite(a.lastVisited) ? a.lastVisited : 0
      });
    });

    return {
      _id: CONFIG_ID,
      version: 1,
      anchors: anchors,
      settings: normalizeSettings(src.settings)
    };
  }

  async function loadConfig() {
    let doc = null;
    try { doc = services.getConfig(); } catch (e) { doc = null; }
    const hadAnchors = !!(doc && Array.isArray(doc.anchors));
    config = normalizeLoadedConfig(doc);
    if (!hadAnchors) saveConfig(); // 首次运行/数据损坏：写入一份空配置作为基准
    applySettingsToUI();
  }

  function saveConfig() {
    if (!config) return false;
    // 立即保存（书签/设置/列宽）时，取消还没落盘的 lastPath 延迟保存。
    if (lastPathTimer !== null) {
      clearTimeout(lastPathTimer);
      lastPathTimer = null;
    }
    try {
      const res = services.saveConfig({ anchors: config.anchors, settings: config.settings });
      if (res && res.ok) return true;
      if (res && res.error) console.warn("[dirnav] 配置保存失败：" + res.error);
      else console.warn("[dirnav] 配置保存失败（未知原因）");
    } catch (e) {
      console.warn("[dirnav] 配置保存异常：" + ((e && e.message) || String(e)));
    }
    return false;
  }

  // lastPath 只是「下次从哪继续」的提示，不需要在点击路径上同步写库。
  // 延迟到渲染完成后再保存；关闭/刷新/隐藏窗口时用 flush 补一笔。
  function scheduleSaveLastPath() {
    if (lastPathTimer !== null) clearTimeout(lastPathTimer);
    lastPathTimer = setTimeout(function () {
      lastPathTimer = null;
      saveConfig();
    }, 200);
  }

  function flushPendingSave() {
    if (lastPathTimer === null) return;
    clearTimeout(lastPathTimer);
    lastPathTimer = null;
    saveConfig();
  }

  function markVisited(p) {
    if (!p) return;
    config.settings.lastPath = p;
    scheduleSaveLastPath();
  }

  function applySettingsToUI() {
    const s = config.settings;
    els.setShowFiles.checked = s.showFiles !== false;
    els.setShowHidden.checked = !!s.showHidden;
    els.setColWidth.value = s.colWidth || 212;
    els.setColWidthValue.textContent = (s.colWidth || 212) + " px";
    document.documentElement.style.setProperty("--col-w", (s.colWidth || 212) + "px");
  }

  // ============================================================
  // 书签
  // ============================================================
  function renderBookmarks() {
    els.bmList.innerHTML = "";
    const rootPath = chain.length ? chain[0].path : null;
    config.anchors.forEach(function (a) {
      const item = document.createElement("div");
      item.className = "bm-item";
      item.dataset.id = a.id;
      item.draggable = true;
      if (rootPath && normPath(a.path) === normPath(rootPath)) item.classList.add("selected");

      const dot = document.createElement("span");
      dot.className = "bm-dot";
      dot.style.background = a.color || BOOKMARK_COLORS[0];
      const name = document.createElement("span");
      name.className = "bm-name";
      name.textContent = a.name || basename(a.path);
      name.title = a.path;

      item.appendChild(dot);
      item.appendChild(name);
      if (a.pinned) {
        const pin = icon("i-pin");
        pin.classList.add("bm-pin");
        item.appendChild(pin);
      }

      item.title = "单击导航 · 双击在资源管理器中打开";
      item.addEventListener("click", function () { navigateTo(a.path); });
      // 双击不再等待 250ms 消歧：第一次单击已经导航，双击只是额外打开资源管理器，
      // 这样单击保持即时响应，同时满足 PRD F2。
      item.addEventListener("dblclick", function () {
        clearTimeout(clickTimer);
        clickTimer = null;
        openPath(a.path);
      });
      item.addEventListener("contextmenu", function (e) { openContextMenu(e, { kind: "bookmark", anchor: a }); });
      item.addEventListener("dragstart", function (e) { onBmDragStart(e, a); });
      item.addEventListener("dragover", function (e) { onBmDragOver(e, item); });
      item.addEventListener("drop", function (e) { onBmDrop(e, a); });
      item.addEventListener("dragend", clearDragState);

      els.bmList.appendChild(item);
    });
    els.bmCount.textContent = config.anchors.length ? config.anchors.length + " 个" : "";
  }

  let dragId = null;
  function onBmDragStart(e, a) {
    dragId = a.id;
    e.dataTransfer.effectAllowed = "move";
    try { e.dataTransfer.setData("text/plain", a.id); } catch (err) { /* 忽略 */ }
    const el = e.target && e.target.closest ? e.target.closest(".bm-item") : null;
    if (el) el.classList.add("dragging");
  }
  function onBmDragOver(e, item) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    clearDragOver();
    item.classList.add("drag-over");
  }
  function onBmDrop(e, target) {
    e.preventDefault();
    const fromId = dragId;
    clearDragState();
    if (!fromId || fromId === target.id) return;
    const fromIdx = config.anchors.findIndex(function (a) { return a.id === fromId; });
    const toIdx = config.anchors.findIndex(function (a) { return a.id === target.id; });
    if (fromIdx < 0 || toIdx < 0) return;
    const moved = config.anchors.splice(fromIdx, 1)[0];
    config.anchors.splice(toIdx, 0, moved);
    saveConfig();
    renderBookmarks();
  }
  function clearDragOver() {
    els.bmList.querySelectorAll(".drag-over").forEach(function (el) { el.classList.remove("drag-over"); });
  }
  function clearDragState() {
    dragId = null;
    clearDragOver();
    els.bmList.querySelectorAll(".dragging").forEach(function (el) { el.classList.remove("dragging"); });
  }

  function togglePin(id) {
    const idx = config.anchors.findIndex(function (a) { return a.id === id; });
    if (idx < 0) return;
    const a = config.anchors[idx];
    if (a.pinned) {
      a.pinned = false;
    } else {
      a.pinned = true;
      config.anchors.splice(idx, 1);
      config.anchors.unshift(a);
    }
    saveConfig();
    renderBookmarks();
  }

  function deleteBookmark(id) {
    config.anchors = config.anchors.filter(function (a) { return a.id !== id; });
    saveConfig();
    renderBookmarks();
    toast("书签已删除");
  }

  // ============================================================
  // 导航（Miller 列）
  // ============================================================
  async function navigateTo(targetPath, highlightName) {
    if (!config) return;
    const seq = ++navSeq;
    clearTimeout(clickTimer);
    clickTimer = null;
    const p = targetPath === DRIVES ? DRIVES : normalizePath(targetPath);
    if (!p) return;
    chain = [];
    selIndex = -1;
    clearFilter();
    if (p === DRIVES) {
      chain.push({ path: DRIVES, name: "此电脑", items: [], error: null, truncated: 0 });
    } else {
      chain.push({ path: p, name: basename(p), items: [], error: null, truncated: 0 });
      // 记录书签访问时间
      const a = config.anchors.find(function (x) { return normPath(x.path) === normPath(p); });
      if (a) a.lastVisited = Date.now();
    }
    await loadColumn(0);
    if (seq !== navSeq) return; // 已有更新的导航，丢弃本次结果
    renderAll();
    markVisited(p);
    if (highlightName) highlightItem(highlightName);
  }

  async function descend(item, colIndex) {
    if (!item || !item.isDir) return;
    const seq = ++navSeq;
    clearTimeout(clickTimer);
    clickTimer = null;
    chain = chain.slice(0, colIndex + 1);
    chain.push({ path: item.path, name: item.name, items: [], error: null, truncated: 0 });
    selIndex = -1;
    clearFilter();
    await loadColumn(chain.length - 1);
    if (seq !== navSeq) return; // 快速点了别处，别让旧列覆盖新导航
    renderAll();
    markVisited(item.path);
  }

  async function goUp() {
    clearTimeout(clickTimer);
    clickTimer = null;
    clearFilter();
    if (chain.length > 1) {
      chain.pop();
      selIndex = -1;
      renderAll();
      markVisited(currentPath());
      return;
    }
    const cur = currentPath();
    if (!cur || cur === DRIVES) { renderColumns(); return; }
    const parts = splitPath(cur);
    if (parts.length > 1) {
      await navigateTo(parts[parts.length - 2].path);
    }
  }

  function showDrives() {
    navigateTo(DRIVES);
  }

  function openInExplorerCurrent() {
    const cur = currentPath();
    if (!cur || cur === DRIVES) return;
    openPath(cur);
  }

  // 打开路径：preload 统一做绝对路径/存在性校验，可执行文件由 preload 原生确认。
  async function openPath(p) {
    if (!p) return;
    let res;
    try {
      res = services.openPath(p);
    } catch (e) {
      toast("打开失败：" + ((e && e.message) || String(e)), true);
      return;
    }
    if (!res || res.ok !== false) return;

    if (res.reason === "need-confirm") {
      if (typeof services.confirmOpen !== "function") {
        toast("当前桥接层不支持安全确认，已阻止打开可执行文件", true);
        return;
      }
      try {
        // preload 自己弹原生确认框；渲染层无法用布尔值绕过。
        res = await services.confirmOpen(p);
      } catch (e) {
        toast("打开失败：" + ((e && e.message) || String(e)), true);
        return;
      }
      if (res && res.ok === true) return;
      if (!res) {
        toast("打开失败：桥接层没有返回确认结果", true);
        return;
      }
      if (res.reason === "cancelled") return;
    }

    if (res.reason === "missing") {
      toast("路径不存在或已失效：" + (res.path || p), true);
      return;
    }
    toast("打开失败：" + (res.message || "无法打开该路径"), true);
  }

  // 在资源管理器中定位；失败时给出明确提示，避免「点了没反应」。
  function revealItem(p) {
    if (!p) return;
    let res;
    try {
      res = services.showItem(p);
    } catch (e) {
      toast("定位失败：" + ((e && e.message) || String(e)), true);
      return;
    }
    if (res && res.ok === false) {
      toast("定位失败：" + (res.message || "路径不存在或已失效"), true);
    }
  }

  // 加载第 idx 列的内容：readDir 只给原始条目，过滤/排序/拼路径都在这里做。
  async function loadColumn(idx) {
    const col = chain[idx];
    if (!col) return;
    col.error = null;
    col.truncated = 0;
    try {
      const res = col.path === DRIVES
        ? { ok: true, items: services.listDrives() }
        : services.readDir(col.path, { files: config.settings.showFiles !== false });
      if (!res || !res.ok) {
        col.error = (res && res.message) || "无法访问该目录";
        return;
      }

      const settings = config.settings;
      let items = (res.items || []).map(function (raw) {
        return {
          name: String(raw.name == null ? "" : raw.name),
          isDir: !!raw.isDir,
          isFile: !!raw.isFile,
          isLink: !!raw.isLink,
          isDrive: !!raw.isDrive,
          path: raw.path ? normalizePath(raw.path) : joinPath(col.path, raw.name)
        };
      }).filter(function (it) {
        if (!it.name) return false;
        if (!settings.showFiles && it.isFile) return false;
        if (!settings.showHidden && it.name.charAt(0) === ".") return false;
        if (!settings.showHidden && isDenylisted(it.name)) return false;
        return true;
      });

      items = sortDirItems(items);
      if (items.length > MAX_ITEMS) {
        col.truncated = items.length - MAX_ITEMS;
        items = items.slice(0, MAX_ITEMS);
      }
      col.items = items;
    } catch (e) {
      col.error = (e && e.message) || String(e);
    }
  }

  function highlightItem(name) {
    if (!chain.length) return;
    const items = getVisibleItems(chain.length - 1);
    const idx = items.findIndex(function (it) { return it.name === name; });
    if (idx >= 0) {
      selIndex = idx;
      renderColumns();
      scrollSelectedIntoView();
    }
  }

  // ============================================================
  // 渲染
  // ============================================================
  function renderAll() {
    renderColumns();
    renderBreadcrumb();
    renderBookmarks();
    updateStatus();
    updateToolbar();
  }

  function getVisibleItems(colIndex) {
    const col = chain[colIndex];
    if (!col || col.error) return [];
    return (colIndex === chain.length - 1) ? filterItems(col.items) : col.items;
  }

  function filterItems(items) {
    if (!filterText) return items;
    const q = filterText.toLowerCase();
    return items.filter(function (it) { return String(it.name).toLowerCase().indexOf(q) >= 0; });
  }

  let prevChainLen = 0;
  function renderColumns() {
    const wrap = els.columns;
    resetHoverState();
    wrap.innerHTML = "";
    if (!chain.length) {
      els.emptyState.classList.remove("hidden");
      return;
    }
    els.emptyState.classList.add("hidden");

    chain.forEach(function (col, i) {
      const colEl = document.createElement("div");
      colEl.className = "col";
      const saved = savedColWidth(col.path);
      if (saved) setColWidth(colEl, saved);

      const head = document.createElement("div");
      head.className = "col-head";
      head.title = col.path;
      const hIcon = icon(col.path === DRIVES ? "i-computer" : "i-folder");
      hIcon.classList.add("ch-ic");
      const hName = document.createElement("span");
      hName.textContent = col.name;
      head.appendChild(hIcon);
      head.appendChild(hName);
      colEl.appendChild(head);

      const list = document.createElement("div");
      list.className = "col-list";

      if (col.error) {
        const err = document.createElement("div");
        err.className = "col-item error-row";
        err.textContent = "无法访问：" + col.error;
        list.appendChild(err);
      } else {
        const items = (i === chain.length - 1) ? filterItems(col.items) : col.items;
        if (!items.length) {
          const empty = document.createElement("div");
          empty.className = "col-item";
          empty.style.color = "var(--text-3)";
          empty.style.cursor = "default";
          empty.textContent = "（空目录）";
          list.appendChild(empty);
        } else {
          items.forEach(function (item, idx) {
            list.appendChild(buildItem(item, i, idx));
          });
        }
      }

      colEl.appendChild(list);
      colEl.appendChild(buildColResizer(colEl, col));
      // 悬停列：稍作停留后临时展开，完整显示最长的文件名
      colEl.addEventListener("mouseenter", function () { schedulePeek(colEl); });
      colEl.addEventListener("mouseleave", function () { schedulePeekRestore(colEl); });
      wrap.appendChild(colEl);
    });

    // 只有"又开了一列"时才横向滚到最右，避免过滤/键盘移动时视口乱跳
    if (chain.length > prevChainLen) {
      requestAnimationFrame(function () { wrap.scrollLeft = wrap.scrollWidth; });
    }
    prevChainLen = chain.length;
  }

  function buildItem(item, colIndex, idx) {
    const el = document.createElement("div");
    el.className = "col-item";
    if (colIndex === chain.length - 1 && idx === selIndex) el.classList.add("selected");

    const ic = icon(item.isDrive ? "i-drive" : (item.isDir ? "i-folder" : "i-file"));
    ic.classList.add("ci-ic");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = item.name;
    el.appendChild(ic);
    el.appendChild(name);

    // 文件名被截断时，悬停片刻显示完整名称（展开后仍放不下才出现）
    el.addEventListener("mouseenter", function () { scheduleNameTip(el, name); });
    el.addEventListener("mouseleave", hideNameTip);

    el.addEventListener("click", function () {
      clearTimeout(clickTimer);
      clickTimer = setTimeout(function () {
        clickTimer = null;
        if (item.isDir) descend(item, colIndex);
        else openPath(item.path);
      }, DBLCLICK_MS);
    });
    el.addEventListener("dblclick", function () {
      clearTimeout(clickTimer);
      clickTimer = null;
      openPath(item.path); // 目录→资源管理器打开；文件→打开
    });
    el.addEventListener("contextmenu", function (e) {
      openContextMenu(e, { kind: (item.isDir ? "dir" : "file"), item: item, colIndex: colIndex });
    });
    return el;
  }

  function renderBreadcrumb() {
    const bc = els.breadcrumb;
    bc.innerHTML = "";
    if (!chain.length) return;
    const lastPath = chain[chain.length - 1].path;
    if (lastPath === DRIVES) {
      bc.appendChild(makeCrumb("此电脑", DRIVES, true, true));
      return;
    }
    const parts = splitPath(lastPath);
    const rootPath = chain[0].path;
    parts.forEach(function (seg, i) {
      const isRoot = seg.path === rootPath;
      const isLast = i === parts.length - 1;
      bc.appendChild(makeCrumb(seg.name, seg.path, isRoot, isLast));
      if (i < parts.length - 1) {
        const sep = icon("i-chev");
        sep.classList.add("crumb-sep");
        bc.appendChild(sep);
      }
    });
  }

  function makeCrumb(name, p, isRoot, isLast) {
    const wrap = document.createElement("span");
    wrap.className = "crumb";
    const btn = document.createElement("button");
    btn.className = "crumb-btn" + (isRoot ? " root" : "") + (isLast ? " cur" : "");
    if (!isLast) {
      const ic = icon("i-folder");
      ic.classList.add("crumb-ic");
      btn.appendChild(ic);
    }
    const nm = document.createElement("span");
    nm.className = "crumb-name";
    nm.textContent = name;
    nm.title = p;
    btn.appendChild(nm);
    if (!isLast) {
      btn.addEventListener("click", function () { navigateTo(p); });
    }
    btn.addEventListener("contextmenu", function (e) {
      openContextMenu(e, { kind: "crumb", path: p });
    });
    wrap.appendChild(btn);
    return wrap;
  }

  function updateStatus() {
    if (!chain.length) { els.stTotal.textContent = ""; els.stDetail.textContent = ""; return; }
    const last = chain[chain.length - 1];
    if (last.error) {
      els.stTotal.textContent = "";
      els.stDetail.textContent = last.error;
      return;
    }
    const items = getVisibleItems(chain.length - 1);
    const n = items.length;
    const dirs = items.filter(function (i) { return i.isDir; }).length;
    const files = n - dirs;
    els.stTotal.textContent = n + " 项";
    let detail = "";
    if (dirs) detail += dirs + " 目录";
    if (files) detail += (detail ? " · " : "") + files + " 文件";
    if (filterText) detail += (detail ? " · " : "") + "筛选命中 " + n + " 项";
    if (last.truncated) detail += "（仅显示前 " + MAX_ITEMS + " 项）";
    els.stDetail.textContent = detail;
  }

  function updateToolbar() {
    els.upBtn.disabled = !chain.length;
    els.openInExplorer.disabled = !chain.length || currentPath() === DRIVES;
  }

  // ============================================================
  // 过滤
  // ============================================================
  function setFilter(v) {
    filterText = v;
    selIndex = -1;
    renderColumns();
    updateStatus();
  }

  function clearFilter() {
    filterText = "";
    els.filter.value = "";
  }

  // ============================================================
  // 键盘导航
  // ============================================================
  function moveSelection(delta) {
    const idx = chain.length - 1;
    if (idx < 0) return;
    const items = getVisibleItems(idx);
    if (!items.length) return;
    if (selIndex < 0) selIndex = 0;
    else selIndex = Math.max(0, Math.min(items.length - 1, selIndex + delta));
    renderColumns();
    scrollSelectedIntoView();
  }

  function activateSelection() {
    const idx = chain.length - 1;
    if (idx < 0) return;
    const items = getVisibleItems(idx);
    const item = items[selIndex];
    if (!item) return;
    if (item.isDir) descend(item, idx);
    else openPath(item.path);
  }

  function scrollSelectedIntoView() {
    const sel = els.columns.querySelector(".col-item.selected");
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: "nearest" });
  }

  // ============================================================
  // 右键菜单
  // ============================================================
  function openContextMenu(e, target) {
    e.preventDefault();
    hideNameTip();
    contextTarget = target;
    const menu = els.ctxMenu;
    menu.innerHTML = "";
    buildContextItems(target).forEach(function (it) {
      if (it === "---") {
        const sep = document.createElement("div");
        sep.className = "ctx-sep";
        menu.appendChild(sep);
        return;
      }
      const row = document.createElement("div");
      row.className = "ctx-item" + (it.danger ? " danger" : "");
      const ic = icon(it.iconId || "i-file");
      ic.classList.add("ctx-ic");
      const sp = document.createElement("span");
      sp.textContent = it.label;
      row.appendChild(ic);
      row.appendChild(sp);
      row.addEventListener("click", function () { hideContextMenu(); it.action(); });
      menu.appendChild(row);
    });
    menu.classList.remove("hidden");
    const rect = menu.getBoundingClientRect();
    let x = e.clientX, y = e.clientY;
    if (x + rect.width > window.innerWidth) x = window.innerWidth - rect.width - 4;
    if (y + rect.height > window.innerHeight) y = window.innerHeight - rect.height - 4;
    menu.style.left = Math.max(0, x) + "px";
    menu.style.top = Math.max(0, y) + "px";
  }

  function hideContextMenu() {
    els.ctxMenu.classList.add("hidden");
    contextTarget = null;
  }

  function buildContextItems(target) {
    const items = [];
    if (target.kind === "dir") {
      items.push({ label: "打开", iconId: "i-folder", action: function () { descend(target.item, target.colIndex); } });
      items.push({ label: "在资源管理器中打开", iconId: "i-open", action: function () { openPath(target.item.path); } });
      items.push({ label: "在资源管理器中定位", iconId: "i-open", action: function () { revealItem(target.item.path); } });
      items.push("---");
      items.push({ label: "复制路径", iconId: "i-copy", action: function () { services.copyText(target.item.path); toast("已复制路径"); } });
      items.push({ label: "添加为书签", iconId: "i-plus", action: function () { openBookmarkModal(null, target.item.path, target.item.name); } });
    } else if (target.kind === "file") {
      items.push({ label: "打开", iconId: "i-open", action: function () { openPath(target.item.path); } });
      items.push({ label: "在资源管理器中定位", iconId: "i-open", action: function () { revealItem(target.item.path); } });
      items.push("---");
      items.push({ label: "复制路径", iconId: "i-copy", action: function () { services.copyText(target.item.path); toast("已复制路径"); } });
    } else if (target.kind === "bookmark") {
      const a = target.anchor;
      items.push({ label: "打开", iconId: "i-folder", action: function () { navigateTo(a.path); } });
      items.push({ label: "在资源管理器中打开", iconId: "i-open", action: function () { openPath(a.path); } });
      items.push({ label: "在资源管理器中定位", iconId: "i-open", action: function () { revealItem(a.path); } });
      items.push("---");
      items.push({ label: "复制路径", iconId: "i-copy", action: function () { services.copyText(a.path); toast("已复制路径"); } });
      items.push({ label: "编辑", iconId: "i-edit", action: function () { openBookmarkModal(a.id); } });
      items.push({ label: a.pinned ? "取消置顶" : "置顶", iconId: "i-pin", action: function () { togglePin(a.id); } });
      items.push("---");
      items.push({ label: "删除", iconId: "i-trash", danger: true, action: function () { deleteBookmark(a.id); } });
    } else if (target.kind === "crumb") {
      items.push({ label: "复制路径", iconId: "i-copy", action: function () { services.copyText(target.path); toast("已复制路径"); } });
    }
    return items;
  }

  // ============================================================
  // 书签弹窗
  // ============================================================
  function buildSwatches() {
    els.swatches.innerHTML = "";
    BOOKMARK_COLORS.forEach(function (c) {
      const s = document.createElement("div");
      s.className = "swatch";
      s.style.background = c;
      s.dataset.color = c;
      if (c === selectedColor) s.classList.add("sel");
      s.addEventListener("click", function () {
        selectedColor = c;
        els.swatches.querySelectorAll(".swatch").forEach(function (x) { x.classList.remove("sel"); });
        s.classList.add("sel");
      });
      els.swatches.appendChild(s);
    });
  }

  function openBookmarkModal(id, presetPath, presetName) {
    editingBookmarkId = id || null;
    if (id) {
      const a = config.anchors.find(function (x) { return x.id === id; });
      if (!a) return;
      els.bmTitle.textContent = "编辑书签";
      els.bmPath.value = a.path;
      els.bmName.value = a.name || "";
      selectedColor = a.color || BOOKMARK_COLORS[0];
    } else {
      els.bmTitle.textContent = "添加书签";
      const cur = currentPath();
      els.bmPath.value = presetPath || (cur && cur !== DRIVES ? cur : "");
      els.bmName.value = presetName || "";
      selectedColor = BOOKMARK_COLORS[0];
    }
    buildSwatches();
    els.bmPathHint.textContent = "";
    els.bmPathHint.classList.remove("ok");
    showOverlay(els.bookmarkModal);
    setTimeout(function () { els.bmPath.focus(); }, 50);
  }

  function saveBookmarkFromModal() {
    const raw = els.bmPath.value.trim();
    if (!raw) { els.bmPathHint.textContent = "请输入路径"; return; }
    if (!isAbsolutePath(raw)) {
      els.bmPathHint.textContent = "请输入绝对路径，例如 C:\\Users\\you\\Work";
      return;
    }
    const p = normalizePath(raw);
    let st;
    try { st = services.stat(p); } catch (e) { st = { exists: false }; }
    if (!st || !st.exists || !st.isDir) {
      els.bmPathHint.textContent = "目录不存在或不是文件夹";
      return;
    }
    const name = els.bmName.value.trim() || basename(p);
    const isAdd = !editingBookmarkId;
    if (editingBookmarkId) {
      const a = config.anchors.find(function (x) { return x.id === editingBookmarkId; });
      if (a) {
        a.path = p; a.name = name; a.color = selectedColor;
      } else {
        els.bmPathHint.textContent = "该书签已不存在，请重新添加";
        return;
      }
    } else {
      const dup = config.anchors.find(function (x) { return normPath(x.path) === normPath(p); });
      if (dup) {
        els.bmPathHint.textContent = "该目录已在书签里：" + (dup.name || dup.path);
        return;
      }
      config.anchors.push({
        id: uid(), name: name, path: p, color: selectedColor,
        pinned: false, order: config.anchors.length,
        createdAt: Date.now(), lastVisited: Date.now()
      });
    }
    saveConfig();
    renderBookmarks();
    closeOverlay();
    toast(isAdd ? "书签已添加" : "书签已更新");
    if (isAdd) navigateTo(p);
  }

  // 快速收藏用的默认颜色：优先补一个还没用过的颜色，用完了就轮换
  function nextBookmarkColor() {
    const used = config.anchors.map(function (a) { return a.color; });
    for (let i = 0; i < BOOKMARK_COLORS.length; i++) {
      if (used.indexOf(BOOKMARK_COLORS[i]) < 0) return BOOKMARK_COLORS[i];
    }
    return BOOKMARK_COLORS[config.anchors.length % BOOKMARK_COLORS.length];
  }

  // 把当前资源管理器目录直接加入书签；openNamedModal 为 true 时保留命名弹窗
  async function collectCurrentFolderBookmark(openNamedModal) {
    let raw = "";
    try { raw = await services.getCurrentFolder(); } catch (e) { raw = ""; }
    const p = normalizePath(String(raw == null ? "" : raw).trim());

    if (openNamedModal) {
      const valid = p && isAbsolutePath(p) ? p : "";
      openBookmarkModal(null, valid, valid ? basename(valid) : "");
      return;
    }
    if (!p) {
      toast("未能获取当前资源管理器目录（请先打开一个资源管理器窗口）", true);
      return;
    }
    if (!isAbsolutePath(p)) {
      toast("当前路径不是有效文件夹", true);
      return;
    }

    let st;
    try { st = services.stat(p); } catch (e) { st = { exists: false }; }
    if (!st || !st.exists || !st.isDir) {
      toast("当前路径不是有效文件夹", true);
      return;
    }

    const dup = config.anchors.find(function (a) { return normPath(a.path) === normPath(p); });
    if (dup) {
      toast("已在书签中：" + (dup.name || basename(dup.path)));
      return;
    }

    const bookmark = {
      id: uid(), name: basename(p), path: p, color: nextBookmarkColor(),
      pinned: false, order: config.anchors.length,
      createdAt: Date.now(), lastVisited: Date.now()
    };
    config.anchors.push(bookmark);
    saveConfig();
    renderBookmarks();
    toast("已收藏：" + bookmark.name);
  }

  // ============================================================
  // 设置弹窗
  // ============================================================
  function openSettings() {
    applySettingsToUI();
    showOverlay(els.settingsModal);
  }

  async function applySettings() {
    const prevWidth = config.settings.colWidth;
    const nextWidth = parseInt(els.setColWidth.value, 10) || 212;
    config.settings.showFiles = els.setShowFiles.checked;
    config.settings.showHidden = els.setShowHidden.checked;
    config.settings.colWidth = nextWidth;
    // 默认列宽改变时，清掉逐列拖动出来的覆盖值，让新默认值整体生效
    if (nextWidth !== prevWidth) config.settings.colWidths = {};
    saveConfig();
    applySettingsToUI();
    closeOverlay();
    // 重新加载所有列以应用 showFiles / showHidden
    for (let i = 0; i < chain.length; i++) {
      await loadColumn(i);
    }
    renderAll();
  }

  // ============================================================
  // 弹层通用
  // ============================================================
  function showOverlay(modal) {
    cancelHoverImmediately();
    els.overlay.classList.remove("hidden");
    els.bookmarkModal.classList.add("hidden");
    els.settingsModal.classList.add("hidden");
    modal.classList.remove("hidden");
  }
  function closeOverlay() {
    els.overlay.classList.add("hidden");
  }

  // ============================================================
  // 事件绑定
  // ============================================================
  function bindEvents() {
    // 工具栏
    els.upBtn.addEventListener("click", goUp);
    els.openInExplorer.addEventListener("click", openInExplorerCurrent);
    els.settingsBtn.addEventListener("click", openSettings);
    els.addCurrentBtn.addEventListener("click", function (e) {
      // 普通点击直接收藏；Shift+点击保留命名弹窗
      collectCurrentFolderBookmark(!!e.shiftKey);
    });
    // 侧栏
    els.addBtn.addEventListener("click", function () { openBookmarkModal(null); });
    els.thisPcBtn.addEventListener("click", showDrives);
    els.emptyAdd.addEventListener("click", function () { openBookmarkModal(null); });
    // 过滤
    els.filter.addEventListener("input", function () { setFilter(els.filter.value); });
    // 书签弹窗
    els.bmBrowse.addEventListener("click", function () {
      const p = services.pickFolder(els.bmPath.value.trim() || undefined);
      if (p) els.bmPath.value = p;
    });
    els.bmCurrent.addEventListener("click", async function () {
      const p = await services.getCurrentFolder();
      if (p) els.bmPath.value = p;
      else toast("未能获取当前资源管理器目录", true);
    });
    els.bmCancel.addEventListener("click", closeOverlay);
    els.bmSave.addEventListener("click", saveBookmarkFromModal);
    // 设置弹窗
    els.setCancel.addEventListener("click", closeOverlay);
    els.setDone.addEventListener("click", applySettings);
    els.setColWidth.addEventListener("input", function () {
      els.setColWidthValue.textContent = els.setColWidth.value + " px";
    });
    // 弹层点击遮罩关闭
    els.overlay.addEventListener("click", function (e) {
      if (e.target === els.overlay) closeOverlay();
    });
    // 全局
    // 全局：只拦非输入控件的右键，保留输入框里原生的复制/粘贴菜单
    document.addEventListener("contextmenu", function (e) {
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      e.preventDefault();
    });
    document.addEventListener("click", function (e) {
      if (!els.ctxMenu.classList.contains("hidden") && !els.ctxMenu.contains(e.target)) hideContextMenu();
    });
    document.addEventListener("keydown", onKeydown);
    // 悬停交互只服务于鼠标阅读：点击、滚动、窗口失焦、离开页面时收起
    document.addEventListener("pointerdown", hideNameTip, true);
    document.documentElement.addEventListener("mouseleave", hideNameTip);
    window.addEventListener("blur", hideNameTip);
    els.columns.addEventListener("scroll", hideNameTip, true);
    window.addEventListener("resize", function () {
      hideContextMenu();
      cancelHoverImmediately();
    });
    // 延迟保存的 lastPath 在刷新/关闭/窗口隐藏前补写，避免丢掉最后访问目录。
    window.addEventListener("pagehide", flushPendingSave);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") flushPendingSave();
    });
  }

  function closeWindow() {
    // 主界面运行在 uTools 主窗口里，outPlugin 才会真正收起页面；
    // window.close() 在 BrowserView 里不可靠，放在最后兜底。
    flushPendingSave();
    if (typeof services.exitPlugin === "function") { services.exitPlugin(); return; }
    try { window.close(); } catch (e) { /* 忽略 */ }
  }

  function onKeydown(e) {
    // 弹层打开时
    if (!els.overlay.classList.contains("hidden")) {
      if (e.key === "Escape") closeOverlay();
      if (e.key === "Enter" && !els.bookmarkModal.classList.contains("hidden")) {
        if (document.activeElement === els.bmPath || document.activeElement === els.bmName) {
          e.preventDefault();
          saveBookmarkFromModal();
        }
      }
      return;
    }
    // 右键菜单打开时
    if (!els.ctxMenu.classList.contains("hidden")) {
      if (e.key === "Escape") hideContextMenu();
      return;
    }
    // 过滤输入框聚焦时
    if (document.activeElement === els.filter) {
      if (e.key === "Escape") {
        els.filter.value = "";
        setFilter("");
        els.filter.blur();
      }
      return;
    }
    if (e.key === "Escape") {
      // 级联：有过滤词先清过滤，否则关闭窗口（PRD F7）
      if (filterText) {
        els.filter.value = "";
        setFilter("");
        return;
      }
      closeWindow();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      els.filter.focus();
      els.filter.select();
      return;
    }
    if (e.key === "ArrowUp") { e.preventDefault(); moveSelection(-1); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); moveSelection(1); return; }
    if (e.key === "Enter") { e.preventDefault(); activateSelection(); return; }
    if (e.key === "ArrowLeft" || e.key === "Backspace") { e.preventDefault(); goUp(); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); activateSelection(); return; }
  }

  // ============================================================
  // 启动
  // ============================================================
  // 入口目标排队在页面侧完成：preload 只负责在「还没有监听者」时暂存
  // 最新一次目标，页面就绪后再用 takePendingEntry 取走。
  function handleEntry(entry) {
    if (!entry || !entry.path) return;
    if (!appReady) {
      queuedEntry = entry;
      return;
    }
    runEntry(entry).catch(function () { /* navigateTo 自身已把错误显示在列里 */ });
  }

  async function runEntry(entry) {
    // 全局收藏指令会直接改 utools.db；页面里的 config 可能已过期，
    // 先重读再导航，避免随后的 markVisited 用旧配置覆盖掉新书签。
    if (entry.refresh) {
      await loadConfig();
      buildSwatches();
      renderBookmarks();
    }
    await navigateTo(entry.path, entry.highlight || null);
  }

  async function init() {
    if (!bridgeReady()) return;
    bindEvents();

    // 入口目标可能早于 init 到达（onPluginEnter 先于页面配置加载），
    // 先注册监听并把初始化期间的目标排进 queuedEntry。
    if (typeof services.onEntry === "function") services.onEntry(handleEntry);

    await loadConfig();
    buildSwatches();
    renderBookmarks();
    appReady = true;

    // 页面注册监听之前到达的入口已被 preload 暂存，这里取走并统一走 runEntry。
    const pending = typeof services.takePendingEntry === "function"
      ? services.takePendingEntry() : null;
    const initialEntry = queuedEntry || pending;
    queuedEntry = null;

    if (initialEntry && initialEntry.path) {
      await runEntry(initialEntry);
      return;
    }

    const params = new URLSearchParams(location.search);
    const openPath = params.get("open");
    const highlight = params.get("highlight");

    if (openPath) {
      await navigateTo(openPath, highlight || null);
    } else if (config.settings.lastPath) {
      await navigateTo(config.settings.lastPath, null);
    } else if (config.anchors.length) {
      const first = config.anchors.find(function (a) { return a.pinned; }) || config.anchors[0];
      await navigateTo(first.path, null);
    } else {
      renderAll(); // 空态：提示添加书签或浏览此电脑
    }
  }

  // ============================================================
  // 对外钩子：调试/兼容用；正式入口走 services.onEntry
  // ============================================================
  window.__dirnav = {
    open: function (p, highlight) {
      if (!p) return;
      Promise.resolve(navigateTo(p, highlight || null)).catch(function () { /* 忽略 */ });
    }
  };
  // 开发用演示桥接（仅开发仓库）复用同一套 toast 视觉
  window.__dirnavToast = toast;

  init().catch(function (e) {
    showFatal("初始化失败", (e && e.message) || String(e));
  });
})();

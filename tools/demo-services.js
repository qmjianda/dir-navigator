// ============================================================
// tools/demo-services.js —— 开发/验收用的浏览器模拟桥接层
// 作用：在没有 uTools（没有 preload 注入 window.services）时，用一棵内存
//       目录树顶替真实文件系统，方便在浏览器里检查交互与视觉。
//
// 注意：本文件属于开发工具，**不会进入发行包**：
//   - app.html 不再用 <script> 引用它（发行版缺失桥接层时直接显示错误）；
//   - tools/pack.js 的运行时文件清单里没有它，dist/ 里也不会出现；
//   - 只由 tools/ui-check.js（CDP 注入）和 tools/demo-preview.js（本地预览）
//     显式加载，且第一行就检查 window.services，绝不覆盖真实桥接。
//
// 接口形状与 app-preload.js 保持 version 2 一致；过滤/排序在 app.js 里做。
// ============================================================

(function () {
  "use strict";

  if (window.services) return; // 真实环境（uTools）下不生效

  const DRIVES_SENTINEL = "__DRIVES__";
  const DRIVE_LETTERS = ["C", "D"];
  const RISKY_EXTENSIONS = [
    ".exe", ".com", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe",
    ".js", ".jse", ".wsf", ".wsh", ".hta", ".scr", ".msi", ".msp",
    ".lnk", ".url", ".reg", ".jar",
    ".cpl", ".msc", ".pif", ".scf", ".inf", ".gadget", ".application",
    ".appref-ms", ".diagcab", ".settingcontent-ms"
  ];

  // ------------------------------------------------------------
  // 演示目录树（嵌套写，加载时展平成路径表）
  // ------------------------------------------------------------
  const C_DRIVE = {
    dirs: {
      Users: {
        dirs: {
          you: {
            dirs: {
              Work: {
                dirs: {
                  "client-2024": {
                    dirs: {
                      src: {
                        dirs: {
                          components: {
                            files: ["Button.tsx", "DataTable.tsx", "LineChart.tsx", "index.ts"]
                          },
                          utils: { files: ["format.ts", "request.ts"] },
                          assets: { files: ["logo.svg", "icons.svg"] }
                        },
                        files: ["main.tsx", "App.tsx", "vite.config.ts"]
                      },
                      docs: { files: ["需求说明.docx", "接口文档.md", "会议纪要.md"] },
                      assets: { files: ["banner.png", "mockup.png"] }
                    },
                    files: ["package.json", "tsconfig.json", ".gitignore"]
                  },
                  "client-2025": {
                    dirs: {
                      design: { files: ["首页.fig", "配色规范.md"] },
                      src: { files: ["main.ts", "router.ts"] }
                    },
                    files: [
                      "README.md",
                      "2026年度华东区渠道合作框架协议-最终签署版-v3.pdf",
                      "这是一个用于验证超长文件名在列宽展开到上限后仍然会被截断并显示悬浮提示的测试文件-2026-最终版.pdf"
                    ]
                  },
                  "内部文档": { files: ["周报 2024-W12.md", "预算.xlsx"] }
                }
              },
              Documents: {
                dirs: {
                  "合同": { files: ["2024 采购合同.pdf", "保密协议.pdf"] },
                  "发票": { files: ["1月.pdf", "2月.pdf"] }
                },
                files: ["简历.pdf", "笔记.md"]
              },
              Downloads: { files: ["setup.exe", "report.zip", "旅行照片.jpg"] },
              Pictures: {
                dirs: {
                  "截图": { files: ["截图 2024-11-20.png", "截图 2024-11-21.png"] },
                  "2024 旅行": { files: ["IMG_0412.jpg", "IMG_0413.jpg"] }
                }
              },
              Desktop: { files: ["待办.txt"] },
              AppData: { dirs: { Local: { files: ["temp.log"] } } },
              ".ssh": { files: ["config", "id_rsa"] }
            }
          },
          Public: { files: ["公共文档.txt"] }
        }
      },
      "Program Files": { dirs: { "Common Files": {} } },
      Windows: { dirs: { System32: {} } }
    },
    files: ["pagefile.sys"]
  };

  const D_DRIVE = {
    dirs: {
      "素材库": {
        dirs: {
          "图片": { files: ["hero-01.png", "hero-02.png", "纹理.jpg"] },
          "视频": { files: ["demo.mp4"] },
          "字体": { files: ["HarmonyOS Sans.ttf"] }
        },
        files: ["索引.md"]
      },
      "备份": { files: ["2023-全量.zip"] }
    }
  };

  const TREE = {}; // 归一化路径 -> { dirs:[], files:[] }

  function normKey(p) {
    let s = String(p == null ? "" : p).replace(/\//g, "\\").replace(/\\+/g, "\\");
    if (/^[A-Za-z]:$/.test(s)) s += "\\";
    if (s.length > 3 && s.endsWith("\\")) s = s.slice(0, -1);
    if (/^[A-Za-z]:\\$/.test(s)) s = s.slice(0, 2) + "\\";
    return s.toLowerCase();
  }

  function naturalCompare(a, b) {
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  }

  function join(dirPath, name) {
    const base = String(dirPath || "");
    return base.endsWith("\\") ? base + name : base + "\\" + name;
  }

  function isAbsolute(p) {
    return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(String(p || ""));
  }

  function extname(p) {
    const base = String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";
    const i = base.lastIndexOf(".");
    return i > 0 ? base.slice(i).toLowerCase() : "";
  }

  // 把嵌套树展平成「路径 -> 直接子项」表
  function flatten(node, dirPath) {
    const entry = { dirs: [], files: [] };
    const dirs = node.dirs || {};
    const files = node.files || [];
    Object.keys(dirs).forEach(function (name) {
      entry.dirs.push(name);
      flatten(dirs[name], join(dirPath, name));
    });
    files.forEach(function (name) { entry.files.push(name); });
    TREE[normKey(dirPath)] = entry;
  }

  flatten(C_DRIVE, "C:\\");
  flatten(D_DRIVE, "D:\\");

  // ------------------------------------------------------------
  // 演示提示（复用 app.css 的 toast 样式）
  // ------------------------------------------------------------
  let demoToastTimer = null;
  function demoToast(msg) {
    // 优先复用 app.js 的 toast，保持图标/配色/时长一致
    if (typeof window.__dirnavToast === "function") { window.__dirnavToast(msg); return; }
    const el = document.getElementById("toast");
    if (!el) return;
    clearTimeout(demoToastTimer);
    el.textContent = msg;
    el.className = "toast show";
    demoToastTimer = setTimeout(function () { el.className = "toast"; }, 2400);
  }

  // ------------------------------------------------------------
  // 文件系统（与 app-preload.js 相同的返回结构：原始条目，不排序/不过滤）
  // ------------------------------------------------------------
  function readDir(dirPath, options) {
    const p = String(dirPath || "");
    if (!p || !isAbsolute(p)) {
      return { ok: false, path: p, code: "EINVAL", message: "只允许枚举绝对路径" };
    }

    const node = TREE[normKey(p)];
    if (!node) {
      return { ok: false, path: p, code: "ENOENT", message: "系统找不到指定的路径。" };
    }
    const includeFiles = !options || options.files !== false;

    // 故意乱序返回（文件在前且倒序、目录倒序），让前端排序真正被 UI 自检验证
    const files = includeFiles ? node.files.slice().sort(function (a, b) { return naturalCompare(b, a); }) : [];
    const items = files
      .map(function (name) {
        return { name: name, isDir: false, isFile: true, isLink: false };
      })
      .concat(node.dirs.slice().sort(function (a, b) { return naturalCompare(b, a); })
        .map(function (name) {
          return { name: name, isDir: true, isFile: false, isLink: false };
        }));
    return { ok: true, path: p, items: items };
  }

  function listDrives() {
    return DRIVE_LETTERS.map(function (letter) {
      return {
        name: letter + ":",
        path: letter + ":\\",
        isDir: true,
        isFile: false,
        isLink: false,
        isDrive: true
      };
    });
  }

  function stat(p) {
    const key = normKey(p);
    if (TREE[key]) return { exists: true, isDir: true, isFile: false, size: 0, mtimeMs: Date.now() };
    // 是某个目录下的文件？
    const parentKey = normKey(String(p || "").replace(/\\[^\\]+$/, ""));
    const parent = TREE[parentKey];
    const name = String(p || "").split("\\").pop();
    if (parent && parent.files.indexOf(name) >= 0) {
      return { exists: true, isDir: false, isFile: true, size: 20480, mtimeMs: Date.now() };
    }
    return { exists: false, code: "ENOENT", message: "系统找不到指定的路径。" };
  }

  function probe(p) {
    const raw = typeof p === "string" ? p.trim() : "";
    if (!raw) return { ok: false, reason: "invalid", message: "路径为空" };
    if (!isAbsolute(raw)) return { ok: false, reason: "invalid", message: "只允许打开绝对路径" };
    if (!stat(raw).exists) {
      return { ok: false, reason: "missing", message: "路径不存在或已失效", path: raw };
    }
    return { ok: true, path: raw };
  }

  function openPath(p) {
    const target = probe(p);
    if (!target.ok) return target;
    const ext = extname(target.path);
    if (RISKY_EXTENSIONS.indexOf(ext) >= 0) {
      return {
        ok: false,
        reason: "need-confirm",
        path: target.path,
        name: target.path.split(/[\\/]/).pop(),
        ext: ext,
        message: "该文件是可执行文件或脚本，打开前需要确认"
      };
    }
    demoToast("演示模式：真实环境会在此打开「" + target.path + "」");
    return { ok: true, path: target.path };
  }

  // 演示桥接没有 uTools 原生对话框，用浏览器 confirm 模拟「preload 自己确认」。
  function confirmOpen(p) {
    const target = probe(p);
    if (!target.ok) return target;
    const ext = extname(target.path);
    if (RISKY_EXTENSIONS.indexOf(ext) < 0) return openPath(target.path);
    const ok = window.confirm(
      "「" + target.path.split(/[\\/]/).pop() + "」是可执行文件或脚本。\n\n" +
      "打开它可能会运行未知代码，确定继续吗？"
    );
    if (!ok) return { ok: false, reason: "cancelled", path: target.path, message: "已取消打开" };
    demoToast("演示模式：真实环境会在此打开「" + target.path + "」");
    return { ok: true, path: target.path };
  }

  function showItem(p) {
    const target = probe(p);
    if (!target.ok) return target;
    demoToast("演示模式：真实环境会定位到「" + target.path + "」");
    return { ok: true, path: target.path };
  }

  // ------------------------------------------------------------
  // 配置持久化（浏览器里用 localStorage，等价于 utools.db）
  // ------------------------------------------------------------
  const LS_KEY = "dirnav:demo:config";

  function seedConfig() {
    const now = Date.now();
    return {
      _id: "dirnav:config",
      version: 1,
      anchors: [
        { id: "a-work", name: "Work", path: "C:\\Users\\you\\Work", color: "#0067c0", pinned: true, order: 0, createdAt: now, lastVisited: now },
        { id: "a-doc", name: "文档", path: "C:\\Users\\you\\Documents", color: "#c2395f", pinned: false, order: 1, createdAt: now, lastVisited: now },
        { id: "a-dl", name: "下载", path: "C:\\Users\\you\\Downloads", color: "#2e9e5b", pinned: false, order: 2, createdAt: now, lastVisited: now },
        { id: "a-pic", name: "截图", path: "C:\\Users\\you\\Pictures\\截图", color: "#d97706", pinned: false, order: 3, createdAt: now, lastVisited: now },
        { id: "a-media", name: "素材库", path: "D:\\素材库", color: "#7a5cd6", pinned: false, order: 4, createdAt: now, lastVisited: now }
      ],
      settings: { showFiles: true, showHidden: false, colWidth: 212, lastPath: "C:\\Users\\you\\Work" }
    };
  }

  function getConfig() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) {
        const doc = seedConfig();
        localStorage.setItem(LS_KEY, JSON.stringify(doc));
        return doc;
      }
      const doc = JSON.parse(raw);
      if (!doc || !Array.isArray(doc.anchors)) {
        const fresh = seedConfig();
        try { localStorage.setItem(LS_KEY, JSON.stringify(fresh)); } catch (e) { /* 忽略 */ }
        return fresh;
      }
      return doc;
    } catch (e) {
      return seedConfig();
    }
  }

  function saveConfig(payload) {
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.anchors)) {
      return { ok: false, reason: "invalid", error: "anchors 必须是数组" };
    }
    const rev = "demo-" + Date.now().toString(36);
    const doc = {
      _id: "dirnav:config",
      version: 1,
      anchors: payload.anchors,
      settings: payload.settings || {},
      _rev: rev
    };
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(doc));
      return { ok: true, rev: rev };
    } catch (e) {
      return { ok: false, reason: "save-failed", error: String((e && e.message) || e) };
    }
  }

  // ------------------------------------------------------------
  // 暴露接口（与 app-preload.js version 2 对齐）
  // ------------------------------------------------------------
  window.services = {
    version: 2,
    demo: true,

    readDir: readDir,
    listDrives: listDrives,
    stat: stat,

    openPath: openPath,
    confirmOpen: confirmOpen,
    showItem: showItem,
    copyText: function (t) {
      try { if (navigator.clipboard) navigator.clipboard.writeText(String(t)); } catch (e) { /* 忽略 */ }
      return true;
    },
    pickFolder: function (defaultPath) {
      return defaultPath || "C:\\Users\\you\\Work\\client-2024\\src\\components";
    },
    getCurrentFolder: function () {
      return Promise.resolve("C:\\Users\\you\\Work");
    },
    onEntry: function () {
      // 浏览器演示没有插件入口事件；返回空注销函数保持接口一致。
      return function () {};
    },
    takePendingEntry: function () { return null; },
    getPath: function (name) {
      const map = {
        home: "C:\\Users\\you",
        downloads: "C:\\Users\\you\\Downloads",
        desktop: "C:\\Users\\you\\Desktop",
        documents: "C:\\Users\\you\\Documents",
        pictures: "C:\\Users\\you\\Pictures"
      };
      return map[name] || "";
    },

    getConfig: getConfig,
    saveConfig: saveConfig,
    exitPlugin: function () {
      demoToast("演示模式：真实插件中按 Esc 会关闭窗口");
    },

    DRIVES_SENTINEL: DRIVES_SENTINEL
  };

  // ------------------------------------------------------------
  // 演示角标：让人一眼看出这是模拟数据，不会误以为真在读写磁盘
  // ------------------------------------------------------------
  function addBadge() {
    const brand = document.querySelector(".toolbar .brand");
    if (!brand || document.querySelector(".demo-badge")) return;
    const b = document.createElement("span");
    b.className = "demo-badge";
    // 样式内联，避免把演示专用 CSS 留在发行版的 app.css 里
    b.style.cssText = "margin-left:8px;padding:1px 6px;font-size:10px;line-height:16px;" +
      "font-weight:500;color:var(--text-3);background:var(--surface-2);" +
      "border:1px solid var(--border);border-radius:var(--r-sm);white-space:nowrap";
    b.textContent = "演示模式 · 模拟数据";
    b.title = "当前由 tools/demo-services.js 提供内存目录树；在 uTools 中运行时为真实文件系统";
    brand.appendChild(b);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addBadge);
  } else {
    addBadge();
  }
})();

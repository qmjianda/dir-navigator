#!/usr/bin/env node
/**
 * DirNavigator 静态自检
 * ---------------------------------------------------------------
 * 用法:  node tools/verify.js
 * 退出码: 0 = 全部通过（可能有警告）  1 = 存在失败项
 *
 * 检查内容：
 *   1. 必需文件齐全
 *   2. plugin.json 结构与 uTools 合法字段（含 files 指令 fileType 陷阱）
 *   3. JS 文件的语法（vm.Script 编译，不执行）
 *   4. app.html 的 id 与 app.js 里 $("#id") 选择器一一对应
 *   5. SVG 雪碧图 symbol 与 icon()/#i-xxx 引用对应
 *   6. services 接口一致（app.js 调用点 vs app-preload.js，演示桥接仅作开发对齐）
 *   7. HTML 本地资源引用、脚本加载顺序、发行包不含演示桥接
 *   8. app.css 大括号配对
 *   9. 编码卫生（BOM / 混用换行）
 *  10. 历史 bug 回归守卫（preload 绝对路径、Electron 隔离开关、fileType:"all"）
 *  11. preload 行为（mock utools/electron：路径校验、二次确认、配置白名单、入口投递）
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

let pass = 0;
let warn = 0;
let fail = 0;
const out = [];

function ok(m) { pass++; out.push("  [ OK ]  " + m); }
function wr(m) { warn++; out.push("  [WARN]  " + m); }
function bad(m) { fail++; out.push("  [FAIL]  " + m); }
function head(t) { out.push(""); out.push("== " + t + " =="); }
function fileExists(rel) {
  try { return fs.statSync(path.join(ROOT, rel)).isFile(); } catch (e) { return false; }
}
function readText(rel) { return fs.readFileSync(path.join(ROOT, rel), "utf8"); }
function readBuf(rel) { return fs.readFileSync(path.join(ROOT, rel)); }
function uniq(arr) {
  const r = [];
  for (let i = 0; i < arr.length; i++) if (r.indexOf(arr[i]) < 0) r.push(arr[i]);
  return r;
}
function matchAll(src, re) {
  if (!re.global) throw new Error("matchAll 需要 /g 正则: " + re);
  const r = [];
  let m;
  re.lastIndex = 0;
  while ((m = re.exec(src)) !== null) {
    r.push(m);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return r;
}

// ---------------------------------------------------------------
// 1. 必需文件
// ---------------------------------------------------------------
const REQUIRED = [
  "plugin.json", "logo.png", "app.html",
  "app-preload.js", "app.css", "app.js",
  "bookmark-store.js",
  "ui-check.cmd", "tools/ui-check.js",
  "tools/demo-services.js", "tools/demo-preview.js",
  "README.md"
];

head("1. 文件完整性");
REQUIRED.forEach(function (f) {
  if (fileExists(f)) ok(f);
  else bad("缺少必需文件: " + f);
});

// ---------------------------------------------------------------
// 2. plugin.json
// ---------------------------------------------------------------
head("2. plugin.json");
let PJ = null;
if (fileExists("plugin.json")) {
  const raw = readText("plugin.json");
  try {
    PJ = JSON.parse(raw);
    ok("JSON 解析通过");
  } catch (e) {
    bad("JSON 解析失败: " + e.message);
  }
}

if (PJ) {
  // 2.1 入口三件套
  ["main", "logo"].forEach(function (k) {
    if (typeof PJ[k] === "string" && PJ[k]) {
      if (fileExists(PJ[k])) ok(k + " -> " + PJ[k] + "（文件存在）");
      else bad(k + " 指向的文件不存在: " + PJ[k]);
    } else {
      bad("缺少必填字段 " + k);
    }
  });
  if (PJ.logo === "logo.png" && fileExists("logo.png")) {
    const png = fs.readFileSync(path.join(ROOT, "logo.png"));
    const sig = png.slice(0, 8).toString("hex");
    const w = png.length >= 24 ? png.readUInt32BE(16) : 0;
    const h = png.length >= 24 ? png.readUInt32BE(20) : 0;
    if (sig === "89504e470d0a1a0a" && w === 256 && h === 256) {
      ok("logo.png 是 256×256 PNG（uTools 清单只接受 PNG）");
    } else {
      bad("logo.png 必须是 256×256 PNG，当前 " + w + "×" + h + "，signature=" + sig);
    }
  } else if (PJ.logo && /\.svg$/i.test(PJ.logo)) {
    bad("plugin.json 的 logo 不能是 SVG，uTools 只接受 PNG（建议 256×256）");
  }
  if (PJ.preload) {
    if (fileExists(PJ.preload)) ok("preload -> " + PJ.preload + "（文件存在）");
    else bad("preload 指向的文件不存在: " + PJ.preload);
  } else {
    wr("未声明 preload（插件主页面拿不到 window.services）");
  }
  if (PJ.main === "app.html") ok("main 直接是 app.html（主界面内嵌，无加载中转页）");
  else bad("main 应为 app.html：导航器需要直接显示在 uTools 主窗口里");
  if (PJ.preload === "app-preload.js") ok("preload 使用 app-preload.js（主界面与入口共用桥接）");
  else bad("preload 应为 app-preload.js：否则主界面拿不到 window.services");
  if (typeof PJ.version === "string" && /^\d+\.\d+\.\d+$/.test(PJ.version)) {
    ok("plugin.json 声明 version=" + PJ.version);
  } else {
    wr("plugin.json 缺少顶层 version（建议与商店版本一致，如 1.0.0）");
  }
  if (typeof PJ.description === "string" && PJ.description.trim()) {
    ok("plugin.json 声明顶层 description");
  } else {
    wr("plugin.json 缺少顶层 description（商店列表会缺简介）");
  }

  // 2.2 features
  if (!Array.isArray(PJ.features) || PJ.features.length === 0) {
    bad("features 必须是非空数组");
  } else {
    const codes = [];
    PJ.features.forEach(function (f, i) {
      const tag = "features[" + i + "]";
      if (!f || typeof f !== "object") { bad(tag + " 不是对象"); return; }
      if (typeof f.code !== "string" || !f.code) bad(tag + " 缺少 code");
      else if (codes.indexOf(f.code) >= 0) bad(tag + " code 重复: " + f.code);
      else codes.push(f.code);

      const cmds = f.cmds;
      if (typeof cmds === "string") {
        if (!cmds.trim()) bad(tag + " cmds 为空字符串");
      } else if (Array.isArray(cmds)) {
        if (cmds.length === 0) bad(tag + " cmds 为空数组");
        if (cmds.length > 5) wr(tag + " cmds 有 " + cmds.length + " 条，官方建议同一 feature 最多 5 条");
        cmds.forEach(function (c, j) {
          const ct = tag + ".cmds[" + j + "]";
          if (typeof c === "string" || c instanceof String) {
            if (!String(c).trim()) bad(ct + " 是空字符串");
            return;
          }
          if (!c || typeof c !== "object") { bad(ct + " 类型非法"); return; }
          if (c.type === "files") {
            if (c.fileType !== undefined) {
              if (c.fileType === "all") {
                bad(ct + ' fileType:"all" 不合法 —— uTools 只接受 "file" / "directory"，"全部"请直接省略该字段');
              } else if (c.fileType !== "file" && c.fileType !== "directory") {
                bad(ct + ' fileType 只能是 "file" 或 "directory"，当前: ' + JSON.stringify(c.fileType));
              } else {
                ok(ct + " fileType=" + c.fileType);
              }
            } else {
              ok(ct + " 未写 fileType（同时匹配文件与目录）");
            }
            if (c.extensions && c.match) wr(ct + " extensions 与 match 只能二选一（同时存在时 uTools 只用其中一个）");
            if (c.label !== undefined && typeof c.label !== "string") bad(ct + " label 应为字符串");
          } else if (c.type === "window") {
            if (!c.match || !Array.isArray(c.match.app) || c.match.app.length === 0) {
              bad(ct + " window 指令必须提供 match.app（如 [\"explorer.exe\"]）");
            } else if (!c.label) {
              bad(ct + " window 指令必须提供 label");
            } else {
              ok(ct + " window -> " + c.match.app.join(","));
            }
          } else if (c.type === "regex" || c.type === "over" || c.type === "img") {
            // 其它匹配类型，这里只做存在性检查
          } else if (c.type === undefined && c.label) {
            wr(ct + " 有 label 但无 type（uTools 会当成文本匹配指令）");
          }
        });
      } else {
        bad(tag + " 缺少 cmds");
      }

      if (f.platform !== undefined) {
        if (!Array.isArray(f.platform)) bad(tag + " platform 应为数组，如 [\"win32\"]");
        else if (f.platform.indexOf("win32") < 0) wr(tag + " platform 不含 win32，Windows 上不会被触发");
      }
      if (f.mainHide !== undefined && typeof f.mainHide !== "boolean") bad(tag + " mainHide 应为布尔值");
    });
  }

  // 2.2b 收藏当前文件夹指令（A 方案的关键配置）
  if (Array.isArray(PJ.features)) {
    const collect = PJ.features.find(function (f) { return f && f.code === "dirnav-collect"; });
    if (!collect) {
      bad("缺少 dirnav-collect 功能指令（无法在不打开导航器时收藏资源管理器文件夹）");
    } else {
      if (collect.mainHide === true) ok("dirnav-collect 设置了 mainHide（静默执行）");
      else bad("dirnav-collect 必须设置 mainHide:true，否则收藏时会弹出插件主窗口");
      const cmds = Array.isArray(collect.cmds) ? collect.cmds : [];
      const win = cmds.find(function (c) { return c && c.type === "window"; });
      if (!win) bad("dirnav-collect 缺少 window 类型指令（无法在资源管理器前台触发）");
      else if (!win.match || !Array.isArray(win.match.app) || win.match.app.indexOf("explorer.exe") < 0) {
        bad("dirnav-collect 的 window.match.app 应包含 explorer.exe");
      } else {
        ok("dirnav-collect 匹配 explorer.exe 窗口");
      }
    }
  }

  // 2.3 绝对路径泄漏
  const absHits = matchAll(JSON.stringify(PJ), /"[A-Za-z]:[\\/][^"]*"/g).map(function (m) { return m[0]; });
  if (absHits.length) bad("plugin.json 里出现硬编码绝对路径: " + absHits.join(", "));
  else ok("无硬编码绝对路径");

  // 2.4 pluginSetting
  if (PJ.pluginSetting && typeof PJ.pluginSetting.single !== "undefined" && typeof PJ.pluginSetting.single !== "boolean") {
    bad("pluginSetting.single 应为布尔值");
  }
}

// ---------------------------------------------------------------
// 3. JS 语法
// ---------------------------------------------------------------
head("3. JS 语法（编译校验，不执行）");
[
  "app-preload.js", "app.js",
  "bookmark-store.js",
  "tools/demo-services.js", "tools/demo-preview.js",
  "tools/verify.js", "tools/ui-check.js", "tools/pack.js"
].forEach(function (f) {
  if (!fileExists(f)) { bad("文件不存在，无法校验: " + f); return; }
  const src = readText(f);
  try {
    new vm.Script(src, { filename: f });
    ok(f + "（" + src.split("\n").length + " 行）");
  } catch (e) {
    bad(f + " 语法错误: " + e.message);
  }
});

// ---------------------------------------------------------------
// 4. HTML id <-> app.js 选择器
// ---------------------------------------------------------------
head("4. DOM id 与选择器");
let appHtml = "";
let appJs = "";
if (fileExists("app.html")) appHtml = readText("app.html");
if (fileExists("app.js")) appJs = readText("app.js");

if (appHtml && appJs) {
  const ids = matchAll(appHtml, /\bid="([^"]+)"/g).map(function (m) { return m[1]; });
  const symIds = matchAll(appHtml, /<symbol[^>]*\bid="([^"]+)"/g).map(function (m) { return m[1]; });
  const domIds = ids.filter(function (id) { return symIds.indexOf(id) < 0; });

  const dupIds = ids.filter(function (id, i) { return ids.indexOf(id) !== i; });
  if (dupIds.length) bad("app.html 存在重复 id: " + uniq(dupIds).join(", "));
  else ok("app.html 共 " + ids.length + " 个 id（DOM " + domIds.length + " + symbol " + symIds.length + "），无重复");

  const used = uniq(matchAll(appJs, /\$\("#([A-Za-z0-9_-]+)"\)/g).map(function (m) { return m[1]; }));
  const missing = used.filter(function (u) { return ids.indexOf(u) < 0; });
  if (missing.length) bad("app.js 选择了不存在的 id: " + missing.join(", "));
  else ok("app.js 引用的 " + used.length + " 个 id 全部存在");

  const anchorRefs = uniq(matchAll(appHtml, /href="#([A-Za-z0-9_-]+)"/g).map(function (m) { return m[1]; }));
  const unusedDir = domIds.filter(function (id) {
    return used.indexOf(id) < 0 && anchorRefs.indexOf(id) < 0;
  });
  if (unusedDir.length) wr("DOM 中未被 app.js / 锚点引用的 id: " + unusedDir.join(", "));
}

// ---------------------------------------------------------------
// 5. SVG symbol
// ---------------------------------------------------------------
head("5. SVG 图标");
if (appHtml && appJs) {
  const syms = matchAll(appHtml, /<symbol[^>]*\bid="([^"]+)"/g).map(function (m) { return m[1]; });
  if (!syms.length) {
    bad("app.html 里没有找到任何 <symbol>，图标会全部空白");
  } else {
    ok("雪碧图共 " + syms.length + " 个 symbol");
  }
  const iconArgs = uniq(matchAll(appJs, /"(i-[A-Za-z0-9_-]+)"/g).map(function (m) { return m[1]; }));
  const htmlUses = uniq(matchAll(appHtml, /href="#([^"]+)"/g).map(function (m) { return m[1]; }));
  const refs = uniq(iconArgs.concat(htmlUses.filter(function (h) { return h.indexOf("i-") === 0; })));
  const badRefs = refs.filter(function (r) { return syms.indexOf(r) < 0; });
  if (badRefs.length) bad("引用了不存在的 symbol: " + badRefs.join(", "));
  else ok("所有 " + refs.length + " 个图标引用都能在雪碧图里找到");
  const unusedSyms = syms.filter(function (s) { return refs.indexOf(s) < 0; });
  if (unusedSyms.length) wr("定义了但未使用的 symbol: " + unusedSyms.join(", "));
}

// ---------------------------------------------------------------
// 6. services 接口三方一致
// ---------------------------------------------------------------
function topLevelKeys(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) return null;
  const open = src.indexOf("{", start);
  if (open < 0) return null;
  let depth = 0;
  let close = -1;
  for (let k = open; k < src.length; k++) {
    const c = src[k];
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) { close = k; break; } }
  }
  if (close < 0) return null;
  const body = src.slice(open + 1, close);

  // 压平到只保留顶层字符，跳过字符串与注释，避免值里的冒号被误判为 key
  let flat = "";
  let d = 0;
  let i = 0;
  let quote = null;
  while (i < body.length) {
    const ch = body[i];
    const nx = body[i + 1];
    if (quote) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "/" && nx === "/") { while (i < body.length && body[i] !== "\n") i++; continue; }
    if (ch === "/" && nx === "*") {
      i += 2;
      while (i < body.length && !(body[i] === "*" && body[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; i++; continue; }
    if (ch === "{" || ch === "[" || ch === "(") { d++; i++; continue; }
    if (ch === "}" || ch === "]" || ch === ")") { d--; if (d === 0) flat += ","; i++; continue; }
    if (d === 0) flat += ch;
    i++;
  }
  const keys = [];
  const re = /(?:^|[,\s])([A-Za-z_$][\w$]*)\s*:/g;
  let m;
  while ((m = re.exec(flat)) !== null) if (keys.indexOf(m[1]) < 0) keys.push(m[1]);
  return keys;
}

head("6. services 接口一致性");
if (appJs) {
  const preloadSrc = fileExists("app-preload.js") ? readText("app-preload.js") : "";
  const demoSrc = fileExists("tools/demo-services.js") ? readText("tools/demo-services.js") : "";

  const realKeys = preloadSrc ? topLevelKeys(preloadSrc, "const servicesApi = {") : null;
  const demoKeys = demoSrc ? topLevelKeys(demoSrc, "window.services = {") : null;

  if (!realKeys) bad("app-preload.js 里找不到 `const servicesApi = {` 对象");
  else ok("app-preload.js 暴露 " + realKeys.length + " 个接口: " + realKeys.join(", "));

  if (!demoKeys) {
    if (demoSrc) bad("tools/demo-services.js 里找不到 `window.services = {` 对象");
  } else {
    ok("tools/demo-services.js 模拟 " + demoKeys.length + " 个接口");
  }

  const called = uniq(matchAll(appJs, /\bservices\.([A-Za-z_$][\w$]*)/g).map(function (m) { return m[1]; }));
  ok("app.js 调用 " + called.length + " 个接口: " + called.join(", "));

  if (realKeys) {
    const missReal = called.filter(function (c) { return realKeys.indexOf(c) < 0; });
    if (missReal.length) bad("app.js 调用但 app-preload.js 未实现: " + missReal.join(", "));
    else ok("app.js 的调用点在 app-preload.js 中全部存在");
  }
  if (demoKeys) {
    const missDemo = called.filter(function (c) { return demoKeys.indexOf(c) < 0; });
    if (missDemo.length) bad("app.js 调用但演示桥接未模拟: " + missDemo.join(", "));
    else ok("app.js 的调用点在演示桥接中全部存在");

    if (realKeys) {
      const onlyReal = realKeys.filter(function (k) { return demoKeys.indexOf(k) < 0; });
      const onlyDemo = demoKeys.filter(function (k) {
        return realKeys.indexOf(k) < 0 && k !== "demo";
      });
      if (onlyReal.length) wr("仅在真实桥接里有的接口（演示会缺）: " + onlyReal.join(", "));
      if (onlyDemo.length) wr("仅在演示桥接里有的接口: " + onlyDemo.join(", "));
    }
  }

  // 关键接口逐个点名，防止被顺手改掉
  ["readDir", "listDrives", "stat", "openPath", "confirmOpen", "showItem", "copyText",
    "pickFolder", "getCurrentFolder", "getPath", "getConfig", "saveConfig",
    "onEntry", "takePendingEntry"].forEach(function (k) {
    const inReal = realKeys ? realKeys.indexOf(k) >= 0 : false;
    if (!inReal) bad("app-preload.js 缺少关键接口: " + k);
  });

  // 业务逻辑下放：preload 不再提供 listDir/splitPath（过滤、排序、面包屑在 app.js）
  if (realKeys && realKeys.indexOf("listDir") >= 0) bad("app-preload.js 仍暴露 listDir：过滤/排序应放在 app.js");
  if (realKeys && realKeys.indexOf("splitPath") >= 0) bad("app-preload.js 仍暴露 splitPath：面包屑拆分应放在 app.js");
  if (called.indexOf("readDir") >= 0) ok("app.js 通过 readDir 获取原始目录条目");
  else bad("app.js 没有调用 readDir（新桥接接口未接通）");

  // 哨兵常量
  if (preloadSrc.indexOf("DRIVES_SENTINEL") < 0) bad("app-preload.js 未定义 DRIVES_SENTINEL");
  if (!/DRIVES_SENTINEL\s*=/.test(demoSrc)) bad("tools/demo-services.js 未定义 DRIVES_SENTINEL");
  if (/\bconst\s+DRIVES\s*=[^;\n]*DRIVES_SENTINEL/.test(appJs)) ok("app.js 通过 services 取哨兵值");
  else wr("app.js 里没找到 DRIVES = ...DRIVES_SENTINEL 赋值，确认哨兵来源");

  // 页面钩子（调试/兼容入口；正式入口走 services.onEntry）
  if (/window\.__dirnav\s*=/.test(appJs)) ok("app.js 暴露了 window.__dirnav 钩子");
  else wr("app.js 未暴露 window.__dirnav 钩子（调试/兼容入口不可用）");
}

// ---------------------------------------------------------------
// 7. HTML 资源引用与加载顺序
// ---------------------------------------------------------------
head("7. 资源引用与脚本顺序");
if (appHtml) {
  const refs = matchAll(appHtml, /(?:src|href)="([^"]*)"/g).map(function (m) { return m[1]; })
    .filter(function (u) {
      return u && u.charAt(0) !== "#" && !/^(?:https?:|data:|mailto:|javascript:)/i.test(u);
    });
  const localRefs = uniq(refs);
  if (!localRefs.length) wr("app.html 没有引用任何本地资源（app.css / app.js 是否漏了？）");
  localRefs.forEach(function (u) {
    const clean = u.split("?")[0].split("#")[0];
    if (fileExists(clean)) ok("引用存在: " + clean);
    else bad("引用的本地文件不存在: " + clean);
  });

  // 发行包不带演示桥接：app.html 只能有 app.js 一个业务脚本
  if (/demo-services/i.test(appHtml)) {
    bad("app.html 仍引用 demo-services.js（演示代码不能进发行包）");
  } else {
    ok("app.html 未引用 demo-services.js（桥接缺失时由页面显示错误）");
  }
  const scriptSrcs = matchAll(appHtml, /<script\b[^>]*\bsrc="([^"]+)"/gi).map(function (m) { return m[1]; });
  if (scriptSrcs.length === 1 && scriptSrcs[0] === "app.js") {
    ok("app.html 只加载 app.js 一个业务脚本");
  } else {
    bad("app.html 的脚本引用应只有 app.js，当前: " + JSON.stringify(scriptSrcs));
  }

  if (appHtml.indexOf("app.css") < 0) bad("app.html 未引入 app.css");
  if (!/charset\s*=\s*["']?utf-8/i.test(appHtml)) {
    wr("app.html 未声明 UTF-8 字符集，可能出现中文乱码");
  }

  // 主界面必须是 app.html，不能再有“正在打开…”中转页
  if (/正在打开目录导航器|openNavigator/.test(appHtml)) {
    bad("app.html 里仍有加载中转页/唤起独立窗口的残留");
  } else {
    ok("主界面没有加载中转页（直接渲染导航器）");
  }

  // uTools 自定义窗口里 file:// 与 utools 两种来源的脚本都要能跑
  if (appHtml.indexOf("Content-Security-Policy") >= 0) ok("存在 CSP 声明（确认没有拦掉 file:// 资源）");
}

// ---------------------------------------------------------------
// 8. CSS 括号配对
// ---------------------------------------------------------------
head("8. app.css");
if (fileExists("app.css")) {
  const css = readText("app.css");
  const openBraces = (css.match(/\{/g) || []).length;
  const closeBraces = (css.match(/\}/g) || []).length;
  if (openBraces === closeBraces) ok("大括号配对: " + openBraces + " 对");
  else bad("大括号不配对: { " + openBraces + " 个, } " + closeBraces + " 个");

  const openParen = (css.match(/\(/g) || []).length;
  const closeParen = (css.match(/\)/g) || []).length;
  if (openParen !== closeParen) bad("圆括号不配对: ( " + openParen + " 个, ) " + closeParen + " 个");
  else ok("圆括号配对");

  if (/var\(--[a-z0-9-]+\)/.test(css)) ok("使用 CSS 变量（设计令牌）");
  const declared = uniq(matchAll(css, /(--[a-z0-9-]+)\s*:/g).map(function (m) { return m[1]; }));
  const usedVars = uniq(matchAll(css, /var\((--[a-z0-9-]+)/g).map(function (m) { return m[1]; }));
  const undeclared = usedVars.filter(function (v) { return declared.indexOf(v) < 0; });
  if (undeclared.length) wr("var() 引用了未声明的变量: " + undeclared.join(", "));
  else ok("所有 var() 变量都有 :root 声明");
}

// ---------------------------------------------------------------
// 9. 编码卫生
// ---------------------------------------------------------------
head("9. 编码");
const TEXT_FILES = REQUIRED.filter(function (f) {
  return /\.(?:json|js|html|css|svg|md)$/i.test(f);
});
TEXT_FILES.forEach(function (f) {
  if (!fileExists(f)) return;
  const buf = readBuf(f);
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    wr(f + " 带 UTF-8 BOM（uTools 解析 JSON/HTML 时偶发异常）");
  }
  const txt = buf.toString("utf8");
  if (/^\uFFFD/m.test(txt)) bad(f + " 含替换字符 U+FFFD，可能有编码损坏");
  const crlf = (txt.match(/\r\n/g) || []).length;
  const lfOnly = (txt.match(/(?<!\r)\n/g) || []).length;
  if (crlf > 0 && lfOnly > 0) wr(f + " 混用 CRLF/LF（Git 会产生整文件 diff）");
});

// ---------------------------------------------------------------
// 10. 历史 bug 回归守卫
// ---------------------------------------------------------------
head("10. 回归守卫");
const entrySrc = fileExists("app-preload.js") ? readText("app-preload.js") : "";
if (entrySrc) {
  if (/createBrowserWindow/.test(entrySrc)) {
    bad("app-preload.js 不应再自建独立窗口：主界面直接用 app.html，分离交给 uTools 的 Ctrl+D");
  } else {
    ok("不再自建独立窗口（原生 Ctrl+D 分离）");
  }
  if (/utools\.onPluginEnter\s*\(/.test(entrySrc)) ok("app-preload.js 注册了 onPluginEnter 入口");
  else bad("app-preload.js 缺少 onPluginEnter：文件/收藏指令入口会失效");
  if (/utools\.showMainWindow\s*\(/.test(entrySrc)) ok("文件/收藏入口会显示 uTools 主窗口");
  else bad("app-preload.js 的入口没有调用 showMainWindow，mainHide 指令会停在隐藏状态");
  if (/function publishEntry\s*\(/.test(entrySrc) && /function showAndOpen\s*\(/.test(entrySrc) &&
      /function takePendingEntry\s*\(/.test(entrySrc)) {
    ok("入口目标由 preload 暂存最新一次，页面主动取走");
  } else {
    bad("app-preload.js 缺少 publishEntry/showAndOpen/takePendingEntry：页面初始化前的入口目标会丢失");
  }
  if (/if \(entryListeners\.length\)/.test(entrySrc) && /pendingEntry = entry/.test(entrySrc)) {
    ok("publishEntry 只在没有监听者时暂存入口（不重复投递）");
  } else {
    wr("publishEntry 没有「无监听者才暂存」的分支，确认不会重复投递入口");
  }
  const collectStart = entrySrc.indexOf("function runCollectCommand");
  const enterStart = entrySrc.indexOf("utools.onPluginEnter");
  const collectBlock = collectStart >= 0 && enterStart > collectStart
    ? entrySrc.slice(collectStart, enterStart)
    : "";
  if (/utools\.outPlugin\s*\(/.test(collectBlock)) {
    bad("收藏后不应再调用 utools.outPlugin()，应打开导航器");
  } else if (!/showAndOpen\s*\(/.test(collectBlock)) {
    bad("收藏指令没有调用 showAndOpen，收藏后不会打开导航器");
  } else if (!/showAndOpen\(\s*target\s*,\s*null\s*,\s*true\s*\)/.test(collectBlock)) {
    bad("收藏后没有标记 refresh：页面里的旧配置会覆盖刚写入的新书签");
  } else {
    ok("收藏后不退出插件，打开导航器并刷新书签栏");
  }
  if (/action\.code === "dirnav-collect"/.test(entrySrc)) ok("收藏指令分支存在");
  else bad("app-preload.js 缺少 dirnav-collect 分支");
  if (/bookmarkStore\.collectCurrentFolder\(utools\)/.test(entrySrc)) ok("收藏仍走 bookmark-store 的 rev 重试逻辑");
  else bad("收藏指令没有复用 bookmark-store.collectCurrentFolder");

  // 2026-11 审核整改：打开路径统一校验 + 可执行文件二次确认
  if (/function resolveLocalPath\s*\(/.test(entrySrc) &&
      /path\.isAbsolute\(raw\)/.test(entrySrc) &&
      /statPath\(normalized\)/.test(entrySrc)) {
    ok("openPath/showItem 由 preload 统一校验绝对路径与存在性");
  } else {
    bad("preload 未统一校验路径：相对路径/失效路径可能直接交给 shellOpenPath");
  }
  if (/RISKY_EXTENSIONS/.test(entrySrc) && /"need-confirm"/.test(entrySrc) &&
      /function confirmOpen\s*\(/.test(entrySrc) && /showMessageBox/.test(entrySrc)) {
    ok("可执行/脚本扩展名由 preload 弹原生确认，渲染层无法绕过");
  } else {
    bad("preload 未对 .exe/.bat/.cmd/.ps1/.lnk 等提供原生二次确认");
  }
  if (!/options\.confirmed/.test(entrySrc)) {
    ok("openPath 不再接受渲染层传入的 confirmed 布尔值");
  } else {
    bad("openPath 仍可由渲染层用 { confirmed:true } 直接执行");
  }
  if (!/function openPath\s*\(p\)\s*\{[\s\S]{0,200}utools\.shellOpenPath\(String\(p\)\)/.test(entrySrc)) {
    ok("openPath 不再直接把前端字符串交给 shellOpenPath");
  } else {
    bad("openPath 仍直接打开前端字符串");
  }

  // 2026-11 审核整改：saveConfig 只接收白名单字段，_id 由 preload 固定
  if (/function buildConfigDocument\s*\(/.test(entrySrc) &&
      /_id:\s*CONFIG_ID/.test(entrySrc) &&
      /function buildAnchor\s*\(/.test(entrySrc) &&
      /function buildSettings\s*\(/.test(entrySrc)) {
    ok("saveConfig 固定 _id=dirnav:config，并逐字段校验 anchors/settings");
  } else {
    bad("saveConfig 未固定 _id 或缺少 anchors/settings 白名单校验");
  }
  if (/MAX_ANCHORS/.test(entrySrc) && /COLOR_RE/.test(entrySrc) && /clampInt\(/.test(entrySrc)) {
    ok("saveConfig 对数量、颜色、列宽等字段做类型/范围校验");
  } else {
    wr("saveConfig 的类型/范围校验不完整，确认渲染层不会写入脏数据");
  }

  // 2026-11 审核整改：preload 保持薄封装
  if (/function readDir\s*\(/.test(entrySrc) && !/function listDir\s*\(/.test(entrySrc)) {
    ok("preload 只做原始 readDir（无业务过滤/排序）");
  } else {
    bad("preload 仍包含 listDir 业务逻辑");
  }
  if (!/function splitPath\s*\(/.test(entrySrc) && !/function naturalCompare\s*\(/.test(entrySrc) &&
      !/function isDenylisted\s*\(/.test(entrySrc)) {
    ok("路径拆分、自然排序、噪音过滤已移到 app.js");
  } else {
    bad("preload 仍包含 splitPath/naturalCompare/isDenylisted 业务逻辑");
  }
}
if (appJs) {
  if (/services\.onEntry\s*\(/.test(appJs) && /queuedEntry/.test(appJs) && /appReady/.test(appJs)) {
    ok("页面接住入口目标，并等配置加载完再导航");
  } else {
    bad("app.js 未消费 services.onEntry：文件/收藏入口打开后不会定位");
  }
  if (/services\.takePendingEntry\s*\(/.test(appJs) && /queuedEntry \|\| pending/.test(appJs)) {
    ok("页面取走 preload 暂存的入口目标，并优先使用自己的队列");
  } else {
    bad("app.js 未取走 preload 暂存的入口目标：页面注册前到达的入口会丢失");
  }
  if (/entry\.refresh/.test(appJs) && /function runEntry\s*\(/.test(appJs)) {
    ok("入口要求刷新时先重读配置，避免旧配置覆盖新书签");
  } else {
    bad("app.js 未处理 entry.refresh：全局收藏后左栏可能看不到新书签，并被旧配置覆盖");
  }
  if (/services\.stat\(/.test(appJs)) ok("保存书签/一键收藏前仍做 stat 预检");
  else wr("app.js 未在保存书签前 stat 预检 —— 失效目录会被写入书签");
  const cw = appJs.indexOf("function closeWindow");
  if (cw >= 0 && /services\.exitPlugin\(\)/.test(appJs.slice(cw, cw + 500))) {
    ok("Esc 收起导航器走 exitPlugin（主界面不再是独立窗口）");
  } else {
    wr("closeWindow 未调用 services.exitPlugin：主窗口里 window.close() 可能无效");
  }
  if (/function clearFilter\s*\(/.test(appJs)) ok("存在 clearFilter（切换目录时清空过滤词）");
  else wr("没有 clearFilter，过滤词可能跨目录残留");
  if (/prevChainLen/.test(appJs)) ok("列数变化时才自动横向滚动（prevChainLen 守卫）");

  // 2026-11 审核整改：业务逻辑在渲染层，桥接层缺失时明确报错
  if (/function splitPath\s*\(/.test(appJs) && /function naturalCompare\s*\(/.test(appJs) &&
      /function isDenylisted\s*\(/.test(appJs) && /function sortDirItems\s*\(/.test(appJs)) {
    ok("过滤/排序/面包屑拆分在 app.js（preload 只给原始条目）");
  } else {
    bad("app.js 缺少 splitPath/naturalCompare/isDenylisted/sortDirItems：业务逻辑仍在 preload");
  }
  if (/function bridgeReady\s*\(/.test(appJs) && /桥接层加载失败/.test(appJs) &&
      !/window\.services\s*=/.test(appJs)) {
    ok("桥接层缺失时显示错误，不安装模拟数据");
  } else {
    bad("app.js 缺少桥接层缺失提示，或仍在兜底安装 window.services");
  }
  if (/services\.confirmOpen\(p\)/.test(appJs) && !/window\.confirm\(/.test(appJs)) {
    ok("可执行文件由 preload 原生确认，app.js 不再用 window.confirm 代确认");
  } else {
    bad("app.js 未改走 services.confirmOpen：可执行文件可能被拒绝或由渲染层绕过");
  }

  // 2026-11 交互修复批次：这些守卫对应 tools/ui-check.js 里真实复现过的问题
  if (/const seq = \+\+navSeq;/.test(appJs) && /if \(seq !== navSeq\) return;/.test(appJs)) {
    ok("导航带 navSeq 守卫（丢弃过期异步结果）");
  } else {
    bad("navigateTo/descend 缺少 navSeq 守卫：快速连续导航会被旧结果覆盖");
  }
  if ((appJs.match(/clearTimeout\(clickTimer\)/g) || []).length >= 4) {
    ok("导航/上钻/双击前都会清理单击定时器");
  } else {
    bad("未在 navigateTo/descend/goUp 里 clearTimeout(clickTimer)：先点目录再点书签会被 250ms 旧定时器带偏");
  }
  const sf = appJs.indexOf("function setFilter");
  if (sf >= 0 && /updateStatus\(\)/.test(appJs.slice(sf, sf + 600))) {
    ok("setFilter 之后刷新状态栏（筛选命中 N 项）");
  } else {
    bad("setFilter 未调用 updateStatus：过滤时状态栏不会显示「筛选命中 N 项」");
  }
  if (/cur !== DRIVES/.test(appJs)) {
    ok("添加书签不会把 __DRIVES__ 哨兵预填进路径");
  } else {
    bad("openBookmarkModal 未排除 DRIVES 哨兵：在「此电脑」视图添加书签会预填 __DRIVES__ 并保存失败");
  }
  if (/item\.addEventListener\("dblclick"/.test(appJs) && /openPath\(a\.path\)/.test(appJs)) {
    ok("书签支持双击在资源管理器中打开");
  } else {
    bad("书签缺少 dblclick -> openPath：PRD F2 要求双击锚点在资源管理器中打开");
  }

  // 2026-11 列宽拖动：直接拖列边调整宽度，并按目录记住
  if (/function buildColResizer\s*\(/.test(appJs) && /"pointerdown"/.test(appJs) && /"col-resizer"/.test(appJs)) {
    ok("列边带拖动调整条（pointerdown 起拖）");
  } else {
    bad("缺少 .col-resizer / pointerdown：无法直接拖动列边调整宽度");
  }
  if (/function rememberColWidth\s*\(/.test(appJs) && /settings\.colWidths/.test(appJs) && /savedColWidth\(col\.path\)/.test(appJs)) {
    ok("列宽按目录持久化并在重绘时恢复");
  } else {
    bad("列宽未按目录持久化：刷新或重新进入目录后拖动结果会丢失");
  }
  if (/nextWidth !== prevWidth\) config\.settings\.colWidths = \{\}/.test(appJs)) {
    ok("修改默认列宽会清空逐列覆盖值");
  } else {
    bad("修改默认列宽未清空 colWidths：设置里的默认值会对已拖过的列失效");
  }
  const appCss = fileExists("app.css") ? readText("app.css") : "";
  if (/\.col-resizer\s*\{/.test(appCss) && /body\.col-resizing/.test(appCss)) {
    ok("拖动条与拖动中光标的样式存在");
  } else {
    bad("app.css 缺少 .col-resizer / body.col-resizing 样式");
  }

  // 2026-11 快速收藏：导航器内一键收藏 + Shift 命名，重复路径不重复添加
  if (appJs.indexOf("collectCurrentFolderBookmark") >= 0 && appJs.indexOf("e.shiftKey") >= 0 && appJs.indexOf("els.addCurrentBtn.addEventListener") >= 0) {
    ok("导航器「+」支持一键收藏，Shift+点击保留命名弹窗");
  } else {
    bad("addCurrentBtn 未接入 collectCurrentFolderBookmark 或 Shift 分支");
  }
  if (appJs.indexOf("collectCurrentFolderBookmark") >= 0 && appJs.indexOf("normPath(a.path) === normPath(p)") >= 0) {
    ok("一键收藏按 normPath 去重");
  } else {
    bad("一键收藏缺少 normPath 去重：同一目录会被重复加入书签");
  }
  const storeSrc = fileExists("bookmark-store.js") ? readText("bookmark-store.js") : "";
  if (/function collectCurrentFolder\s*\(/.test(storeSrc) && /readCurrentFolderPath/.test(storeSrc)) {
    ok("bookmark-store 负责读取资源管理器当前目录");
  } else {
    bad("bookmark-store.js 缺少 collectCurrentFolder/readCurrentFolderPath");
  }
  if (/function sanitizeConfig\s*\(/.test(storeSrc) &&
      /const clean = sanitizeConfig\(doc\)/.test(storeSrc) &&
      /if \(!path\.isAbsolute\(p\)\)/.test(storeSrc)) {
    ok("bookmark-store 写入前走白名单，并校验当前目录为绝对路径");
  } else {
    bad("bookmark-store 仍可能把 db 里的完整文档原样回写");
  }
  const appHtml = fileExists("app.html") ? readText("app.html") : "";
  if (/id="addCurrentBtn"[^>]*title="[^"]*Shift/.test(appHtml)) {
    ok("「+」按钮的 title 提示 Shift 用法");
  } else {
    wr("「+」按钮 title 未提示 Shift+点击可命名");
  }
}

// ---------------------------------------------------------------
// 10b. 发行产物
// ---------------------------------------------------------------
head("10b. dist 产物");
if (fs.existsSync(path.join(ROOT, "dist"))) {
  if (fs.existsSync(path.join(ROOT, "dist", "demo-services.js"))) {
    bad("dist/ 里仍有 demo-services.js（演示代码不能进发行包）");
  } else {
    ok("dist/ 不含 demo-services.js");
  }
  const distHtml = fileExists("dist/app.html") ? readText("dist/app.html") : "";
  if (/demo-services/i.test(distHtml)) bad("dist/app.html 仍引用 demo-services.js");
  else ok("dist/app.html 未引用演示桥接");
} else {
  out.push("  [ -- ]  dist/ 尚未生成，打包时由 tools/pack.js 校验");
}

// ---------------------------------------------------------------
// 11. preload 行为（mock utools/electron）
// ---------------------------------------------------------------
head("11. preload 行为（mock utools/electron）");
if (process.platform !== "win32") {
  out.push("  [ -- ]  仅 Windows 运行：路径校验依赖 win32 语义，CI（Linux）跳过");
} else if (!fileExists("app-preload.js")) {
  bad("缺少 app-preload.js，无法运行行为测试");
} else {
  runPreloadBehaviorTests();
}

function runPreloadBehaviorTests() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dirnav-preload-"));
  try {
    const sub = path.join(tmp, "sub dir");
    fs.mkdirSync(sub);
    const normalFile = path.join(tmp, "note.txt");
    const exeFile = path.join(tmp, "setup.exe");
    const batFile = path.join(tmp, "run.bat");
    const fallbackExe = path.join(tmp, "fallback.exe");
    fs.writeFileSync(normalFile, "x");
    fs.writeFileSync(exeFile, "x");
    fs.writeFileSync(batFile, "x");
    fs.writeFileSync(fallbackExe, "x");

    const calls = {
      open: [], reveal: [], notify: [], boxes: [], boxResponse: 0,
      confirmResponse: false, confirms: 0, windows: 0, out: 0
    };
    let dbDoc = null;
    let rev = 0;
    const db = {
      gets: 0,
      get: function (id) {
        db.gets++;
        return dbDoc && dbDoc._id === id ? JSON.parse(JSON.stringify(dbDoc)) : null;
      },
      put: function (doc) {
        if (!doc || doc._id !== "dirnav:config") return { ok: false, message: "bad id" };
        if (doc._rev && dbDoc && dbDoc._rev && doc._rev !== dbDoc._rev) {
          return { ok: false, error: true, message: "Document update conflict" };
        }
        dbDoc = JSON.parse(JSON.stringify(doc));
        dbDoc._rev = "rev-" + (++rev);
        return { ok: true, id: doc._id, rev: dbDoc._rev };
      }
    };
    const utools = {
      shellOpenPath: function (p) { calls.open.push(p); },
      shellShowItemInFolder: function (p) { calls.reveal.push(p); },
      showNotification: function (t) { calls.notify.push(t); },
      showMessageBox: function (opts) {
        calls.boxes.push(opts);
        return { response: calls.boxResponse };
      },
      showMainWindow: function () { calls.windows++; },
      onPluginEnter: function (fn) { utools.__enter = fn; },
      db: db,
      getPath: function () { return ""; },
      readCurrentFolderPath: function () { return Promise.resolve(tmp); },
      showOpenDialog: function () { return [sub]; },
      outPlugin: function () { calls.out++; }
    };
    const sandbox = {
      require: function (id) {
        if (id === "electron") {
          return { clipboard: { writeText: function () {} }, contextBridge: null };
        }
        if (id === "./bookmark-store.js") {
          return require(path.join(ROOT, "bookmark-store.js"));
        }
        return require(id);
      },
      window: {
        confirm: function () {
          calls.confirms++;
          return calls.confirmResponse;
        }
      },
      utools: utools,
      console: console,
      process: process,
      Buffer: Buffer,
      setTimeout: setTimeout,
      clearTimeout: clearTimeout
    };

    try {
      vm.runInNewContext(readText("app-preload.js"), sandbox, { filename: "app-preload.js" });
    } catch (e) {
      bad("app-preload.js 在 mock 环境执行失败: " + e.message);
      return;
    }

    const api = sandbox.window.services;
    if (!api) { bad("preload 没有暴露 window.services"); return; }
    ok("preload 暴露 services（version=" + api.version + "）");

    // readDir / listDrives
    const rd = api.readDir(tmp);
    if (rd.ok && Array.isArray(rd.items) &&
        rd.items.some(function (i) { return i.name === "setup.exe"; }) &&
        rd.items.every(function (i) { return !("path" in i); })) {
      ok("readDir 返回原始条目（未过滤、未拼路径）");
    } else {
      bad("readDir 返回结构不符合「原始枚举」约定");
    }
    const rdRel = api.readDir("relative\\dir");
    if (!rdRel.ok && rdRel.code === "EINVAL") ok("readDir 拒绝相对路径");
    else bad("readDir 未拒绝相对路径");
    const rdDirsOnly = api.readDir(tmp, { files: false });
    if (rdDirsOnly.ok && rdDirsOnly.items.length > 0 &&
        rdDirsOnly.items.every(function (i) { return i.isDir && !i.isFile; }) &&
        !rdDirsOnly.items.some(function (i) { return i.name === "setup.exe"; })) {
      ok("readDir files:false 只跳过文件条目");
    } else {
      bad("readDir files:false 没有正确跳过文件条目");
    }

    const drives = api.listDrives();
    if (Array.isArray(drives) && drives.length >= 1 &&
        drives.every(function (d) { return d.isDrive && typeof d.path === "string"; })) {
      ok("listDrives 返回盘符列表（排序由前端负责）");
    } else {
      bad("listDrives 返回结构异常");
    }

    // openPath / showItem
    if (api.openPath("relative\\x").reason === "invalid") ok("openPath 拒绝相对路径");
    else bad("openPath 未拒绝相对路径");
    if (api.openPath(path.join(tmp, "missing.txt")).reason === "missing") ok("openPath 拒绝不存在的路径");
    else bad("openPath 未拒绝不存在的路径");
    if (api.openPath(normalFile).ok && calls.open.indexOf(normalFile) >= 0) ok("openPath 允许普通文件");
    else bad("openPath 没有打开普通文件");

    const exeRes = api.openPath(exeFile);
    if (!exeRes.ok && exeRes.reason === "need-confirm") ok("openPath 对 .exe 要求二次确认");
    else bad("openPath 未对 .exe 要求二次确认");
    if (calls.open.indexOf(exeFile) < 0) ok("未确认的 .exe 没有交给 shellOpenPath");
    else bad("未确认的 .exe 已被打开");

    calls.boxResponse = 0;
    const exeCancel = api.confirmOpen(exeFile);
    if (exeCancel && !exeCancel.ok && exeCancel.reason === "cancelled" &&
        calls.boxes.length === 1) {
      ok("confirmOpen 取消后不打开 .exe");
    } else {
      bad("confirmOpen 取消分支没有阻止 .exe");
    }
    if (calls.open.indexOf(exeFile) < 0) ok("原生确认取消时 .exe 未被打开");
    else bad("取消确认后 .exe 仍被打开");

    calls.boxResponse = 1;
    const exeOk = api.confirmOpen(exeFile);
    if (exeOk && exeOk.ok && calls.open.indexOf(exeFile) >= 0) {
      ok("confirmOpen 原生确认后打开 .exe");
    } else {
      bad("confirmOpen 确认后 .exe 仍未打开");
    }
    if (calls.boxes.length >= 2 && calls.boxes[0].buttons &&
        calls.boxes[0].buttons.indexOf("打开") >= 0 &&
        calls.boxes[0].defaultId === 0) {
      ok("原生确认框默认聚焦「取消」，降低误执行风险");
    } else {
      bad("原生确认框按钮/默认项不安全");
    }
    if (api.openPath(batFile).reason === "need-confirm") ok(".bat 要求二次确认");
    else bad(".bat 未要求二次确认");

    const cplFile = path.join(tmp, "control.cpl");
    fs.writeFileSync(cplFile, "x");
    if (api.openPath(cplFile).reason === "need-confirm") ok(".cpl 也纳入高风险扩展名");
    else bad(".cpl 未要求二次确认");
    if (api.openPath(sub).ok) ok("openPath 允许目录");
    else bad("openPath 未打开目录");

    // 当前 uTools 插件 API 没有 showMessageBox，验证 preload 捕获的原生 confirm 兜底。
    const savedShowMessageBox = utools.showMessageBox;
    delete utools.showMessageBox;
    calls.confirmResponse = false;
    const fbCancel = api.confirmOpen(fallbackExe);
    if (fbCancel && !fbCancel.ok && fbCancel.reason === "cancelled" &&
        calls.confirms === 1 && calls.open.indexOf(fallbackExe) < 0) {
      ok("没有 showMessageBox 时，preload 原生 confirm 取消仍不打开 .exe");
    } else {
      bad("preload 原生 confirm 取消分支没有阻止 .exe");
    }
    calls.confirmResponse = true;
    const fbOk = api.confirmOpen(fallbackExe);
    if (fbOk && fbOk.ok && calls.open.indexOf(fallbackExe) >= 0) {
      ok("preload 原生 confirm 确认后才打开 .exe");
    } else {
      bad("preload 原生 confirm 确认后 .exe 仍未打开");
    }
    utools.showMessageBox = savedShowMessageBox;

    if (api.showItem("relative\\x").reason === "invalid") ok("showItem 拒绝相对路径");
    else bad("showItem 未拒绝相对路径");
    if (api.showItem(normalFile).ok && calls.reveal.indexOf(normalFile) >= 0) ok("showItem 允许存在的绝对路径");
    else bad("showItem 未定位普通文件");

    // saveConfig 白名单
    const payload = {
      _id: "evil:id",
      _rev: "forged-rev",
      version: 99,
      extra: "x",
      anchors: [{
        id: "a1", name: "A", path: tmp, color: "#123456", pinned: true,
        order: 3, createdAt: 1, lastVisited: 2, evil: "x"
      }],
      settings: {
        showFiles: false, showHidden: true, colWidth: 9999, lastPath: tmp,
        colWidths: { "c:\\tmp": 9999, "__proto__": 300, bad: "x" }, extra: true
      }
    };
    const saved = api.saveConfig(payload);
    if (saved && saved.ok && saved.rev) ok("saveConfig 写入成功并返回 rev");
    else bad("saveConfig 没有返回 {ok:true, rev}");
    if (dbDoc && dbDoc._id === "dirnav:config") ok("saveConfig 固定 _id=dirnav:config");
    else bad("saveConfig 没有固定 _id");
    if (dbDoc && dbDoc.version === 1) ok("saveConfig 固定 version=1");
    else bad("saveConfig 没有固定 version");
    if (dbDoc && /^rev-\d+$/.test(dbDoc._rev)) ok("saveConfig 的 _rev 由数据库生成，忽略渲染层伪造值");
    else bad("saveConfig 接受了渲染层传入的 _rev");
    if (dbDoc && !("extra" in dbDoc) && dbDoc.anchors.length === 1 && !("evil" in dbDoc.anchors[0])) {
      ok("saveConfig 丢弃白名单之外的字段");
    } else {
      bad("saveConfig 保留了白名单之外的字段");
    }
    if (dbDoc && dbDoc.settings.colWidth === 560) ok("saveConfig 把 colWidth 限制在 160–560");
    else bad("saveConfig 未限制 colWidth");
    if (dbDoc &&
        Object.prototype.hasOwnProperty.call(dbDoc.settings.colWidths, "c:\\tmp") &&
        dbDoc.settings.colWidths["c:\\tmp"] === 560 &&
        !Object.prototype.hasOwnProperty.call(dbDoc.settings.colWidths, "__proto__")) {
      ok("colWidths 只保留合法数字键（忽略 __proto__）");
    } else {
      bad("colWidths 白名单/范围校验失败");
    }
    if (dbDoc && dbDoc.anchors[0].path === path.normalize(tmp)) ok("anchor.path 归一化为绝对路径");
    else bad("anchor.path 未归一化");

    // bookmark-store 写入前同样要收敛白名单，不能把 db 里的残留字段原样回写。
    const store = require(path.join(ROOT, "bookmark-store.js"));
    const dirty = {
      _id: "evil:id",
      version: 99,
      extra: "x",
      anchors: [
        { id: "ok", name: "OK", path: tmp, color: "#123456", evil: "x" },
        { id: "rel", name: "Rel", path: "relative\\dir" }
      ],
      settings: {
        showFiles: false, colWidth: 9999, bad: true,
        colWidths: { "C:\\tmp": 9999, "__proto__": 300 }
      }
    };
    const cleanStore = store.sanitizeConfig(dirty);
    if (cleanStore._id === "dirnav:config" && cleanStore.version === 1 &&
        !("extra" in cleanStore) && cleanStore.anchors.length === 1 &&
        !("evil" in cleanStore.anchors[0])) {
      ok("bookmark-store 写入前丢弃白名单外字段/相对路径书签");
    } else {
      bad("bookmark-store 未收敛配置白名单");
    }
    if (cleanStore.settings.colWidth === 560 &&
        !Object.prototype.hasOwnProperty.call(cleanStore.settings.colWidths, "__proto__")) {
      ok("bookmark-store 限制列宽并忽略 __proto__");
    } else {
      bad("bookmark-store 列宽/键名校验失败");
    }

    const beforeInvalid = JSON.stringify(dbDoc);
    if (api.saveConfig({ anchors: [{ id: "a1", path: "relative" }] }).reason === "invalid") {
      ok("saveConfig 拒绝非绝对路径书签");
    } else {
      bad("saveConfig 接受了非绝对路径书签");
    }
    if (api.saveConfig({
      anchors: [{ id: "a1", path: tmp }, { id: "a1", path: tmp }]
    }).reason === "invalid") ok("saveConfig 拒绝重复 id");
    else bad("saveConfig 接受了重复 id");
    if (api.saveConfig({ anchors: "nope" }).reason === "invalid") ok("saveConfig 拒绝非数组 anchors");
    else bad("saveConfig 接受了非数组 anchors");
    if (JSON.stringify(dbDoc) === beforeInvalid) ok("非法配置不会写入数据库");
    else bad("非法配置污染了数据库");

    // 入口事件
    if (typeof utools.__enter === "function") {
      utools.__enter({
        code: "dirnav-open",
        type: "files",
        payload: [{ isDirectory: true, path: sub, name: "sub dir" }]
      });
      const pending = api.takePendingEntry();
      if (pending && pending.path === sub && calls.windows >= 1) {
        ok("页面注册前的入口目标被暂存并可取走");
      } else {
        bad("页面注册前的入口目标没有暂存");
      }
      if (api.takePendingEntry() === null) ok("入口目标取走后不会重复投递");
      else bad("入口目标被重复投递");

      let got = null;
      const off = api.onEntry(function (e) { got = e; });
      utools.__enter({
        type: "files",
        payload: [{ isFile: true, path: normalFile, name: "note.txt" }]
      });
      if (got && got.path === path.dirname(normalFile) && got.highlight === "note.txt") {
        ok("文件入口定位父目录并高亮文件名");
      } else {
        bad("文件入口没有定位父目录/高亮");
      }
      const first = got;
      off();
      utools.__enter({
        type: "files",
        payload: [{ isFile: true, path: normalFile, name: "note.txt" }]
      });
      if (got === first) ok("onEntry 返回的注销函数生效");
      else bad("onEntry 注销失败");
    } else {
      bad("preload 未注册 onPluginEnter");
    }

    const cfg = api.getConfig();
    if (cfg && cfg._id === "dirnav:config") ok("getConfig 读取固定 _id 文档");
    else bad("getConfig 读取失败");
    // 性能回归：getConfig 已经拿到 rev，后续常规保存不应再额外 db.get。
    const getsBeforeSave = db.gets;
    const reuse = api.saveConfig({ anchors: [], settings: { showFiles: true } });
    if (reuse && reuse.ok && db.gets === getsBeforeSave) {
      ok("getConfig 之后保存复用缓存 rev，不再多读一次数据库");
    } else {
      bad("saveConfig 没有复用 getConfig 缓存的 rev");
    }
    api.exitPlugin();
    if (calls.out === 1) ok("exitPlugin 调用 utools.outPlugin");
    else bad("exitPlugin 未调用 utools.outPlugin");
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
  }
}

// ---------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------
out.push("");
out.push("---------------------------------------------------------------");
out.push("通过 " + pass + " 项  警告 " + warn + " 项  失败 " + fail + " 项");
out.push("工程目录: " + ROOT);
out.push(fail === 0
  ? "结论: 静态自检通过。注意这只是静态检查，运行时仍需在 uTools / 浏览器里真机验证。"
  : "结论: 有 " + fail + " 项失败，先修完再看运行时。");
out.push("---------------------------------------------------------------");
console.log(out.join("\n"));

process.exitCode = fail === 0 ? 0 : 1;

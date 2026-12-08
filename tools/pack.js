#!/usr/bin/env node
/**
 * 打包 manifest：把运行时真正需要的文件复制到 dist/，供 uTools 开发者工具打包成 .upx。
 *
 * 为什么需要它：uTools 打包会把所选目录里的**所有**文件塞进去。直接选项目根目录，
 * docs/、tools/、.git/、README 会一起进包——体积变大，审核还要多看一堆无关文件。
 *
 * 用法：
 *   node tools/pack.js            生成 dist/
 *   node tools/pack.js --list     只打印会打包的文件，不落盘
 *
 * 只导出运行时文件，零依赖。dist/ 已在 .gitignore 中。
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

// 运行时文件：缺一个插件就跑不起来，多一个都是噪音。
// 注意：demo-services.js（演示桥接）属于开发工具，故意不在清单里；
// 发行包缺失桥接层时应显示错误，而不是回退到模拟目录。
const RUNTIME = [
  "plugin.json",
  "logo.png",
  "app.html",
  "app.css",
  "app.js",
  "app-preload.js",
  "bookmark-store.js"
];

// 只允许留在开发仓库、绝不能进包的文件/目录（防呆：RUNTIME 被误改时报警）
const DEV_ONLY = [
  "demo-services.js",
  "tools",
  "docs",
  "README.md",
  "PRD.md",
  "verify.cmd",
  "ui-check.cmd",
  "pack.cmd"
];

const LIST_ONLY = process.argv.includes("--list");

let failures = 0;

function ok(msg) { console.log("  [ OK ]  " + msg); }
function bad(msg) { failures++; console.log("  [FAIL]  " + msg); }
function info(msg) { console.log("  [ -- ]  " + msg); }

function bytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(2) + " MB";
}

function readText(file) {
  return fs.readFileSync(file, "utf8");
}

function assertSafeDist() {
  const parent = path.dirname(DIST);
  if (parent !== ROOT || path.basename(DIST) !== "dist") {
    throw new Error("拒绝清理 dist：解析出的目标不是项目根目录下的 dist/（" + DIST + "）");
  }
  if (fs.existsSync(DIST)) {
    const st = fs.lstatSync(DIST);
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new Error("拒绝清理 dist：它存在但不是普通目录（可能是符号链接）");
    }
    const entries = fs.readdirSync(DIST);
    if (entries.length && !entries.some(function (n) { return RUNTIME.indexOf(n) >= 0; })) {
      // 防呆：目录里没有任何已知运行时文件，却要整体删除，多半是路径配错
      throw new Error("拒绝清理 dist：目录内容不像本插件的产物，请手动检查 " + DIST);
    }
  }
}

function checkPng(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 24) return { ok: false, why: "文件过短" };
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) return { ok: false, why: "不是 PNG（签名不符）" };
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  return { ok: w === 256 && h === 256, why: w + "×" + h + "（uTools 清单要求 256×256）", w: w, h: h };
}

function checkPluginJson() {
  const file = path.join(DIST, "plugin.json");
  let pj;
  try {
    pj = JSON.parse(readText(file));
  } catch (e) {
    bad("plugin.json 不是合法 JSON：" + e.message);
    return;
  }
  ok("plugin.json 解析通过");

  ["main", "preload", "logo"].forEach(function (key) {
    const val = pj[key];
    if (typeof val !== "string" || !val) {
      bad("plugin.json 缺少 " + key);
      return;
    }
    if (path.isAbsolute(val)) {
      bad("plugin.json 的 " + key + " 不能是绝对路径：" + val);
      return;
    }
    if (!fs.existsSync(path.join(DIST, val))) bad("plugin.json 的 " + key + " 指向的文件没进 dist：" + val);
    else ok(key + " -> " + val + "（已在 dist）");
  });

  if (!Array.isArray(pj.features) || !pj.features.length) {
    bad("plugin.json 的 features 为空");
  } else {
    ok("features 共 " + pj.features.length + " 条");
    pj.features.forEach(function (f) {
      if (!f || typeof f.code !== "string" || !f.code) bad("features 里有条目缺 code");
      if (f && Array.isArray(f.cmds) && f.cmds.length > 5) bad("feature " + f.code + " 的 cmds 超过 5 条（官方上限）");
    });
  }
}

function checkHtmlRefs() {
  const html = readText(path.join(DIST, "app.html"));
  const refs = [];
  const re = /<(?:link|script)\b[^>]*\b(?:href|src)="([^"]+)"/gi;
  let m;
  while ((m = re.exec(html))) {
    const ref = m[1];
    if (ref.charAt(0) === "#" || /^(?:https?:|data:|mailto:)/i.test(ref)) continue;
    if (refs.indexOf(ref) < 0) refs.push(ref);
  }
  if (!refs.length) {
    bad("app.html 没有引用任何本地资源，打包可能不完整");
    return;
  }
  refs.forEach(function (ref) {
    const clean = ref.split("?")[0].split("#")[0];
    if (!clean) return;
    if (!fs.existsSync(path.join(DIST, clean))) bad("app.html 引用的资源没进 dist：" + ref);
    else ok("app.html 引用存在：" + clean);
  });
}

function checkForbidden() {
  const os = require("os");
  // 只拦“本机真实路径”：ROOT 与用户目录。C:\Users\you\Work 这类文档示例不算问题。
  const localPaths = [ROOT, os.homedir()].filter(Boolean);
  const patterns = [
    { re: /(?:^|[^A-Za-z0-9_])(?:docs|tools)[\\/]/, why: "引用了开发目录（docs/ tools/），这些不会进包" },
    { re: /\b[A-Za-z0-9_-]+\.(?:cmd|upx)\b/i, why: "引用了发布/自检脚本或安装包" },
    { re: /market-listing/i, why: "引用了上架文案" }
  ];
  const textFiles = fs.readdirSync(DIST).filter(function (n) {
    return /\.(?:html|css|js|json)$/i.test(n);
  });
  let hits = 0;
  textFiles.forEach(function (name) {
    const src = readText(path.join(DIST, name));
    patterns.forEach(function (p) {
      if (p.re.test(src)) {
        bad(name + " " + p.why);
        hits++;
      }
    });
    const normalized = src.replace(/\//g, "\\").toLowerCase();
    localPaths.forEach(function (lp) {
      if (normalized.indexOf(lp.toLowerCase()) >= 0) {
        bad(name + " 写死了本机绝对路径：" + lp);
        hits++;
      }
    });
  });
  if (!hits) ok("运行时代码没有引用开发目录 / 本机路径");
}

// 发行包只允许运行时文件：演示桥接与开发脚本一律不得出现。
function checkNoDevOnly() {
  let hits = 0;
  DEV_ONLY.forEach(function (name) {
    if (fs.existsSync(path.join(DIST, name))) {
      bad("发行包里出现了开发文件：" + name);
      hits++;
    }
  });
  const textFiles = fs.readdirSync(DIST).filter(function (n) {
    return /\.(?:html|css|js|json)$/i.test(n);
  });
  textFiles.forEach(function (name) {
    if (/demo-services/i.test(readText(path.join(DIST, name)))) {
      bad(name + " 仍引用 demo-services.js（演示代码不能进发行包）");
      hits++;
    }
  });
  if (!hits) ok("发行包不含演示桥接 / 开发文件");
}

function checkSyntax() {
  const jsFiles = RUNTIME.filter(function (n) { return /\.js$/i.test(n); });
  jsFiles.forEach(function (name) {
    const src = readText(path.join(DIST, name));
    if (/^\uFEFF/.test(src)) bad(name + " 带 BOM（uTools 预览/打包不友好）");
    try {
      // 函数体编译：只校验语法，不执行；兼容顶层 return 的 CommonJS 写法
      new Function(src);
      ok(name + " 语法通过");
    } catch (e) {
      bad(name + " 语法错误：" + e.message);
    }
  });
}

function main() {
  console.log("===============================================================");
  console.log(" DirNavigator - pack runtime files into dist/");
  console.log(" Root: " + ROOT);
  console.log("===============================================================");
  console.log("");

  if (fs.existsSync(DIST) && path.dirname(DIST) !== ROOT) {
    console.log("  [FAIL]  dist 路径异常：" + DIST);
    process.exit(1);
  }

  if (LIST_ONLY) {
    console.log("== 将打包的文件 ==");
    RUNTIME.forEach(function (name) {
      const p = path.join(ROOT, name);
      if (fs.existsSync(p)) info(name + "  " + bytes(fs.statSync(p).size));
      else bad("缺少运行时文件：" + name);
    });
    console.log("");
    console.log(failures ? "结果: " + failures + " 个问题" : "结果: 清单完整");
    process.exit(failures ? 1 : 0);
  }

  assertSafeDist();
  if (fs.existsSync(DIST)) fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  console.log("== 1. 复制运行时文件 ==");
  let total = 0;
  RUNTIME.forEach(function (name) {
    const src = path.join(ROOT, name);
    if (!fs.existsSync(src)) {
      bad("缺少运行时文件：" + name);
      return;
    }
    fs.copyFileSync(src, path.join(DIST, name));
    const size = fs.statSync(src).size;
    total += size;
    ok(name + "  " + bytes(size));
  });
  console.log("  合计 " + RUNTIME.length + " 个文件，" + bytes(total));
  console.log("");

  console.log("== 2. 清单与资源 ==");
  checkPluginJson();
  checkHtmlRefs();
  console.log("");

  console.log("== 3. 图标 ==");
  const png = checkPng(path.join(DIST, "logo.png"));
  if (png.ok) ok("logo.png 是 256×256 PNG");
  else bad("logo.png 不合格：" + png.why);
  console.log("");

  console.log("== 4. 语法与残留引用 ==");
  checkSyntax();
  checkForbidden();
  checkNoDevOnly();
  console.log("");

  console.log("---------------------------------------------------------------");
  if (failures) {
    console.log("结果: 打包检查失败，" + failures + " 个问题。dist/ 已生成，但请先修掉上面的问题。");
    console.log("提示: 运行 node tools/verify.js 可查看源码层面的详细诊断。");
    process.exit(1);
  }
  console.log("结果: 打包检查通过。dist/ 已就绪（" + RUNTIME.length + " 个文件，" + bytes(total) + "）。");
  console.log("");
  console.log("下一步：uTools 开发者工具 -> 载入本地插件 -> 选择 " + DIST);
  console.log("        点「打包」生成 .upx；提交市场前先按 docs/market-listing.md 配好文案。");
  console.log("---------------------------------------------------------------");
  process.exit(0);
}

main();

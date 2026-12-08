#!/usr/bin/env node
/**
 * tools/demo-preview.js —— 开发/验收用的浏览器预览（零依赖，不进发行包）
 *
 * 为什么需要它：app.html 不再引用 demo-services.js（审核要求发行包不带演示
 * 代码），直接双击 app.html 只会看到「桥接层加载失败」。本脚本启动一个本地
 * 静态服务，在返回 app.html 时把 tools/demo-services.js 注入到 app.js 之前，
 * 只用于开发期在浏览器里点界面；发行版仍然走 uTools preload。
 *
 * 用法：
 *   node tools/demo-preview.js              # http://127.0.0.1:5173/
 *   node tools/demo-preview.js --port=8080  # 指定端口
 *
 * 只服务运行时的 html/css/js/png，不会把 tools/、docs/ 暴露出去。
 */
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const DEMO_FILE = path.join(__dirname, "demo-services.js");
const MARKER = '<script src="app.js"></script>';

const PORT_ARG = process.argv.find(function (a) { return a.indexOf("--port=") === 0; });
const PORT = (function () {
  const n = PORT_ARG ? parseInt(PORT_ARG.slice("--port=".length), 10) : 5173;
  return Number.isFinite(n) && n > 0 && n < 65536 ? n : 5173;
})();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

function buildDemoPage() {
  const demoSource = fs.readFileSync(DEMO_FILE, "utf8");
  const html = fs.readFileSync(path.join(ROOT, "app.html"), "utf8");
  if (html.indexOf(MARKER) < 0) {
    throw new Error("app.html 里找不到 <script src=\"app.js\"></script>");
  }
  return html.replace(MARKER,
    "<script>\n" + demoSource + "\n</script>\n" + MARKER);
}

function send(res, status, type, body) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

const server = http.createServer(function (req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  } catch (e) {
    send(res, 400, "text/plain; charset=utf-8", "bad request");
    return;
  }

  if (urlPath === "/" || urlPath === "/app.html") {
    try {
      send(res, 200, MIME[".html"], buildDemoPage());
    } catch (e) {
      send(res, 500, "text/plain; charset=utf-8", "预览页生成失败：" + ((e && e.message) || e));
    }
    return;
  }

  const rel = urlPath.replace(/^\/+/, "");
  // 只服务根目录下的运行时资源，避免把 tools/、docs/ 暴露给浏览器
  if (!rel || rel.indexOf("/") >= 0 || rel.indexOf("\\") >= 0) {
    send(res, 404, "text/plain; charset=utf-8", "not found");
    return;
  }
  const file = path.resolve(ROOT, rel);
  const inside = file === ROOT || file.indexOf(ROOT + path.sep) === 0;
  const ext = path.extname(file).toLowerCase();
  if (!inside || !MIME[ext] || ext === ".html") {
    send(res, 404, "text/plain; charset=utf-8", "not found");
    return;
  }

  fs.readFile(file, function (err, body) {
    if (err) {
      send(res, 404, "text/plain; charset=utf-8", "not found");
      return;
    }
    send(res, 200, MIME[ext], body);
  });
});

server.on("error", function (e) {
  console.error("启动失败：" + ((e && e.message) || e));
  console.error("端口 " + PORT + " 可能已被占用，试试 node tools/demo-preview.js --port=8080");
  process.exitCode = 1;
});

server.listen(PORT, "127.0.0.1", function () {
  console.log("Demo preview: http://127.0.0.1:" + PORT + "/");
  console.log("演示数据由 tools/demo-services.js 注入；发行包不包含该文件。");
  console.log("按 Ctrl+C 停止。");
});

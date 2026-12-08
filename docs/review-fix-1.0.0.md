# 文件夹书签 1.0.0 · 审核整改说明

整改日期：2026-11-27
整改范围：审核意见中的「必须整改」1 项 + 「建议整改」3 项（一并处理，避免同类问题再次触发审核）。
发行包：`dist/`，仅 7 个运行时文件；演示桥接与全部开发脚本不随包发布。

## 一、必须整改（已修复）

**问题**：`app.html` 无条件加载 `demo-services.js`（13 KB），桥接层缺失时用虚构的 Windows 目录树接管 `window.services`，用户只能靠角标分辨真假目录。

**整改**：

1. 从发行包删除 `demo-services.js`：运行时清单（`tools/pack.js` 的 `RUNTIME`）只剩 `plugin.json`、`logo.png`、`app.html`、`app.css`、`app.js`、`app-preload.js`、`bookmark-store.js`，并新增防呆检查，dist 里出现 `demo-services.js`、`tools/`、`docs/` 等开发文件会直接报错。
2. 从 `app.html` 删除对应的 `<script>` 标签，页面只加载 `app.js` 一个业务脚本。
3. 桥接层缺失时页面直接显示错误提示（`app.js` 的 `bridgeReady()` / `showFatal()`），明确说明「没有收到 window.services，无法访问文件系统」，并提示通过 uTools 打开或重新安装；**不再回退到任何模拟数据**。
4. 演示用途留在开发仓库：文件移到 `tools/demo-services.js`，只由 `tools/ui-check.js`（CDP 注入）和 `tools/demo-preview.js`（本地预览）显式加载；其第一行仍检查 `window.services`，绝不覆盖真实桥接。

**验证**：

- `node tools/pack.js`：7 个文件，检查项「发行包不含演示桥接 / 开发文件」「运行时代码没有引用开发目录 / 本机路径」全部通过。
- `node tools/verify.js`：`app.html 未引用 demo-services.js`、`dist/ 不含 demo-services.js` 通过。
- `node tools/ui-check.js`：新增「桥接缺失时的错误提示」用例，移除注入后页面出现「桥接层加载失败」且没有任何列/演示角标，通过。

## 二、建议整改（已处理）

### 1. preload 统一校验打开路径，可执行/脚本二次确认

- 新增 `resolveLocalPath()`：非空、`path.isAbsolute()` 绝对路径、`fs.stat` 存在性校验；`openPath` / `showItem` 都走同一入口，不再把前端字符串直接交给 `utools.shellOpenPath` / `shellShowItemInFolder`。
- 新增 `RISKY_EXTENSIONS`：`.exe`、`.com`、`.bat`、`.cmd`、`.ps1`、`.psm1`、`.vbs`、`.vbe`、`.js`、`.jse`、`.wsf`、`.wsh`、`.hta`、`.scr`、`.msi`、`.msp`、`.lnk`、`.url`、`.reg`、`.jar`，以及自查补充的 `.cpl`、`.msc`、`.pif`、`.scf`、`.inf`、`.gadget`、`.application`、`.appref-ms`、`.diagcab`、`.settingcontent-ms`。
- `openPath` 对高风险扩展名只返回 `{ ok:false, reason:"need-confirm" }`，**不再接受渲染层传入的 `{ confirmed:true }`**；真正执行只能走 `confirmOpen()`，由 preload 自己弹确认框（优先 `utools.showMessageBox`，当前 uTools 版本没有该接口时使用 preload 加载时捕获的原生 `confirm`；消息框默认聚焦「取消」），确认后还会重新校验路径存在性再打开。这样即使后续新增渲染层入口，也无法用布尔值绕过确认。
- `readDir` 同样要求绝对路径；`pickFolder` 的默认目录先校验存在性再传给对话框。

### 2. `saveConfig` 固定 `_id`、只接收白名单字段

- `saveConfig` 不再 `utools.db.put(前端传入的整个 doc)`，而是用 `buildConfigDocument()` 重建文档：
  - `_id` 固定为 `dirnav:config`，`version` 固定为 `1`，忽略前端传入的同名字段；
  - 只接收 `anchors` 与 `settings`；锚点逐字段校验（`id` 非空且唯一、`path` 必须是绝对路径、`color` 必须是 `#rrggbb`、`pinned` 布尔、时间/排序为有限数字），数量上限 500；
  - `settings` 只保留 `showFiles` / `showHidden` / `colWidth` / `lastPath` / `colWidths`，做类型与范围校验（列宽 160–560、最多 80 条、忽略 `__proto__` 等危险键）；
  - 任意字段非法时整份拒绝（返回 `{ ok:false, reason:"invalid", error }`），不会写入半份脏数据。
- `_rev` 由 preload 管理：`getConfig` 时缓存最近一次 rev，常规保存只 `put` 一次；只有写入冲突才重新读取最新 rev 重试，渲染层不再决定 `_rev`。
- `lastPath` 属于「下次从哪继续」的提示，改为导航渲染后延迟 200ms 保存，避免点击目录时同步写库；关闭/刷新/窗口隐藏时统一 flush，不会丢最后访问目录。

### 3. 业务逻辑下放，preload 只保留必要封装

- `app-preload.js` 现在只提供：`readDir`（原始条目，可带 `{ files:false }` 仅跳过文件条目以减少「不显示文件」时的跨桥传输；隐藏项/噪音/排序仍由前端负责）、`listDrives`、`stat`、`openPath`、`confirmOpen`、`showItem`、`copyText`、`pickFolder`、`getCurrentFolder`、`getPath`、`getConfig`、`saveConfig`、`exitPlugin`、`onEntry` / `takePendingEntry`。
- 已从 preload 删除：噪音文件过滤（`isDenylisted`）、自然排序（`naturalCompare`）、`listDir` 组合逻辑、`splitPath` 面包屑拆分。
- `app.js` 新增：`DENYLIST` / `isDenylisted`、`naturalCompare` / `sortDirItems`、`splitPath` / `normalizePath` / `joinPath`，负责隐藏项与噪音过滤、目录优先排序、面包屑拆分、1000 项截断和入口排队（`queuedEntry` + `runEntry`）。
- 入口竞态：preload 只在「页面还没有监听者」时暂存最新一次目标，页面 `init()` 用 `takePendingEntry()` 取走；页面侧的 `queuedEntry` 负责初始化期间的合并，两边职责不重叠。

### 4. 提交前自查补充（已处理）

- **preload 原生确认**：`openPath` 不再接受 `{ confirmed:true }`，高风险扩展名统一走 `confirmOpen()`；补齐 `.cpl` / `.msc` / `.pif` / `.scf` / `.inf` / `.gadget` / `.application` / `.appref-ms` / `.diagcab` / `.settingcontent-ms`。渲染层只调用 `services.confirmOpen(p)`，确认框由 preload 弹出，取消/关闭一律不执行。
- **bookmark-store 写入白名单**：新增 `sanitizeConfig()`，`putConfig()` 写回前固定 `_id`/`version`、只保留 anchors/settings 白名单、书签路径必须为绝对路径、列宽限制 160–560、忽略 `__proto__` 等危险键；`collectCurrentFolder()` 先校验 `path.isAbsolute(p)`。这样「收藏当前文件夹」不会把 db 里的残留字段原样回写。
- **清单字段**：`plugin.json` 补顶层 `"version": "1.0.1"` 与商店 `description`。
- **验证**：verify 新增 `confirmOpen` 取消/确认、`.cpl`、默认按钮、无 `showMessageBox` 时的原生 `confirm` 兜底、bookmark-store 白名单等断言；preload mock 行为测试增至 42 项。

## 三、自检结果

| 命令 | 结果 |
| --- | --- |
| `node tools/verify.js` | 139 项通过，0 警告，0 失败（含 42 项 mock `utools`/`electron` 的 preload 行为测试） |
| `node tools/ui-check.js` | 64 项通过，0 失败（含隐藏项过滤与「桥接缺失不回退模拟数据」） |
| `node tools/pack.js` | 通过，dist 仅 7 个运行时文件 |
| `node --check`（全部 JS） | 通过 |

### 点击延迟修订（随 1.0.0 重新提交）

审核整改后收到「点击文件夹反应变慢」的反馈。用 headless Chrome 对整改前（`aba5944`）和当前版本跑同一组「点击 client-2024 → 面包屑返回 Work」基准，点击→渲染均为约 262–266ms，差异在噪声范围内，耗时几乎全部来自既有的 250ms 单击/双击消歧；前端过滤/排序不是原因。真正的增量在 preload 的保存路径：

- 整改后每次导航的 `saveConfig` 从一次 `db.put` 变成 `db.get` + `db.put`。现在 `getConfig` 缓存 rev，常规保存只 `put`；冲突才重新读取并重试。
- `lastPath` 不再在点击路径上同步保存：导航渲染后延迟 200ms 写入，`pagehide` / `visibilitychange` / `exitPlugin` 前 flush。
- 「不显示文件」时 `readDir` 带 `{ files:false }`，preload 直接跳过文件条目，避免大目录把成千上万个文件跨桥接层传一遍再由前端丢弃。

## 四、重新提交步骤

1. `pack.cmd`（或 `node tools/pack.js`）生成干净的 `dist/`；
2. uTools 开发者工具选择 `dist/` 载入，确认关键词入口、资源管理器「收藏当前文件夹」、右键「用文件夹书签打开」三条入口；
3. 打包 `.upx` 后，在干净环境安装一次，再提交市场。

> `preload` 保持明文、未混淆；插件不联网、不上传数据。

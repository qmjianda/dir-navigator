# 文件夹书签（DirNavigator）· 常用目录分栏浏览

**文件夹书签** 是一个 **uTools 8.x** 插件：把 Windows 里"频繁打开深层目录找文件"这件麻烦事，做成一个**可视化、点击为主**的目录导航器。常用目录钉成书签，分栏下钻，一点就到。

- 左侧**书签栏**：登记常用目录（支持别名、颜色、置顶、拖动排序）。
- 右侧 **Miller 列**：像 macOS Finder 的"分栏视图"，点目录向右下钻、点文件直接打开，随时沿**面包屑**向上跳几级。
- 不用记住完整路径、不用纯键盘敲命令——识别代替回忆，专攻"反复访问"场景。

![界面预览](docs/screenshot.png)

> 上图由 `tools/ui-check.js` 在 headless Chrome 中真实运行后自动截取。

---

## 功能

| 能力 | 说明 |
| --- | --- |
| 书签锚点 | 常用目录登记为书签，一键回到起点 |
| 快速收藏 | 资源管理器里按「收藏当前文件夹」直接入栏并打开导航器定位；导航器内点「+」也可一键收藏，Shift+点击命名 |
| Miller 列下钻 | 单击目录向右开新列，点多少钻多少 |
| 拖动列宽 | 拖动列与列之间的边调整宽度（160–560px），双击恢复默认；宽度按目录记住 |
| 长文件名 | 悬停列时临时加宽该列（最多 720px，不写配置）；仍截断时显示完整文件名 tooltip，移开恢复 |
| 面包屑上跳 | 顶部显示完整父级链路，点任意一级跳转 |
| 打开 / 定位 | 单击文件打开；双击目录在资源管理器打开；右键可"定位/复制路径" |
| 此电脑 | 底部入口枚举全部磁盘，从未登记也能浏览 |
| 实时过滤 | 工具栏搜索框过滤当前列，键盘 Ctrl+F 快速聚焦 |
| 右键菜单 | 打开 / 在资源管理器打开 / 定位 / 复制路径 / 添加书签 / 编辑 / 置顶 / 删除 |
| 键盘辅助 | ↑↓ 选择、Enter 打开、← 上一级、→ 下钻、Esc 关闭 |

---

## 文件结构

```
dir-navigator/
├── plugin.json       # 插件清单：入口、关键词、匹配指令
├── logo.png          # 插件图标（uTools 清单要求 PNG，256×256）
├── app.html          # 插件主界面：uTools 主窗口内直接显示，Ctrl+D 原生分离
├── app.css           # 设计系统（冷中性色 + Fluent 风格）
├── app.js            # 渲染层全逻辑（书签/导航/过滤/键盘/右键/设置）
├── app-preload.js    # 唯一桥接：onPluginEnter 入口 + window.services（fs 枚举/打开/存储）
├── bookmark-store.js # 书签配置的 Node 侧共享逻辑（读当前目录、去重、rev 重试保存）
├── verify.cmd        # 静态自检入口（双击运行，调用 tools/verify.js）
├── ui-check.cmd      # 自动 UI 自检入口（headless Chrome + CDP，调用 tools/ui-check.js）
├── pack.cmd          # 打包入口：生成只含运行时文件的 dist/（调用 tools/pack.js）
├── init-git.cmd      # git 初始化 + 首次提交（一次性）
├── push-github.cmd   # 建仓并推送到 GitHub（gh 或手动建空仓两种路径）
├── tools/
│   ├── verify.js        # 静态自检脚本（需 Node.js）
│   ├── ui-check.js      # 自动 UI 自检：真实浏览器点击 + 断言（需 Node.js 22+/Chrome）
│   ├── pack.js          # 打包脚本：复制运行时文件到 dist/ 并做清单、资源、语法检查
│   ├── demo-services.js # 开发用演示桥接（内存目录树，不进发行包）
│   └── demo-preview.js  # 本地预览服务：把演示桥接注入 app.html 后供浏览器调试
├── docs/
│   ├── screenshot.png    # 自动 UI 自检生成的界面截图
│   ├── logo-source.svg   # 图标矢量源文件（改图标后重新导出 logo.png）
│   ├── market-listing.md # 上架文案：名称、简介、关键词、详情页
│   └── review-fix-1.0.0.md # 1.0.0 审核整改说明（不随包发布）
├── .github/
│   └── workflows/
│       └── verify.yml    # CI：每次 push 在 Node 20 上跑一遍静态自检
├── .gitignore        # 忽略 node_modules / 构建产物 / 系统垃圾
├── .gitattributes    # 换行规范：源码 LF，.cmd 强制 CRLF
├── LICENSE           # MIT
└── PRD.md            # 产品定义（过程文档，不影响运行）
```

> `verify.cmd` / `init-git.cmd` / `push-github.cmd` 的**控制台输出故意用英文**：Windows 中文版 cmd 按 GBK(cp936) 解析批处理，UTF-8 文件里的中文会乱码，甚至可能"吞掉"紧跟其后的引号导致命令参数错位。需要中文说明时，写进本文档与代码注释，不要写进 `.cmd`。`init-git.cmd` 的首次提交信息是内置的英文默认值，批处理不解析任何提交文件。

**一条桥接链：**

- `app.html` 运行在 uTools 主窗口的 BrowserView 里，`app-preload.js` 同时负责两件事：
  - 通过 `window.services.*` 提供**原始能力**：`readDir`/`listDrives`/`stat`、`shellOpenPath`/`showItemInFolder`、选择对话框、`utools.db` 读写。噪音过滤、自然排序、面包屑拆分、入口排队与导航都在 `app.js`。
  - 通过 `utools.onPluginEnter()` 接收关键词、资源管理器文件、快速收藏三类入口。页面还没注册监听时，preload 只暂存最新一次入口目标，页面 `init()` 用 `takePendingEntry()` 取走，避免“入口早于页面”的竞态。
- 独立窗口不再由插件创建：uTools 自带 `Ctrl+D` 分离窗口/合回，状态保留，尺寸可调。插件只负责主界面内容。

**一条演示链（只在开发仓库）：**

- `tools/demo-services.js` 用一棵内存目录树 + `localStorage` 模拟桥接，**不随发行包发布**，`app.html` 也不引用它。只在 `tools/ui-check.js`（CDP 注入）和 `tools/demo-preview.js`（本地预览）里显式加载；它第一行会检查 `window.services`，不会覆盖真实桥接。
- 发行版在缺少 `window.services` 时，页面直接显示「桥接层加载失败」，不会回退到模拟目录。

---

## 四种验证方式

| 方式 | 怎么用 | 能验证什么 |
| --- | --- | --- |
| **① 浏览器演示（最快，无需安装）** | `node tools/demo-preview.js`，打开 <http://127.0.0.1:5173/> | 全部视觉与交互：书签增删改/置顶/拖动、Miller 列下钻、面包屑回跳、过滤、键盘、右键菜单、设置、空态。顶部会出现「演示模式 · 模拟数据」角标；打开文件/定位只会弹提示，不真操作 |
| **② uTools 开发模式** | 见下方「安装 / 导入」 | 真实文件系统、`utools.db` 持久化、`shellOpenPath`、`readCurrentFolderPath`、右键匹配指令 |
| **③ 打包后安装** | 开发者工具「打包」出 `.upx` | 同上，且是用户实际安装路径 |
| **④ 自动 UI 自检** | 双击 `ui-check.cmd`，或 `node tools/ui-check.js` | 在 headless Chrome 里用真实鼠标事件跑 70+ 项断言（书签、下钻、面包屑、过滤、键盘、拖动列宽、长文件名悬停、右键、弹窗、设置持久化、快速收藏、竞态守卫、桥接缺失提示），并输出 `docs/screenshot.png` |

> 演示数据存在浏览器 `localStorage`（键 `dirnav:demo:config`），与真实 `utools.db` 互不影响；想重置演示数据，清掉该键或换无痕窗口即可。直接双击 `app.html` 会显示「桥接层加载失败」（发行版没有演示数据），这是预期行为，浏览器预览请走 ①。

---

## 安装 / 导入（开发模式）

1. 打开 uTools，在搜索框输入 **`开发者工具`**（未安装则先在插件中心安装"uTools 开发者工具"）。
2. 进入开发者工具面板，选择 **导入插件项目**，选中本目录（含 `plugin.json` 的那一层）。
3. 导入后插件进入开发模式，修改文件后刷新即可生效。

> uTools 不同版本的开发者工具界面措辞可能略有差异，请以官方文档为准：
> <https://www.u-tools.cn/docs/guide/devtools.html>

---

## 使用方式

**唤起：**

- 关键词：`folders` / `文件夹书签` / `书签栏` / `目录导航` / `文件夹导航`
- 右键文件/文件夹 → **用文件夹书签打开**（`files` 匹配指令）
  - 选中**目录** → 锚定到该目录；
  - 选中**文件** → 锚定到其父目录并高亮该文件。
- 在资源管理器里打开任意文件夹 → 呼出 uTools 输入 **收藏当前文件夹**（或给该指令绑定快捷键）→ 直接加入书签并弹出系统通知，随后自动打开导航器并定位到该目录。
  - 命令依赖 uTools 的 `readCurrentFolderPath()`，**必须让资源管理器保持在前台**；如果当前前台不是资源管理器，会提示先打开文件夹，并打开导航器让你手动选。
  - 同一路径重复收藏不会新增，只提示「已在书签中」，并打开导航器定位过去。
- 关键词入口直接在主窗口显示导航器，不再有“正在打开目录导航器…”中转页；需要更大的工作区时按 **`Ctrl+D`** 分离为独立窗口，再按一次合回。

**交互（点击为主）：**

| 操作 | 效果 |
| --- | --- |
| 单击目录 | 向右下钻一列 |
| 单击文件 | 直接打开（关联程序） |
| 双击目录 | 在资源管理器中打开 |
| 单击书签 | 锚定到该书签目录 |
| 双击书签 | 在资源管理器中打开该书签目录 |
| 点工具栏「+」 | 一键收藏当前资源管理器文件夹（默认名取文件夹名） |
| Shift+点「+」 | 打开命名弹窗，可改名/选颜色/浏览其他目录 |
| 拖动列边 | 调整该列宽度；双击边框恢复设置里的默认列宽 |
| 悬停列 | 临时加宽该列以容纳最长文件名（不超过 720px/可视区）；文件名仍超长时显示完整 tooltip；移开恢复 |
| 单击面包屑 | 跳到该级目录 |
| 右键 | 打开 / 定位 / 复制 / 书签操作 |

**键盘（辅助）：** `↑↓` 选择、`Enter` 打开、`←` 上一级、`→` 下钻、`Ctrl+F` 过滤、`Esc` 关闭/清过滤。

---

## 数据存储

配置保存在 `utools.db` 的文档 `_id: "dirnav:config"`：

```js
{
  _id: "dirnav:config",
  version: 1,
  anchors: [{ id, name, path, color, pinned, order, createdAt, lastVisited }],
  settings: {
    showFiles: true, showHidden: false, colWidth: 212, lastPath: "",
    colWidths: { "c:\\users\\you\\work": 292 }   // 可选：拖动列边后按目录记住的宽度
  }
}
```

- `anchors` 数组顺序即显示顺序；置顶=移到最前并打 pin 标记；拖动=重排序。
- `settings.lastPath` 用于下次打开时恢复上一次会话。
- `settings.colWidth` 是默认列宽；`settings.colWidths` 保存拖动列边后的单列覆盖值（最多 80 条，键为规范化路径）。改默认列宽会清空这些覆盖值。
- 悬停加宽与文件名 tooltip 都是临时状态，不会写入 `colWidths`；鼠标移开、切换目录或重新渲染后恢复默认/已保存宽度。
- 写入由 preload 的 `saveConfig` 统一兜底：`_id` 固定为 `dirnav:config`，`_rev` 由 preload 从数据库读取，渲染层只能提交 `anchors` 与 `settings` 白名单字段；锚点的绝对路径、id 唯一性、颜色格式、列宽范围都会校验，非法文档整份拒绝，不会污染随账号同步的数据库。`bookmark-store.js` 的 `putConfig` 在写回前也走同一套 `sanitizeConfig` 白名单，且一键收藏只接受绝对路径的当前目录，避免把 db 里的残留字段原样写回。

---

## 打包 / 发布

uTools 打包会把**所选目录里的所有文件**塞进 `.upx`。直接选项目根目录，`docs/`、`tools/`、`.git/`、`README.md` 都会跟着进包——体积变大，审核也要多看一堆无关文件。所以先导出运行时文件：

```bat
pack.cmd        :: 生成 dist/（node tools/pack.js）
```

`dist/` 只包含 7 个运行时文件：`plugin.json`、`logo.png`、`app.html`、`app.css`、`app.js`、`app-preload.js`、`bookmark-store.js`。**演示桥接 `tools/demo-services.js` 和所有开发脚本都不会进包**；脚本会额外检查 dist 里没有演示/开发文件、`app.html` 没有引用 `demo-services.js`，并检查清单字段与 `main`/`preload`/`logo` 指向、资源引用、图标是不是 256×256 PNG、JS 语法、以及有没有残留的 `docs/`、`tools/`、本机绝对路径引用。`node tools/pack.js --list` 只打印清单，不落盘。

然后用 uTools 开发者工具 **载入本地插件 → 选择 `dist/` → 打包**，导出 `.upx` 即可分享或提交插件市场。市场文案（名称、简介、关键词、详情页）见 [`docs/market-listing.md`](docs/market-listing.md)。`dist/` 已在 `.gitignore` 中，属于构建产物，不必提交。

---

## 本地自检

```bat
init-git.cmd    :: 首次：git init + 首次提交
verify.cmd      :: 每次改动后：静态自检（需要 Node.js）
ui-check.cmd    :: 需要时：自动 UI 自检（Node.js 22+ 与 Chrome/Edge）
```

三个脚本都可以直接双击，控制台输出英文（原因见上一节），最后会 `pause` 停住等你看结果；在终端里调用可加 `-nopause` 参数跳过暂停。

`tools/verify.js` 覆盖：必需文件齐全、`plugin.json` 字段合法性（`main` 直接指向 `app.html`、`preload` 指向 `app-preload.js`、`dirnav-collect` 的 `mainHide` 与 `explorer.exe` 窗口匹配、`files.fileType` 陷阱）、各 JS 文件的语法编译、`app.html` 的 `id` 与 `app.js` 里 `$("#id")` 选择器一一对应、SVG `<symbol>` 与 `icon()`／`href="#i-*"` 引用对应、`services` 接口与 `app.js` 调用点一致、CSS 括号与 `var()` 变量声明、编码卫生（BOM／混用换行），以及历史 bug 的回归守卫（不再自建独立窗口、入口暂存与页面取走、收藏后打开导航器而不是退出、`window.__dirnav` 调试钩子、`clearFilter`、`prevChainLen`、过滤后刷新状态栏、导航前清理单击定时器、拖动列宽的持久化与样式、收藏去重）。在 Windows 上还会用 mock 的 `utools`/`electron` 跑一遍 preload 行为：绝对路径/存在性校验、`.exe/.bat/.cpl` 等高风险扩展名由 preload 弹确认（优先 `utools.showMessageBox`，缺失时用 preload 捕获的原生 `confirm`）、`saveConfig` 固定 `_id` 与字段白名单、bookmark-store 写入前同套白名单收敛、入口事件投递。

当前静态自检为 **139 项**（Windows；其中 42 项 preload 行为测试依赖 win32 路径语义，Linux CI 会自动跳过），全部通过。

`tools/ui-check.js` 是**零依赖**的真实浏览器自检：用 Node 22 内置的 `WebSocket` 直连 Chrome DevTools Protocol，以 headless 模式打开 `app.html`。演示桥接 `tools/demo-services.js` 不在页面里，而是由脚本在文档创建前通过 CDP 注入；测试助手注入后用 `Input.dispatchMouseEvent` 发真实鼠标事件，覆盖上面人工清单里的主要路径——启动态、书签导航、Miller 下钻、面包屑回跳、上一级、过滤与「筛选命中 N 项」、`Esc` 清过滤、键盘选择/打开/上钻/下钻、拖动列边调宽（宽度变化、相邻列不受影响、重新进入与刷新后保留、双击复位、最小宽度）、右键菜单、添加书签（含「此电脑」视图不预填 `__DRIVES__` 哨兵）、双击书签、设置持久化、快速收藏（一键入栏、默认命名、重复拦截、Shift 命名、读不到路径的兜底提示）、“点目录后立刻切书签不会被 250ms 旧定时器带偏”的竞态守卫，以及最后移除注入后**桥接缺失应显示错误、不得回退到模拟数据**的发行版行为。跑完把界面截图写到 `docs/screenshot.png`。

- 需要 **Node.js 22+**（依赖全局 `WebSocket`）和本机 Chrome 或 Edge；也可用环境变量 `CHROME_PATH` 指定浏览器。
- 找不到浏览器时打印 `[SKIP]` 并以 `0` 退出，不会让本地检查误报失败。
- 该脚本**有意不进 CI**：GitHub Actions 的 `ubuntu-latest` 默认没有 Chrome，为它引入浏览器依赖会拖慢并脆化静态流水线；UI 自检在提交前本地跑一遍即可。

`verify.cmd` 与 `ui-check.cmd` 的退出码都是 `0` = 通过，`1` = 有失败项。

---

## 上传到 GitHub

```bat
push-github.cmd            :: 建仓 + 推送，仓库名默认 dir-navigator
push-github.cmd my-repo    :: 指定仓库名
```

脚本的行为取决于本机环境，两种路径都会自动走通：

**有 GitHub CLI（推荐）** —— 装了 [gh](https://cli.github.com/) 并执行过 `gh auth login`，脚本会直接 `gh repo create --source=. --remote=origin --push` 建一个公开仓库并推送，你不用先在网页上建。

**没有 gh** —— 脚本提示你打开 <https://github.com/new> 创建一个**空仓库**（不要勾 README、.gitignore、license，否则首次推送会被拒），然后把仓库 URL 粘进命令行，脚本负责 `remote add` + `push -u origin main`。

两种路径都要求仓库里已经有提交，所以脚本发现没有 `.git` 时会先自动调用 `init-git.cmd`。

推上去之后，`.github/workflows/verify.yml` 会在每次 push 时用 Node 20 跑一遍 `tools/verify.js`，等于把本地自检搬到云端再验一次。

---

## 人工验证清单（约 5 分钟）

浏览器模式——运行 `node tools/demo-preview.js`，打开 <http://127.0.0.1:5173/>（演示桥接由开发脚本注入；直接双击 `app.html` 会显示桥接缺失提示）：

1. 左栏出现 5 个书签，每个左侧有 8×8 圆角色块
2. 点「Work」→ 面包屑出现 `Work`，右侧列出子目录
3. 点一个子目录 → 右边再开一列，面包屑变长
4. 点面包屑中间某一级 → 它右边的列全部收起
5. 点工具栏 `←` → 回到上一级
6. 双击目录 → 演示模式只弹提示（真实模式会打开资源管理器）
7. 搜索框输入 `src` → 列表只剩匹配项，状态栏显示「筛选命中 N 项」
8. 切换到另一个书签 → 搜索框自动清空，且回到该书签根目录
9. 右键条目 → 菜单出现（打开 / 在资源管理器中定位 / 复制路径 / 加为书签）
10. 工具栏「+」→ 当前资源管理器目录直接入栏（演示模式固定为 Work），不弹窗；再点一次提示「已在书签中」
11. Shift+点「+」→ 弹窗能浏览选目录、改名、选颜色；保存后左栏多一个书签
12. 拖书签换顺序；右键书签可置顶 / 编辑 / 删除
13. 设置里关掉「显示文件」→ 列里只剩目录；重开页面仍保持
14. 拖动列与列之间的边 → 当前列变宽/变窄，双击边框恢复默认；重开页面仍记得

uTools 模式——开发者工具加载 `plugin.json`：

15. 输入 `folders` 回车 → 导航器直接显示在 uTools 主窗口里，不再出现“正在打开…”中转页，并恢复到上次目录
16. 按 `Ctrl+D` → 页面分离为独立窗口，状态不丢；再按 `Ctrl+D` 合回主窗口
17. 资源管理器里打开一个文件夹（保持前台）→ uTools 输入「收藏当前文件夹」→ 系统通知「已收藏」，随后导航器打开并定位到该文件夹；再执行一次提示「已在书签中」，同样定位过去
18. 资源管理器里右键文件夹 → 「用文件夹书签打开」→ 主窗口定位到该文件夹
19. 右键一个文件 → 定位到其父目录，且该文件高亮
20. 按 `Esc` 收起导航器，再次唤起 → 恢复正常，不报错

---

## 故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 直接双击 `app.html` 显示「桥接层加载失败」 | 发行版不包含演示数据，页面在缺少 `window.services` 时按设计报错 | 预期行为；浏览器预览用 `node tools/demo-preview.js`，真机用 uTools 打开 |
| 页面一片空白，或控制台报 `window.services` 未定义 | `app-preload.js` 没加载，或加载时抛错 | 确认 `plugin.json` 的 `preload` 指向 `app-preload.js`；在开发者工具里看主界面控制台报错，常见原因是 `bookmark-store.js` 缺失或 `electron` 模块不可用 |
| 主窗口里列太挤、看不了几列 | uTools 主窗口本身尺寸有限，这是内嵌主界面的取舍 | 按 **`Ctrl+D`** 分离为独立窗口，可自由调整大小；再按一次合回 |
| 右键文件/文件夹没有「用文件夹书签打开」 | `plugin.json` 的 `files` 匹配指令字段非法 | `files` 的 `fileType` 只接受 `"file"` / `"directory"`，**想要文件+文件夹都匹配就整条省略**（当前即如此），`minLength/maxLength` 控制选中数量 |
| 插件图标在 uTools 里不显示 | uTools 清单的 `logo` 只接受 PNG | 已使用 256×256 的 `logo.png`；修改图标时从 `docs/logo-source.svg` 重新导出 PNG，保持同名覆盖 |
| 中文目录名乱码 | 文件系统返回的是 UTF-8，页面声明了 `<meta charset="utf-8">`，正常不会出现 | 若出现，检查宿主是否改写了编码；本插件全部字符串按 UTF-8 处理 |

---

## 已知限制 / 设计取舍

- **枚举用 `fs.readdirSync`（同步即时枚举）**：为的是"前后几级"秒开、零索引；单列超过 1000 项会截断并提示。跨盘全局模糊搜目录名未做（留给后续，需要 Everything 索引，且 1.5a 的 `alpha_instance` 会破坏 SDK 连接）。
- **锚点不做分组**：v1 保持扁平 + 置顶/拖动，分组留待 v2。
- **单击/双击消歧延迟 250ms**：为同时支持"单击下钻"与"双击在资源管理器打开"。
- **列宽按目录记忆**：拖动范围限制在 160–560px，最多保存 80 条覆盖值；超出后按最久未用淘汰。设置里的「默认列宽」仍是所有未单独调整过的列的回退值。
- **长文件名**：列宽本身仍是固定/可拖的，只有鼠标悬停列时才临时加宽（上限 720px，且不超出可视区），移开即恢复；超长文件名在悬停时通常能完整显示，极端长度超出上限时再显示完整 tooltip。临时宽度不写入 `colWidths`，避免一次悬浮把目录宽度永久撑大。
- **主界面是 uTools 主窗口里的 BrowserView**：不再由插件自建 BrowserWindow，所以没有“先 loading 再弹窗”的闪跳；代价是主窗口尺寸受 uTools 限制，需要大工作区时用自带的 `Ctrl+D` 分离。插件无法读取“当前是否已分离”，也不干预分离窗口的生命周期。
- **图标必须是 PNG**：uTools 清单的 `logo` 只接受 PNG，仓库使用 256×256 的 `logo.png`；`docs/logo-source.svg` 仅作矢量源文件，不参与运行。
- **`files` 匹配指令不写 `fileType`**：uTools 只接受 `file`/`directory`，省略才同时匹配文件与文件夹。
- **正常导航不调用 `utools.outPlugin()`**：关键词/文件/收藏入口都只 `showMainWindow()` 并投递目标路径，导航器保持常驻；只有页面里按 `Esc` 或主动关闭时才走 `exitPlugin()` 收起插件。收藏指令也不再“收藏完就退出”。
- **不依赖 uTools 特有 API**：核心逻辑（书签 + Miller 列 + fs 枚举）可平移为独立 Electron/Tauri 应用，降低平台风险。

---

## 平台风险预案

产品逻辑（书签、Miller 列、面包屑、过滤、键盘）全部走 `window.services` 抽象层，不直接调用 uTools API。若未来脱离 uTools，只需重写 `app-preload.js`（把 `utools.*` 换成 Node/Electron 原生实现），`app.html` / `app.js` / `app.css` 可原样复用。

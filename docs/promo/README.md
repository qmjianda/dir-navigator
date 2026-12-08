# 宣传图（uTools 商店）

5 张 1440×810 PNG，按 `01` → `05` 的顺序上传。界面为真实插件 UI，数据来自开发用演示目录，不含本机路径。

| 文件 | 卖点 |
| --- | --- |
| `01-columns.png` | 书签栏 + 分栏下钻 + 面包屑 |
| `02-collect.png` | 一键收藏当前目录（`+` / 资源管理器指令） |
| `03-open.png` | 目录右键菜单：打开、定位、复制、加书签 |
| `04-filter.png` | Ctrl+F 过滤当前列 + 全键盘操作 |
| `05-drives.png` | 底部「此电脑」入口，未收藏目录也能逛 |

## 重新生成

```bash
node tools/promo-shots.js    # 截 5 个真实 UI 状态 → docs/promo/shots/*.png + shots.json
node tools/promo-render.js   # 套用版式 → docs/promo/01-…05-*.png
```

- 只依赖本机 Chrome/Edge，不需要安装 npm 包。
- 改文案或版式：编辑 `docs/promo/promo.html` 后重跑 `promo-render.js`；改界面状态：编辑 `tools/promo-shots.js`。
- `shots/` 是 1024×585 @2x 的原始截图；`shots.json` 记录控件坐标，供蓝色高亮环定位。
- 这些文件只用于商店/文档，`tools/pack.js` 不会把它们打进 `dist/`。

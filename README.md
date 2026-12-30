# FrameSize

现代简约、纯净零追踪的跨浏览器窗口与视口尺寸调节插件（兼容 **Chrome**、**Edge** 与 **Firefox**）。

## 核心功能

- **精准尺寸调节与可靠居中**：同时支持 `Viewport`（网页可视区，含高缩放倍率补偿、超屏自动 Zoom 模拟大屏断点与滚动条微调）与 `Window`（整个浏览器外框）模式；Chromium 端优先基于 `system.display` 获取真实显示器工作区并带位置复验补调，多屏与高版本 Chrome 均可稳定居中。
- **CSS 响应式断点指示器**：Popup 与页面悬浮 Tooltip 实时显示当前命中的 **Tailwind CSS** 或 **Bootstrap 5** 断点徽标（可自由切换或关闭）。
- **自定义预设与拖拽排序**：内置主流 Mobile / Tablet / Laptop / Desktop 断点，支持自由增删改、单边留空、窗口对齐（居中/四角/自定义坐标）与拖拽排序。
- **高效键盘流与快捷操作**：
  - 一键居中当前窗口（`Alt+Shift+C`）、横竖屏旋转（`Alt+Shift+R`）、撤销恢复上一尺寸与缩放（`Alt+Shift+Z`）、最大化、捕获当前尺寸、独立无标签栏窗口打开（Pop-out）。
  - Popup 内支持方向键 `↑ / ↓` 选择预设 + `Enter` 直接应用，自定义宽高输入框支持 `Shift + ↑ / ↓` 以 `10px` 步进微调；点击顶部非 100% 缩放胶囊可一键恢复 `100%`。
- **实时悬浮提示（Resize Tooltip）**：基于 Shadow DOM 样式完全隔离，支持位置、时长与显示内容配置。
- **云同步与备份**：支持 `storage.sync` 跨设备同步，支持 JSON 一键导入/导出（覆盖或合并）。

## 开发与构建

```bash
npm install
npm run typecheck
npm test
npm run package
```

构建完成后会生成：

- `dist/chromium/` 与 `release/framesize-chromium-v*.zip` — 适用于 **Chrome** 与 **Microsoft Edge**
- `dist/firefox/` 与 `release/framesize-firefox-v*.zip` — 适用于 **Firefox**

## 本地加载方式

- **Chrome**：`chrome://extensions/` → 开启开发者模式 → 加载 `dist/chromium`
- **Edge**：`edge://extensions/` → 开启开发人员模式 → 加载 `dist/chromium`
- **Firefox**：`about:debugging#/runtime/this-firefox` → 临时载入 `dist/firefox/manifest.json`

## 云端构建（GitHub Actions）

- **CI（`.github/workflows/ci.yml`）**：每次推送 `main` 或 PR 自动执行 TypeScript 类型检查、Vitest 单测并打包双端 `.zip` 产物。
- **自动发布（`.github/workflows/release.yml`）**：推送 `v*` 标签或手动触发时自动提取 `CHANGELOG.md` 更新日志并发布 GitHub Release。

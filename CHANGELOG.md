# Changelog

All notable changes to **FrameSize** are documented in this file.

## [2.1.0] - 2026-12-30

### Added
- **全面 WCAG 2.2 AA 无障碍与键盘流体验升级**（PR #1, #4, #7）：
  - Popup 预设行拆分为平级原生 `<button>` 控件并改用真实 DOM 焦点管理（`↑/↓` 移动真焦点、重绘后自动还原焦点、`Enter`/`Space` 原生触发），补齐全部图标按钮 `aria-label` 与地标语义。
  - 设置页补齐表单 `<label for>`、`aria-describedby`、`html[lang]` 动态同步与预设弹窗焦点陷阱（`.layout.inert`、`Tab` 循环、`Escape` 关闭、关闭后精准恢复焦点）。
  - 系统升级深浅色 WCAG 2.2 AA 对比度配色 Token（拆分为 `--accent-fill`/`--accent-on-fill`/`--accent-fg`，支持 `prefers-contrast: more` 与 `forced-colors: active`），新增设置页预设「上移 / 下移」按钮与 `Alt+↑/↓` 无拖拽排序及读屏播报。
- **未注入普通网页识别与一键刷新恢复**（PR #11）：
  - 区分「扩展安装/更新后尚未注入脚本的普通网页」与「浏览器内置/商店受限页」，消除误报；在原提示横幅内联提供一键刷新恢复按钮，并将超屏自动缩放扩展至未注入普通网页。

### Performance
- **大幅削减扩展 IPC 与存储往返瀑布（热缓存降幅 ~60%）**（PR #10）：
  - Popup 启动并行加载配置与窗口尺寸；`storage.ts` 单轮次并发读取 `local`/`sync`；后台批量读写会话状态并引入脏检查跳过无变更写入，直接返回最终尺寸减少尾部冗余查询。

### Fixed
- **修复云同步超配额写失败后本地数据回滚与 `content.js` 失同步问题**（PR #12 + 原子重开优化）：
  - `storage.sync` 写失败降级本地时同步关闭 `KEY_SETTINGS.syncEnabled` 以触发已打开页面 `storage.onChanged` 热刷新，并保留降级 Toast 提示不被覆盖；重新开启云同步采用单次原子 `sync.set` 避免超配额时云端半写。
- **根治多窗口/多标签会话存储 RMW 竞态与连续超屏撤销缩放问题**（吸收自 PR #13）：
  - 将撤销历史与超屏自动缩放原点拆分为 per-window / per-tab 独立 session key，配合轻量 `KeyedAsyncLock` 与 `clearAutoZoomOriginIfMatches` 保护中间步撤销不误删原始缩放值。
- **合并审查顺手修复**：修复受限页误显示缩放胶囊、未注入页刷新未校验 `ready` 即报成功、`didRefine` 视口查询时机提前及 `generatePresetId` 长度边界。

### Changed
- **代码结构精简与 CI/Release 安全加固**（PR #2 + 吸收自 PR #3）：
  - 抽取共享纯函数模块 `src/shared/presets.ts` 与 DOM 辅助 `src/shared/dom.ts`，清理冗余死代码。
  - CI 与 Release 工作流采用最小权限、Action 40 位 SHA 固定、只读 `build` 与提权 `publish` 分离、严格版本一致性与 `--strict` 更新日志校验、`unzip -t` 压缩包校验、`SHA256SUMS.txt` 与 SLSA 构建溯源证明。

## [2.0.1] - 2026-12-11

### Fixed
- **修复点击顶部「将当前窗口居中到屏幕」按钮偶发无反应的问题**：
  - Popup 操作通过 `windows.getCurrent()` 显式锁定所属 `windowId`，后台无 `windowId` 时优先限定 `windowTypes: ['normal']` 并支持页面内快捷键透传 `sender.tab.windowId`，彻底避免找错目标窗口。
  - 将退出最大化/全屏态的轮询等待上限延长至 `600ms`，并在居中纯定位失败或位置偏差 `> 4px` 时自动回退为带当前宽高的跨浏览器安全定位（兼容 Chrome / Edge / Firefox）。
  - 移除 Popup 顶部快捷按钮的静默 `catch`，异常时通过底部 Toast 清晰反馈（带溢出截断保护，不撑破弹窗布局）。
- **设置页预设表单数值校验加固**：新增 `Number.isFinite` 防护，防止异常输入导致宽/高或自定义坐标写入 `NaN`。

## [2.0.0] - 2026-12-11

### Fixed
- **彻底修复 Chrome 159+ 调整窗口尺寸时居中失效、跑到屏幕左上角 `(0, 0)` 的问题**：
  - Chromium 构建版引入 `system.display` 权限，后台直接从操作系统显示器列表按窗口落点精准匹配所在屏幕真实 `workArea`，彻底摆脱网页 `window.screen` 伪装或滞后导致坐标算错的隐患（Firefox 保持优雅回退并增加工作区合法性校验）。
  - 退出最大化/全屏态改为轮询等待 `state === 'normal'` 真正落定，消除新版本恢复动画期间坐标被吞掉的时序竞态。
  - 调整尺寸后新增坐标复验与纯定位补调（`verifyAndCorrectPosition`），若浏览器同帧 resize+move 丢弃坐标导致偏差 `> 4px`，自动按窗口实际尺寸重新居中补齐。

### Removed
- **彻底移除所有开发者工具（DevTools）相关功能与 Windows Native Helper**：回归轻盈纯粹的窗口/视口尺寸调节核心定位，移除 `native-helper/`、页面悬浮控制栏、`nativeMessaging` / `scripting` / `host_permissions` 等冗余权限与云端 Go 构建流程，扩展体积与运行时开销大幅精简。

### Added
- **一键居中当前窗口**：Popup 顶部栏新增「居中」快捷按钮，并绑定全局快捷键 `Alt+Shift+C`；旋转窗口时默认同步居中，自定义尺寸提交默认居中对齐。
- **点击缩放胶囊一键恢复 100%**：当页面处于非 `100%` 缩放时，点击 Popup 顶部的缩放百分比胶囊（如 `86%`）可一键还原 `100%` 缩放。
- **Popup 键盘流交互**：打开 Popup 后可直接按 `↑ / ↓` 选择预设并按 `Enter` 立即应用；在自定义宽/高输入框支持 `Shift + ↑ / ↓` 以 `10px` 步进微调。

## [1.4.1] - 2026-11-24

### Fixed
- **修复 Microsoft Edge 简体中文版独立 DevTools 收起后悬浮展开按钮消失的致命 Bug**：Edge 简体中文的 F12 窗口标题为「`开发人员工具`」（此前仅收录了「开发者工具」与繁体「開發人員工具」），导致收起最小化后 Native Helper 找不到窗口并隐藏了悬浮展开按钮；现已补全简繁中/英/日/韩全部 DevTools 窗口标题关键词。
- **修复跨进程 Win32 `ShowWindow` 异步状态延迟**：在 Native Helper 收起与展开窗口后增加最多 150ms 的 `IsIconic` 状态落定等待，确保返回给插件的 `collapsed` 状态准确反映系统真实状态，悬浮按钮即时切换为 **`[ >_ 展开 DevTools ]`**。
- **修复升级扩展后旧标签页未刷新导致看不见悬浮按钮的问题**：新增 `scripting` 按需自动补注机制与幂等注入守卫，升级/重载扩展后无需手动按 F5 刷新已打开的网页即可立即显示悬浮按钮。
- 加固悬浮栏宿主容器样式（显式 `display: block; inset: 0; pointer-events: none;` 与内层 `pointer-events: auto;`），确保在各类网页样式环境下稳定渲染与可点击。

## [1.4.0] - 2026-11-24

### Added
- **网页悬浮 DevTools 迷你控制栏 & 一键展开按钮**：打开独立 DevTools 时，网页角落自动浮现可自由拖拽（记住位置、Shadow DOM 隔离）的毛玻璃迷你控制栏，直接提供 **置顶 / 收起 / 半透明 / 分屏** 可视化按钮，无需记快捷键或反复打开 Popup；支持在设置页「DevTools 助手」一键开关。
- **收起为悬浮按钮 ↔ 点击秒展开（零残影）**：彻底替换 Windows DWM 下易出现外框残影的 `SetWindowRgn` 卷帘裁切，改为干净收起（桌面零残影）并在网页角落显示 **`[ >_ 展开 DevTools ]`** 按钮，点击瞬间原位恢复且自动保持之前的置顶与半透明状态。
- **设置页一键打开浏览器快捷键设置**：Chrome / Edge 设置页新增「打开快捷键设置」按钮，方便随时自定义任意快捷键解决冲突。
- **Native Helper + 浏览器 API 双路探测与跨隔离分屏**：即使部分 Chrome/Edge 版本屏蔽 `windows.getAll({ windowTypes: ['devtools'] })`，依然可通过 Native Helper 稳定识别独立 DevTools 窗口、保持 Popup 按钮可见并完成精准分屏与贴边联动。

### Changed
- 独立 DevTools 始终置顶的默认建议快捷键由易冲突的 `Alt+Shift+P` 调整为低冲突的 `Alt+Shift+Y`（收起/展开仍为 `Alt+Shift+F`，均可在浏览器快捷键页自由修改）。

### Fixed
- 修复最小化后的独立 DevTools 窗口因 Win32 坐标报告 `(-32000, -32000)` 导致无法被几何匹配找回的问题。
- 修复 DevTools 处于最大化态执行跨隔离移动分屏时未先恢复普通态（`IsZoomed`）的问题。
- 为窗口焦点与标签页切换的状态广播增加 220ms 防抖，避免高频切换时重复拉起本地 Helper 子进程。
- 调整悬浮控制栏默认初始位置至右下角偏上，避免与右下角 Resize Tooltip 重叠，并补充未安装伴侣时的内联提示气泡。

## [1.3.1] - 2026-11-24

### Fixed
- **消除 Popup 右侧多余滚动条**：将 `html / body / .app` 锁定在浏览器 `600px` 弹窗上限内（`overflow: hidden`），移除预设列表写死的 `max-height: 286px` 改为弹性自适应高度，彻底杜绝外层系统滚动条。
- **优化预设列表单行紧凑排版**：采用「图标 + 名称 + 右侧等宽尺寸 + 徽标」现代单行样式（行高 `34px`），默认 8 项预设即使在展开 DevTools 快捷条时也可一屏完整展示、内外零滚动条；超出 9 项预设时仅在列表内部平滑滚动。
- 为 Popup 顶部栏、受限提示条与 DevTools 快捷条补齐 `flex-shrink: 0` 防止超多预设时被压缩，并补充 Firefox 标准细滚动条样式（`scrollbar-width: thin`）。

## [1.3.0] - 2026-11-24

### Added
- **置顶 DevTools 半透明透视模式**：Windows Native Helper 新增 Win32 `WS_EX_LAYERED` + `SetLayeredWindowAttributes` 透明度控制（支持 50%–95% 自定义，默认 82%），开启半透明时自动确保置顶，关闭时彻底移除 Layered 样式恢复原生渲染；Popup 快捷条新增一键切换按钮，并支持浏览器全局快捷键自定义绑定。
- **CSS 响应式断点指示器**：在 Popup 视口指标卡及页面 Shadow DOM Resize Tooltip 上实时显示当前宽度命中的响应式断点徽标，支持在设置页切换 **Tailwind CSS**（`xs/sm/md/lg/xl/2xl`）、**Bootstrap 5**（`xs/sm/md/lg/xl/xxl`）或关闭。
- **手机/平板预设自动贴边联动 DevTools**：检测到独立 DevTools 窗口开启时，点击手机/平板预设自动将预览窗口靠左对齐，并让 DevTools 紧贴右侧铺满剩余屏幕（右侧可用宽度不足 `360px` 时自动跳过避免挤压）；支持在设置页「DevTools 助手」开关控制。

### Fixed
- 修复应用手机/平板预设触发 DevTools 自动贴边并展开卷帘后，Popup 快捷条折叠按钮状态未即时刷新的问题。
- 优化 Popup DevTools 快捷条 5 按钮布局宽度与间距，避免在 364px 弹窗宽度下中英文切换时出现挤压溢出。
- 加固 Win32 `SetLayeredWindowAttributes` 失败路径，自动回滚刚添加的 `WS_EX_LAYERED` 窗口样式。

## [1.2.0] - 2026-11-24

### Added
- **屏幕可用逻辑分辨率与系统缩放显示**：Popup 顶部实时状态卡新增当前显示器的逻辑可用工作区尺寸与系统 DPI 缩放倍率（如 `屏幕可用 1707 × 1020 · 缩放 150%`），直观说明高分屏缩放下的逻辑窗口上限。
- **超屏自动缩放模拟大屏视口（Auto-Zoom Fit）**：当目标 `Viewport` 超出当前屏幕逻辑工作区（例如在 150% DPI 的 2560×1600 屏幕上测试 `1920 × 1080`）时，自动降低当前标签页缩放倍率以在有限屏幕内完整 1:1 呈现目标 CSS 断点；切换回普通尺寸或撤销（Undo）时自动恢复原始缩放倍率。设置页支持一键开关。
- **自动化 Release 更新日志**：GitHub Release 流水线自动提取 `CHANGELOG.md` 对应版本条目作为发布说明。

### Changed
- 默认预设中的 `Desktop Full HD (1920 × 1080)` 改为 `Viewport` 模式，搭配超屏自动缩放即可在任意高分缩放屏上直接完整预览 `1920 × 1080` 页面布局。
- 撤销（Undo）快照新增标签页缩放倍率记录，撤销时同步还原窗口尺寸、位置与页面缩放。

### Fixed
- 修复网页处于非 100% 缩放时，回传的系统缩放倍率（DPR）被页面 Zoom 污染的问题。
- 修复从超屏 `Viewport` 切换到 `Window` 模式预设时未自动恢复原页面 Zoom 的边界问题。
- 修复自定义尺寸表单提交触发超屏自动缩放时未提示实际缩放百分比的问题。
- 新增已关闭标签页与窗口的会话缓存自动清理，避免长期运行残留。

## [1.1.0] - 2026-11-24

### Added
- **独立 DevTools 窗口助手（Windows Native Helper）**：
  - 新增轻量无常驻本地伴侣 `framesize-helper.exe`（纯 Go Win32 实现，通过 Chrome / Edge / Firefox 官方 Native Messaging 通信）。
  - **系统级始终置顶（`Alt+Shift+P`）**：通过 `SetWindowPos(HWND_TOPMOST, SWP_NOACTIVATE)` 置顶独立 F12 窗口，操作网页绝不抢焦点。
  - **真·卷帘折叠（`Alt+Shift+F`）**：通过 `SetWindowRgn` 仅保留顶部标题栏可见（下方点击直接穿透到网页，零面板重排）；未安装伴侣时自动平滑降级为“最小化收起 ↔ 唤出”。
  - **防遮挡智能分屏**：支持主浏览器窗口与独立 DevTools 左右/上下紧贴排版，互不覆盖。
  - Options 新增「DevTools 助手」面板，支持伴侣状态检测、卷帘高度与分屏比例配置，以及带扩展 ID 的一键注册命令复制。
- 提供免管理员权限的 `install.ps1` / `uninstall.ps1` 注册脚本，支持 Chrome、Edge 与 Firefox 共存。

### Fixed
- 修复独立 DevTools 处于最大化态执行卷帘折叠时的 DWM 边框裁切偏移。
- 修复 `SetWindowRgn` 失败路径的 GDI 句柄释放问题。
- 修复 Windows PowerShell 5.1 下脚本编码兼容及多次注册覆盖已有 Chromium Origin 的问题。

## [1.0.0] - 2026-11-24

### Added
- 首个正式版本发布，全面兼容 **Chrome**、**Edge** 与 **Firefox**（Manifest V3）。
- 支持 `Viewport` 与 `Window` 双模式精准调整（含页面缩放倍率与边框开销自动补偿、单次微调校正）。
- 支持自定义预设 CRUD、拖拽排序、窗口对齐（居中/四角/自定义坐标）、横竖屏旋转、撤销历史、最大化、捕获当前尺寸与独立无标签栏窗口打开（Pop-out）。
- 内置基于 Shadow DOM 样式隔离的实时毛玻璃 Resize Tooltip，支持位置、显示内容与隐藏时长配置。
- 支持全局快捷键与页面内自定义快捷键、浏览器云同步（`storage.sync`）与 JSON 导入/导出（覆盖/合并，兼容常见旧预设结构）。
- 支持浅色/深色自动主题与中/英文双语界面，全项目零 `innerHTML`。

# 离线版更新功能索引（关闭自动检测更新 + 隐藏更新按钮 + 隐藏「检查更新」）

> 本文是排查索引文档，只记录「更新从哪来、在哪校验、在哪弹提示、在哪显示按钮」的确切位置，供后续动手关闭时逐项对照。
> 结论：本项目存在**两套互不相同的更新机制**（自有 Electron 更新 vs 上游 deepseek-harness 的 electron-updater），三个变体各一套代码。
> 用户已明确：**「检查更新」按钮也要隐藏**（人工入口也要隐藏；见第六节「检查更新入口隐藏清单」）。
> **状态**：排查阶段已完成，A/B/C/D 四项改动已在 Beta + Next 落地并通过测试；执行过程与结果见 `docs/更新功能隐藏与内网定制改造-排查与执行日志.md` 第八节。本文件继续作为定位索引保留。

## 零、一句话总览

| 变体 | 代码根 | 自动检测入口 | 弹窗/通知 | 更新按钮（UI） |
| --- | --- | --- | --- | --- |
| Stable | `dsh-plugin-desktop/` | Cordis 插件 `desktop-updates`（`update-lifecycle.ts` 定时器） | `adapter.notify(updateAvailableNotification())` | 托盘 `check-for-updates` 项 + 设置页「检查更新」+ 标题栏版本卡「检查更新」 |
| Beta | `dsh-plugin-desktop-beta/` | `main.ts:2062` `updates.start()` → `NextUpdates` 30s 后轮询 6h | `native.notifyUpdate()` / `promptAvailableUpdate()` 对话框 | 托盘菜单 / 设置页「应用更新」块（`updates.tsx`）/ 通用设置页「检查更新」 |
| Next | `dsh-desktop-next/` | 与 Beta 同构（同 line 号） | 同 Beta | 同 Beta |

> 隐藏所有「检查更新」按钮 → 见**第六节**；关闭自动检测 → 见**第二节**。两件都要做。

## 一、更新的「来源」与校验（请求发到哪里）

### 1. 统一的版本接口

`dsh-plugin-desktop/src/update-checker.ts`

- `DESKTOP_VERSION_ENDPOINT = 'https://www.dshdesktop.cn/api/desktop/version'` —— **更新来源就是这个站点**。
- `checkForDesktopUpdate(options: UpdateCheckOptions): Promise<UpdateCheckResult | null>`：GET 该地址，`redirect: 'error'`、`cache: 'no-store'`、超时 `requestTimeoutMs`；失败返回 null 并走 `onError`。
- 请求头：
  - `X-DSH-Desktop-Version`（当前版本）
  - `X-DSH-Desktop-Channel`（`stable | beta | next`）
  - `X-DSH-Desktop-Installation-Id`（`DESKTOP_INSTALLATION_ID_HEADER`）
- 响应契约见 `docs/architecture.md:68`：通道 header 必须与响应 `channel` 一致；stable 只接受正式 SemVer，beta 只接受 `-beta.N`。
- 该函数被两套机制共同调用（Stable 的 lifecycle、Beta/Next 的 `NextUpdates`）。

### 2. 上游（不可改）的更新机制，仅作参照

`deepseek-harness/apps/desktop/`（pinned 子模块，**不得从 desktop 分支修改**）：
`update-schedule.ts`（`DSH_DESKTOP_UPDATE_CHECK_INTERVAL_MS` 默认 600_000、MAX_BACKOFF 3_600_000、JITTER 0.2）、
`update-coordinator.ts`（用 electron-updater 的 `autoUpdater`，配置来自打包的 `app-update.yml` feed）、
`update-configuration.ts`、`main.ts:817` 的 `updateSchedule`。
→ 若换用上游官方 Desktop 壳才会生效；我们自己的 Stable/Beta 不经过这条。

## 二、自动检测（不需要用户点击就会跑）——关闭目标

### A. Stable：`dsh-plugin-desktop`

1. **`dsh-plugin-desktop/cordis.patch.yml`** → `- id: desktop-updates`（name: `dsh-plugin-desktop/updates`）。这里没写 `config`，于是走默认值 `enabled: true`。
   → **最省事的开关：给它配 `config: { enabled: false }`**；`updates.ts` 里 `Config.enabled = z.boolean().default(true)` 是显式的设计开关。
2. `dsh-plugin-desktop/src/updates.ts`
   - `name = 'desktop-updates'`，`inject = ['desktopRuntime','webServer','connection']`
   - Config 字段：`enabled`（默认 true）、`initialDelayMs`（默认 60_000）、`intervalMs`（默认 6*60*60*1000）、`requestTimeoutMs`（默认 15_000）
   - `apply()` 调 `startDesktopUpdateLifecycle(...)` 并注册 webServer 路由 `DESKTOP_UPDATE_CHECK_PATH`
3. `dsh-plugin-desktop/src/update-lifecycle.ts`
   - `startDesktopUpdateLifecycle(options: DesktopUpdateLifecycleOptions): DesktopUpdateLifecycle`
   - 构造里：`if (adapter.isPackaged && policy.enabled) this.scheduleBackgroundCheck(policy.initialDelayMs)`
   - `scheduleBackgroundCheck(delayMs)` → setTimeout → `runBackgroundCheck` → `startCheck()` → `checkForDesktopUpdate(...)` → 结果 `update-available` → `announceBackgroundUpdate(version)` → `adapter.notify(updateAvailableNotification(...))`
   - 轮询：`scheduleBackgroundCheck(intervalMs)` 循环
   - 状态文件 `statePath`（`UpdateStateV3 { version:3, lastNotifiedVersion }`）用于去重"已通知过该版本"
   - `runManualCheck` → `startCheck` → `offerDownload` → `startDownload` → `confirmDownload` → `downloadAndOpen`

### B. Beta：`dsh-plugin-desktop-beta`（Next 同构）

1. **`dsh-plugin-desktop-beta/src/main.ts:2060-2063`**
   ```
   if (!displayless) { native.createTray(); updates.start() }
   ```
   这就是「有网就会自动弹更新」的源头：`updates.start()` 启动后台轮询。
2. `main.ts:415` `const updates = new NextUpdates({ ... })`
   - `available: nextVersion => { ... native.notifyUpdate(nextVersion, () => void promptAvailableUpdate()...) }`
   - `request: (url, init) => net.fetch(url, { ...init, credentials: 'omit' })`
3. `dsh-plugin-desktop-beta/src/updates.ts`：`class NextUpdates`
   - `start()`：`if (!packaged || !['darwin','win32','linux'].includes(platform) || timer || disposed) return`；`setTimeout(poll, 30_000)`；之后每 `6*60*60_000` 轮询
   - `poll` 内 phase 为 `idle|current|error` → `this.check(true)`（background=true）
   - `check(background)`：`status === 'update-available'` 且 background 且 `latestVersion !== notifiedVersion` → `options.available(latestVersion)`
   - phase 状态机：`idle|checking|available|current|downloading|preparing|ready|installing|error`
   - `checkForDesktopUpdate({ channel: 'beta' })` 走同一个版本接口
4. `dsh-desktop-next/src/main.ts`、`dsh-desktop-next/src/updates.ts`：与 Beta 完全同构（同样 line 号 2060/415/993/1069）。

### C. 「有网自动弹」的两种提示表现

- **系统通知**：Beta `native-desktop.ts:186` `notifyUpdate(version, onSelect)` → `new Notification({ title:'系统院智能体', body: '发现新版本 v${version}，点击下载更新。' })`，点击后 `onSelect()` → `promptAvailableUpdate()`。
  Stable 是 `update-lifecycle.ts:361` `updateAvailableNotification(locale, version)` → `adapter.notify(...)`（`update-lifecycle.ts:170`）。
- **对话框**：Beta `main.ts:993` `promptAvailableUpdate()`：`snapshot.phase === 'available' && (installable || manualUpdate)` → `dialog.showMessageBox`，按钮「下载更新/前往下载」「稍后」。
- **原生菜单/托盘检查**：`main.ts:1059-1086` `check-updates` / `download-update` / `install-update` 命令；`main.ts:1069` native 来源的 check-updates 直接 `promptAvailableUpdate()`。
- Stable 托盘：`update-lifecycle.ts` 的托盘项 id `check-for-updates`（label `checkForUpdates` → 调 `checkNow`），beta releaseChannel 时还有 `installStable` 项。

## 三、手动入口与 UI（「隐藏更新按钮」目标）

### Stable（`dsh-plugin-desktop`）

| 位置 | 内容 |
| --- | --- |
| `src/client/DesktopSettingsSection.tsx` | `updateCheck` state、「检查更新」按钮；`dsh-desktop-updates-title` 分组（约 921 行）、按钮约 934-941 行 |
| `src/client/DesktopFrameTitlebarView.tsx` | `DesktopVersionControl` 组件（标题栏的「检查更新」入口） |
| `src/client/desktop-settings-api.ts` | `updateCheck` 路由路径 |
| `src/client/renderer-actions-dispatch.ts` | `'check-for-updates'` action |
| `src/client/compatibility-shell.ts` | `'check-for-updates'` 命令转发 |
| `src/client/electron-runtime.ts:374` | `checkForUpdates` |
| `src/client/tray-locale.ts` | 托盘菜单文案 |

### Beta / Next

| 位置 | 内容 |
| --- | --- |
| `main.ts:1059-1086` | `check-updates` / `download-update` / `install-update` 命令 |
| `main.ts:993` | `promptAvailableUpdate()` 对话框 |
| `native-desktop.ts:186` | 系统通知 `notifyUpdate` |
| `src/client/updates.tsx:41,45` | 设置页的「检查更新/下载更新/安装」按钮 |
| `src/client/desktop-settings/general-tab.tsx:171,175` | 通用设置页的「检查更新」按钮与报错文案 |
| `src/client/desktop-settings/use-desktop-settings-section.ts:272` | `api.checkForUpdates()` 调用点 |
| `src/client/service-settings-client.ts:310` / `settings-adapter.ts:140` | `checkForUpdates: () => this.command({ type: 'check-updates' })` |
| `src/client/service-settings.tsx:230` | `check-updates` 命令处理 |
| `src/desktop-menu.ts:30` | 菜单/托盘的更新项（`updateLabel` → `check-updates`） |
| `src/update-state.ts:21-52` | `updateAction()`：phase→ action 映射，文案「已是最新版本/发现新版本」 |
| `src/desktop-contract.ts:130` / `service-settings-contract.ts:39,139` | `check-updates` 命令类型 |

## 四、不动代码也能先试的开关

1. **最直接**：Stable 的 `cordis.patch.yml` 给 `desktop-updates` 加 `config: { enabled: false }` → 定时器不启动。**注意：它只关自动检测；「检查更新」按钮/托盘项还在**，见第六节一起隐藏。
2. **Beta/Next**：`updates.start()` 是唯一自动入口（`main.ts:2062`），去掉/注释即可终止后台轮询——但这是改代码，不是配置。**「检查更新」按钮另见第六节。**

## 五、关闭时需要同步处理的地方（提醒）

- 相关测试大量引用：`dsh-plugin-desktop/tests/updates.spec.ts`、`dsh-plugin-desktop-beta/tests/updates.spec.ts`、`dsh-desktop-next/tests/updates.spec.ts`、`tests/service-settings.spec.ts` 等。
- `scripts/local-update-drill.mjs` 是本地更新演练脚本。
- AGENTS.md 约定：Beta 先改 → 同步到 `dsh-plugin-desktop`（`corepack yarn check:desktop-variants` 校验）。Beta 与 Next 共享的改动也要同步 `dsh-desktop-next`。
- 「更新这个功能由我维护」：**用户已确认 —— 「检查更新」按钮也要隐藏**（人工入口一并去掉，见第六节）。
- 上游子模块 `deepseek-harness/` **不能改**。

---

## 六、「检查更新」入口隐藏清单（用户明确要求）

> 除了关掉自动检测（第二节），还要把所有「检查更新」的按钮 / 菜单项一并隐藏。
> 下面按「最省事的统一开关 → 逐处 UI」排序；两者选一或叠加都可以。

### A. 最省事：用已有的 `capabilities.updates` 门控（能一次隐藏整个更新分组）

两个变体的设置页都已有 `capabilities?.updates !== false` 的判断，把 `updates: false` 传进去就整组隐藏：

| 变体 | 传 `updates: false` 的位置 | 被隐藏的内容 |
| --- | --- | --- |
| Stable | `dsh-plugin-desktop/src/client/desktop-settings.ts:112` 的 `capabilities: { pluginSelectors: false }` → 加 `updates: false` | `DesktopSettingsSection.tsx:920-944` 整段「更新」分组（含「检查更新」按钮） |
| Beta / Next | `dsh-plugin-desktop-beta/src/client/settings.tsx:54`、`service-settings.tsx:72` 已有 `updates: false`（但 `desktop-settings/general-tab.tsx:158` 用同 `capabilities?.updates !== false` 判断 → 需确认是否实际生效）；`general-tab.tsx:158-178` 是设置页的「检查更新」区块 | `general-tab.tsx` 的更新分组 |
| Beta / Next 的 `NextUpdateSettings` | `dsh-plugin-desktop-beta/src/client/updates.tsx`（及 next 同构） | `settings.tsx:288`、`service-settings.tsx:225` 两处引用 → 整块「应用更新」分组 |

⚠️ Beta/Next 的 `settings.tsx:54`、`service-settings.tsx:72` 的 `capabilities` 是交给**通用设置章节组件**的，而 `general-tab.tsx:158` 读的是同一个 `capabilities`；`NextUpdateSettings` 则**不读 capabilities**（无条件渲染，见 `updates.tsx:13-19`）。所以要真正隐藏 Beta 的整块「应用更新」，还得在 `settings.tsx:288` / `service-settings.tsx:225` 的渲染处删掉 `<NextUpdateSettings .../>`（或组件内包一层判断）。

### B. 各处「检查更新」UI 逐项（若不用 capabilities 开关，就要逐处删）

#### Stable（`dsh-plugin-desktop`）

| 文件:行 | 内容 |
| --- | --- |
| `src/client/DesktopSettingsSection.tsx:385` | `const [updateCheck, setUpdateCheck] = useState<'idle' \| 'checking' \| 'failed'>('idle')` |
| `src/client/DesktopSettingsSection.tsx:549` | `void api.checkForUpdates()`（`runUpdateCheck` 回调） |
| `src/client/DesktopSettingsSection.tsx:920-944` | 整个更新分组：`updatesTitle` / `currentVersion` / 「检查更新」button(931-938) / `updateCheck==='failed'` 报错(940-942) |
| `src/client/DesktopFrameTitlebarView.tsx:26-75` | `DesktopVersionControl` 组件——标题栏版本悬浮卡里的「检查更新」按钮（`RefreshCw` + `checkForUpdates` 文案，61-70 行）；`179` 行是它在标题栏渲染处 |
| `src/client/DesktopFrameTitlebarView.tsx:20,28,32,41` | `checkForUpdates` 类型/引用（删掉该入口时一起清） |
| `src/client/desktop-settings-api.ts` | `updateCheck` 的路由路径（API 侧调用） |
| `src/client/renderer-actions-dispatch.ts` | `'check-for-updates'` action |
| `src/client/compatibility-shell.ts` | `'check-for-updates'` 命令转发 |
| `src/client/electron-runtime.ts:374` | `checkForUpdates` |
| `src/native-ui/compatibility-chrome/main.tsx:22` | `checkForUpdates: () => invoke('check-for-updates')` |
| `src/client/tray-locale.ts` | 托盘「检查更新」文案（托盘项来自 `update-lifecycle.ts` 的 `check-for-updates` 项） |
| `update-lifecycle.ts` 的托盘项 id `check-for-updates` | 托盘菜单的「检查更新」项（见第二节） |

#### Beta / Next（`dsh-plugin-desktop-beta` 与 `dsh-desktop-next` 同构，同 line 号）

| 文件:行 | 内容 |
| --- | --- |
| `src/client/updates.tsx:41-43` | browserOnly 分支的「检查更新」Button（`run({ type: 'check-updates' })`） |
| `src/client/updates.tsx:45-47` | 非 browserOnly 分支的主按钮（`check-updates`/`download-update`/`install-update` 文案共用） |
| `src/client/updates.tsx:34-35` | 「更新公告」链接（该整个 `NextUpdateSettings` 若删掉即随之消失） |
| `src/client/desktop-settings/general-tab.tsx:158-178` | 通用设置页「检查更新」区块（button 165-172，报错 174-176） |
| `src/client/desktop-settings/use-desktop-settings-section.ts:272` | `void api.checkForUpdates()` 调用点 |
| `src/client/service-settings-client.ts:310` | `checkForUpdates: async () => { await this.command({ type: 'check-updates' }, true) }` |
| `src/client/settings-adapter.ts:140` | `checkForUpdates: () => this.command({ type: 'check-updates' })` |
| `src/client/service-settings.tsx:225-231` | `<NextUpdateSettings ... browserOnly .../>` 渲染处 |
| `src/client/settings.tsx:288` | `<NextUpdateSettings state={state} language={language} run={command} />` 渲染处 |
| `src/desktop-menu.ts:30` | 菜单/托盘的「检查更新」项（`updateLabel(...)` → `updateAction(...) ?? 'check-updates'`） |
| `src/update-state.ts:49-52` | `updateAction()`：`idle/current/error` 返回 `'check-updates'` |
| `src/main.ts:1059-1086` | 主进程 `check-updates` / `download-update` / `install-update` 命令分支（后端入口，删 UI 后可留） |
| `src/desktop-contract.ts:130`、`src/service-settings-contract.ts:39,139` | `check-updates` 命令类型定义 |

### C. 隐藏后仍可能触发的路径（提醒）

- Beta/Next `main.ts:1069`：native 来源的 `check-updates` 命令会直接 `promptAvailableUpdate()` 弹对话框——只删 UI 还不够时，这条命令分支也要一并断。
- Beta/Next 的 `main.ts:2062` `updates.start()` 仍会自动轮询 → 必须同时在第二节里关掉。
- Stable `desktop-updates` 的 `enabled:false` 只关定时器；`checkNow` 仍可由上面任一 UI / 托盘项触发 → 因此「隐藏检查更新入口」和「关闭自动检测」要一起做。
- 相关 i18n：`checkForUpdates` / `checkingForUpdates` / `checkForUpdatesError` / `updatesTitle` / `updatesIntro` / `currentVersion` 等文案 key（`dsh-plugin-desktop` 与 beta/next 的 locale 字典里），删 UI 后可能变成未用 key（`verify-client-ui-i18n` 相关门禁）。

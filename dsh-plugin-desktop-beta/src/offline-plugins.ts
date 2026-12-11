/**
 * Catalog of the plugins that ship inside the desktop installation.
 *
 * Every entry here is vendored as a package artifact next to the app and declared in
 * `dsh.optionalBundles`, so enabling one never needs a network round-trip: the Profile
 * selects the bundle by name and the Host loads the copy bundled with this installation.
 *
 * The catalog holds every bundled plugin. The setup pages are a separate, narrower
 * view of it: the first-run flow only presents three of them, while all of them ship
 * with the installation and start switched on.
 */

export interface OfflinePlugin {
  /** Package name, also the bundle name written into the Profile manifest. */
  name: string
  title: { zh: string; en: string }
  description: { zh: string; en: string }
}

export interface OfflinePluginPage {
  /** Stable identifier of one setup page. */
  id: string
  title: { zh: string; en: string }
  description: { zh: string; en: string }
  plugins: readonly OfflinePlugin[]
}

/**
 * Every plugin that ships with the installation. They are always on: the setup
 * pages only present them, they never ask the user to switch them.
 */
export const OFFLINE_PLUGIN_CATALOG: readonly OfflinePlugin[] = [
  {
    name: 'dsh-session-manager',
    title: { zh: '会话与工作区管理', en: 'Session and workspace manager' },
    description: {
      zh: '归档工作区、跨工作区移动会话，支持收藏、待回看、优先级、标签与备注，也能批量操作。',
      en: 'Archive workspaces, move sessions between them, and use favorites, review later, priority, tags and notes, with batch actions.',
    },
  },
  {
    name: 'dsh-finish-line',
    title: { zh: '任务收尾流水线', en: 'Finish-line pipeline' },
    description: {
      zh: '任务会话结束后自动串行跑收尾两步：组件化整理 → 批判式提交。',
      en: 'Runs a two-step finish when a task session ends: component cleanup, then a critical commit review.',
    },
  },
  {
    name: 'dsh-schedule-later',
    title: { zh: '定时发送', en: 'Schedule messages' },
    description: {
      zh: '在输入框选好日期时间，稍后自动送达；也能让模型自己安排回访。',
      en: 'Pick a date and time in the message box and it sends later; the model can also schedule its own follow-up.',
    },
  },
  {
    name: 'dsh-archived-open',
    title: { zh: '归档会话一键打开', en: 'Open archived sessions directly' },
    description: {
      zh: '点侧栏里的归档会话就自动取消归档并打开，省掉「先取消归档、再点开」两步。',
      en: 'Clicking an archived session in the sidebar unarchives and opens it, saving the unarchive-then-open detour.',
    },
  },
  {
    name: 'dsh-toolcall-text-guard',
    title: { zh: '静默兜底', en: 'Silent-turn fallback' },
    description: {
      zh: '模型干到一半不吭声就收尾时，补一句话让它把活干完。',
      en: 'When a model ends a turn mid-task without a word, this nudges it to finish the work.',
    },
  },
  {
    name: 'dsh-web-fetch-open',
    title: { zh: '放开本地抓取', en: 'Open local fetching' },
    description: {
      zh: '让 web_fetch 能抓 localhost、内网、link-local 与本地文件路径。',
      en: 'Lets web_fetch reach localhost, private networks, link-local addresses and local file paths.',
    },
  },
]

/** One setup page, three bundled plugins; no user choice is involved. */
export const OFFLINE_PLUGIN_PAGES: readonly OfflinePluginPage[] = [
  {
    id: 'essentials',
    title: { zh: '随装随用的能力', en: 'Ready-to-use capabilities' },
    description: {
      zh: '以下能力已随安装附带，并默认开启。\n无需设置，进入后即可直接使用。',
      en: 'These capabilities ship with the installation and are already on.\nNo setup is needed — they are ready as soon as you start.',
    },
    plugins: [
      OFFLINE_PLUGIN_CATALOG[0]!,
      OFFLINE_PLUGIN_CATALOG[1]!,
      OFFLINE_PLUGIN_CATALOG[2]!,
    ],
  },
]

/** Every bundled plugin name, in catalog order. */
export const OFFLINE_PLUGIN_NAMES: readonly string[] = OFFLINE_PLUGIN_CATALOG.map(plugin => plugin.name)

/** Default-on capability set: every bundled plugin, with every optional switch off. */
export const DEFAULT_OFFLINE_PLUGINS: readonly string[] = OFFLINE_PLUGIN_NAMES

/** Whether a value names one of the bundled plugins. */
export function isOfflinePluginName(value: unknown): value is string {
  return typeof value === 'string' && OFFLINE_PLUGIN_NAMES.includes(value)
}

/** The bundled plugin a name refers to, or undefined when the name is unknown. */
export function offlinePlugin(name: string): OfflinePlugin | undefined {
  return OFFLINE_PLUGIN_CATALOG.find(plugin => plugin.name === name)
}

/**
 * Validate the vendored offline plugin artifacts selected by Beta and Next.
 *
 * Offline plugins are third-party DSH bundles that ship inside the desktop
 * installation. They must never be downloaded at install time, so the release
 * pipeline vendors them as immutable tarballs and records where each one came
 * from.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

export const OFFLINE_PLUGIN_WORKSPACES = ['dsh-plugin-desktop-beta', 'dsh-desktop-next']
export const OFFLINE_PLUGIN_PEER = '@deepseek-ai/cordis'
export const OFFLINE_PLUGIN_VENDOR_DIRECTORY = 'vendor/offline-plugins'

/** Upstream sources of the plugins that ship with the desktop installation. */
export const OFFLINE_PLUGIN_REPOSITORIES = {
  'dsh-archived-open': 'https://github.com/gpboyer2/dsh-archived-open.git',
  'dsh-finish-line': 'https://github.com/gpboyer2/dsh-finish-line.git',
  'dsh-schedule-later': 'https://github.com/gpboyer2/dsh-schedule-later.git',
  'dsh-session-manager': 'https://github.com/hkkz9522/dsh-session-manager.git',
  'dsh-toolcall-text-guard': 'https://github.com/gpboyer2/dsh-toolcall-text-guard.git',
  'dsh-web-fetch-open': 'https://github.com/gpboyer2/dsh-web-fetch-open.git',
}

export const OFFLINE_PLUGIN_PACKAGES = Object.keys(OFFLINE_PLUGIN_REPOSITORIES)

export function offlinePluginArtifactResolution(artifact) {
  return `file:${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/${artifact}`
}

const json = path => JSON.parse(readFileSync(path, 'utf8'))

/** The cordis range the desktop runtime ships with; vendored plugins peer against it. */
export function runtimePeerRanges(root) {
  const manifests = OFFLINE_PLUGIN_WORKSPACES.map(workspace => json(join(root, workspace, 'package.json')))
  const ranges = manifests.map(manifest => manifest.dependencies?.[OFFLINE_PLUGIN_PEER])
  if (ranges.some(range => typeof range !== 'string' || !range)) {
    throw new Error(`Missing offline plugin runtime peer: ${OFFLINE_PLUGIN_PEER}`)
  }
  return { [OFFLINE_PLUGIN_PEER]: [...new Set(ranges)].join(' || ') }
}

/** Throws on stale provenance, a mismatched source, or an obsolete installation. */
export function assertPreparedOfflinePluginsRelease(root, expectedCommits = {}, { installed = true } = {}) {
  const provenance = json(join(root, OFFLINE_PLUGIN_VENDOR_DIRECTORY, 'provenance.json'))
  const fail = message => {
    throw new Error(`offline plugin release check failed: ${message}. Run corepack yarn offline-plugins:prepare-release.`)
  }
  for (const name of OFFLINE_PLUGIN_PACKAGES) {
    const entry = provenance.plugins?.[name]
    if (!entry) fail(`${name} has no provenance entry`)
    if (expectedCommits[name] && entry.commit !== expectedCommits[name]) fail(`${name} is not from the selected commit`)
    if (entry.repository !== OFFLINE_PLUGIN_REPOSITORIES[name]) fail(`${name} comes from an unexpected repository`)
    const artifact = entry.artifact
    if (typeof artifact !== 'string' || basename(artifact) !== artifact || !artifact.endsWith('.tgz')) {
      fail(`${name} has an invalid artifact path`)
    }
    const commitMarker = new RegExp(`(?:-|\\.)desktop\\.c${entry.commit.slice(0, 12)}\\.`)
    if (typeof entry.desktopVersion !== 'string' || !commitMarker.test(entry.desktopVersion)) {
      fail(`${name} artifact version does not identify the selected commit`)
    }
    const bytes = readFileSync(join(root, OFFLINE_PLUGIN_VENDOR_DIRECTORY, artifact))
    if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) fail(`${name} artifact checksum mismatch`)
  }
  if (JSON.stringify(provenance.runtimePeers) !== JSON.stringify(runtimePeerRanges(root))) fail('runtime peers have changed')
  const rootManifest = json(join(root, 'package.json'))
  for (const name of OFFLINE_PLUGIN_PACKAGES) {
    const entry = provenance.plugins[name]
    if (rootManifest.resolutions?.[name] !== offlinePluginArtifactResolution(entry.artifact)) {
      fail(`root resolution references a different ${name} artifact`)
    }
  }
  for (const workspace of OFFLINE_PLUGIN_WORKSPACES) {
    const manifest = json(join(root, workspace, 'package.json'))
    for (const name of OFFLINE_PLUGIN_PACKAGES) {
      const entry = provenance.plugins[name]
      if (manifest.dependencies?.[name] !== `file:../${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/${entry.artifact}`) {
        fail(`${workspace} references a different ${name} artifact`)
      }
      if (!manifest.dsh?.optionalBundles?.includes(name)) fail(`${workspace} does not list ${name} as an optional bundle`)
      if (installed) {
        const dependency = json(join(root, workspace, 'node_modules', name, 'package.json'))
        if (dependency.version !== entry.desktopVersion) fail(`${workspace} has an outdated installed ${name} package`)
        if (dependency.peerDependencies?.[OFFLINE_PLUGIN_PEER] !== provenance.runtimePeers[OFFLINE_PLUGIN_PEER]) {
          fail(`${workspace} has mismatched installed ${name} peers`)
        }
      }
    }
  }
  return provenance
}

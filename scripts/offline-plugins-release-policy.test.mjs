import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  OFFLINE_PLUGIN_PACKAGES,
  OFFLINE_PLUGIN_PEER,
  OFFLINE_PLUGIN_REPOSITORIES,
  OFFLINE_PLUGIN_VENDOR_DIRECTORY,
  OFFLINE_PLUGIN_WORKSPACES,
  assertPreparedOfflinePluginsRelease,
  offlinePluginArtifactResolution,
} from './offline-plugins-release-policy.mjs'
import { patchManifest, versionForCommit } from './prepare-offline-plugins-release.mjs'

const commit = 'a'.repeat(40)
const commits = Object.fromEntries(OFFLINE_PLUGIN_PACKAGES.map(name => [name, commit]))
const runtimePeers = { [OFFLINE_PLUGIN_PEER]: '4.2.0-alpha.3' }
const desktopVersion = versionForCommit('1.0.0', commit, runtimePeers)

function fixture(t, version = desktopVersion) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-offline-plugins-policy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (path, data) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof data === 'string' ? data : JSON.stringify(data))
  }
  const patch = (path, change) => {
    const data = JSON.parse(readFileSync(join(root, path), 'utf8'))
    change(data)
    write(path, data)
  }

  const plugins = {}
  const resolutions = {}
  for (const name of OFFLINE_PLUGIN_PACKAGES) {
    const artifact = `${name}-${version}.tgz`
    write(`${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/${artifact}`, `${name} prepared bytes`)
    plugins[name] = {
      repository: OFFLINE_PLUGIN_REPOSITORIES[name],
      commit,
      artifact,
      desktopVersion: version,
      sha256: createHash('sha256').update(readFileSync(join(root, OFFLINE_PLUGIN_VENDOR_DIRECTORY, artifact))).digest('hex'),
    }
    resolutions[name] = offlinePluginArtifactResolution(artifact)
  }
  write('package.json', { resolutions })

  for (const workspace of OFFLINE_PLUGIN_WORKSPACES) {
    const dependencies = { [OFFLINE_PLUGIN_PEER]: runtimePeers[OFFLINE_PLUGIN_PEER] }
    for (const name of OFFLINE_PLUGIN_PACKAGES) {
      dependencies[name] = `file:../${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/${plugins[name].artifact}`
    }
    write(`${workspace}/package.json`, { dependencies, dsh: { optionalBundles: [...OFFLINE_PLUGIN_PACKAGES] } })
    for (const name of OFFLINE_PLUGIN_PACKAGES) {
      write(`${workspace}/node_modules/${name}/package.json`, { version, peerDependencies: runtimePeers })
    }
  }
  write(`${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/provenance.json`, {
    description: 'Offline DSH plugins vendored into the desktop installation so they never need a download.',
    vendorDirectory: OFFLINE_PLUGIN_VENDOR_DIRECTORY,
    runtimePeers,
    plugins,
  })
  return { root, patch, plugins }
}

test('accepts the vendored release for all six plugins in Beta and Next', t => {
  const { root } = fixture(t)
  const provenance = assertPreparedOfflinePluginsRelease(root, commits)
  assert.equal(Object.keys(provenance.plugins).length, OFFLINE_PLUGIN_PACKAGES.length)
})

for (const sourceVersion of ['1.0.0', '0.8.3-zh.1', '1.0.0+build.1']) {
  test(`accepts an artifact version derived from source ${sourceVersion}`, t => {
    const generated = versionForCommit(sourceVersion, commit, runtimePeers)
    const { root } = fixture(t, generated)
    assert.equal(assertPreparedOfflinePluginsRelease(root, commits).plugins['dsh-session-manager'].desktopVersion, generated)
  })
}

test('rejects an artifact version stamped with a different commit', t => {
  const { root } = fixture(t, versionForCommit('1.0.0', 'b'.repeat(40), runtimePeers))
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /artifact version does not identify the selected commit/)
})

test('rejects provenance that omits one of the six plugins', t => {
  const { root, patch } = fixture(t)
  patch(`${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/provenance.json`, data => { delete data.plugins['dsh-archived-open'] })
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /dsh-archived-open has no provenance entry/)
})

test('rejects an unexpected repository source', t => {
  const { root, patch } = fixture(t)
  patch(`${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/provenance.json`, data => { data.plugins['dsh-session-manager'].repository = 'https://example.invalid/evil.git' })
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /comes from an unexpected repository/)
})

test('rejects an artifact path that escapes the vendor directory', t => {
  const { root, patch } = fixture(t)
  patch(`${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/provenance.json`, data => { data.plugins['dsh-toolcall-text-guard'].artifact = '../evil.tgz' })
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /has an invalid artifact path/)
})

test('rejects a root resolution pinned to a previous artifact', t => {
  const { root, patch } = fixture(t)
  patch('package.json', data => { data.resolutions['dsh-session-manager'] = offlinePluginArtifactResolution('old.tgz') })
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /root resolution references a different dsh-session-manager artifact/)
})

test('rejects a workspace pinning an older plugin artifact', t => {
  const { root, patch } = fixture(t)
  patch('dsh-desktop-next/package.json', data => { data.dependencies['dsh-finish-line'] = 'file:../vendor/offline-plugins/old.tgz' })
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /dsh-desktop-next references a different dsh-finish-line artifact/)
})

test('rejects a workspace that forgot to list an optional bundle', t => {
  const { root, patch } = fixture(t)
  patch('dsh-plugin-desktop-beta/package.json', data => {
    data.dsh.optionalBundles = data.dsh.optionalBundles.filter(name => name !== 'dsh-web-fetch-open')
  })
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /does not list dsh-web-fetch-open as an optional bundle/)
})

test('rejects stale installed code despite updated manifests and provenance', t => {
  const { root, patch } = fixture(t)
  patch('dsh-desktop-next/node_modules/dsh-session-manager/package.json', data => { data.version = '0.0.0-old' })
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /has an outdated installed dsh-session-manager package/)
})

test('requires rebuilding the peer stamp after a Desktop runtime update', t => {
  const { root, patch } = fixture(t)
  patch('dsh-desktop-next/package.json', data => { data.dependencies[OFFLINE_PLUGIN_PEER] = '4.2.0-alpha.4' })
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /runtime peers have changed/)
})

test('rejects corrupted or replaced vendor bytes', t => {
  const { root, plugins } = fixture(t)
  writeFileSync(join(root, OFFLINE_PLUGIN_VENDOR_DIRECTORY, plugins['dsh-finish-line'].artifact), 'replaced bytes')
  assert.throws(() => assertPreparedOfflinePluginsRelease(root, commits), /checksum mismatch/)
})

test('rejects invalid source versions and commit fingerprints', () => {
  assert.throws(() => versionForCommit('not-a-version', commit, runtimePeers), /Invalid offline plugin source version or commit/)
  assert.throws(() => versionForCommit('1.0.0', 'short', runtimePeers), /Invalid offline plugin source version or commit/)
})

test('patches a staged manifest version, cordis peer and strips prepare/pack hooks', t => {
  const stagedDir = join(fixture(t).root, 'staged')
  mkdirSync(stagedDir)
  writeFileSync(join(stagedDir, 'package.json'), JSON.stringify({
    name: 'dsh-session-manager',
    version: '0.7.13',
    scripts: {
      build: 'tsdown',
      prepare: 'node scripts/clean.ts',
      prepack: 'pnpm run build',
      postpack: 'echo done',
      prepublishOnly: 'pnpm run check:full',
    },
    peerDependencies: { '@deepseek-ai/schemastery': '^3.20.0' },
  }))
  assert.deepEqual(patchManifest(stagedDir, runtimePeers, desktopVersion), { sourceVersion: '0.7.13' })
  const patched = JSON.parse(readFileSync(join(stagedDir, 'package.json'), 'utf8'))
  assert.equal(patched.version, desktopVersion)
  assert.equal(patched.scripts.build, 'tsdown')
  assert.equal(patched.scripts.prepare, undefined)
  assert.equal(patched.scripts.prepack, undefined)
  assert.equal(patched.scripts.postpack, undefined)
  assert.equal(patched.scripts.prepublishOnly, undefined)
  assert.equal(patched.peerDependencies[OFFLINE_PLUGIN_PEER], runtimePeers[OFFLINE_PLUGIN_PEER])
  assert.equal(patched.peerDependencies['@deepseek-ai/schemastery'], '^3.20.0')
})

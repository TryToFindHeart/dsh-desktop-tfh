import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { NEXT_PACKAGE, NextProfiles, parseFeatures } from '../src/profiles.ts'
import { OFFLINE_PLUGIN_NAMES, OFFLINE_PLUGIN_PAGES, isOfflinePluginName, offlinePlugin } from '../src/offline-plugins.ts'

const roots: string[] = []
function profiles() { const home = mkdtempSync(join(tmpdir(), 'dsh-offline-plugins-')); roots.push(home); return new NextProfiles(home) }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const installation = JSON.parse(readFileSync(NEXT_PACKAGE, 'utf8')) as { dependencies?: Record<string, string>; dsh?: { optionalBundles?: string[] } }
const vendorDirectory = join(dirname(NEXT_PACKAGE), '..', 'vendor', 'offline-plugins')
const bundlesOf = (manager: NextProfiles) =>
  (JSON.parse(readFileSync(join(manager.directory('desktop'), 'package.json'), 'utf8')) as { dsh: { profile: { bundles: string[] } } }).dsh.profile.bundles

it('offers two setup pages of three bundled plugins each', () => {
  expect(OFFLINE_PLUGIN_PAGES).toHaveLength(2)
  expect(OFFLINE_PLUGIN_PAGES.map(page => page.plugins.length)).toEqual([3, 3])
  expect(OFFLINE_PLUGIN_NAMES).toHaveLength(6)
  expect(new Set(OFFLINE_PLUGIN_NAMES).size).toBe(6)
  for (const page of OFFLINE_PLUGIN_PAGES) {
    expect(page.id).toBeTruthy()
    expect(page.title.zh).toBeTruthy()
    expect(page.title.en).toBeTruthy()
    expect(page.description.zh).toBeTruthy()
    expect(page.description.en).toBeTruthy()
    for (const plugin of page.plugins) {
      expect(plugin.title.zh).toBeTruthy()
      expect(plugin.title.en).toBeTruthy()
      expect(plugin.description.zh).toBeTruthy()
      expect(plugin.description.en).toBeTruthy()
      expect(isOfflinePluginName(plugin.name)).toBe(true)
      expect(offlinePlugin(plugin.name)).toEqual(plugin)
    }
  }
})

it('leaves every bundled plugin switched off until the Profile asks for it', () => {
  const manager = profiles()
  manager.ensure('desktop')
  expect(manager.features('desktop')).toEqual({ remoteControl: false, market: false })
  expect(bundlesOf(manager).filter(bundle => OFFLINE_PLUGIN_NAMES.includes(bundle))).toEqual([])
})

it('records the chosen bundled plugins in the Profile manifest and reads them back', () => {
  const manager = profiles()
  manager.ensure('desktop')
  const chosen = ['dsh-session-manager', 'dsh-web-fetch-open']
  manager.setFeatures('desktop', { remoteControl: false, market: false, offlinePlugins: chosen })
  expect(manager.features('desktop')).toEqual({ remoteControl: false, market: false, offlinePlugins: chosen })
  expect(bundlesOf(manager)).toEqual(expect.arrayContaining(chosen))
  manager.setFeatures('desktop', { remoteControl: false, market: false })
  expect(manager.features('desktop')).toEqual({ remoteControl: false, market: false })
  expect(bundlesOf(manager).filter(bundle => OFFLINE_PLUGIN_NAMES.includes(bundle))).toEqual([])
})

it('rejects an unknown, repeated or malformed bundled-plugin selection', () => {
  expect(() => parseFeatures({ remoteControl: false, market: false, offlinePlugins: ['dsh-not-bundled'] })).toThrow()
  expect(() => parseFeatures({ remoteControl: false, market: false, offlinePlugins: ['dsh-session-manager', 'dsh-session-manager'] })).toThrow()
  expect(() => parseFeatures({ remoteControl: false, market: false, offlinePlugins: 'dsh-session-manager' })).toThrow()
  expect(() => parseFeatures({ remoteControl: false, market: false, offlinePlugins: [] })).not.toThrow()
})

it('ships every bundled plugin with the installation so enabling it never needs a download', () => {
  const dependencies = installation.dependencies ?? {}
  const optional = installation.dsh?.optionalBundles ?? []
  const provenance = JSON.parse(readFileSync(join(vendorDirectory, 'provenance.json'), 'utf8')) as { plugins: Record<string, { artifact: string; commit: string }> }
  for (const name of OFFLINE_PLUGIN_NAMES) {
    // The upstream client seam only treats a package as installation-bundled when the
    // manifest names it in both places, so the Profile never has to fetch it.
    expect(dependencies[name], name).toBeTruthy()
    expect(optional, name).toContain(name)
    expect(existsSync(join(vendorDirectory, provenance.plugins[name]!.artifact)), name).toBe(true)
    expect(existsSync(join(dirname(NEXT_PACKAGE), 'node_modules', name, 'package.json')), name).toBe(true)
  }
})

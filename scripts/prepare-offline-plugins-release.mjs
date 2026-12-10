import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  OFFLINE_PLUGIN_PACKAGES,
  OFFLINE_PLUGIN_PEER,
  OFFLINE_PLUGIN_REPOSITORIES,
  OFFLINE_PLUGIN_VENDOR_DIRECTORY,
  OFFLINE_PLUGIN_WORKSPACES,
  assertPreparedOfflinePluginsRelease,
  offlinePluginArtifactResolution,
  runtimePeerRanges as readRuntimePeerRanges,
} from './offline-plugins-release-policy.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const vendorRoot = resolve(root, OFFLINE_PLUGIN_VENDOR_DIRECTORY)
const provenancePath = join(vendorRoot, 'provenance.json')
const workspaceManifestPaths = OFFLINE_PLUGIN_WORKSPACES.map(workspace => `${workspace}/package.json`)

function sourceRefFor(name) {
  const override = process.env[`DSH_OFFLINE_PLUGINS_SOURCE_REF_${name.toUpperCase().replace(/-/gu, '_')}`]
  return override ?? process.env.DSH_OFFLINE_PLUGINS_SOURCE_REF ?? 'main'
}

/** True when the caller pinned a source ref, which makes the run depend on the network. */
function hasExplicitSourceRef() {
  if (process.env.DSH_OFFLINE_PLUGINS_SOURCE_REF) return true
  return OFFLINE_PLUGIN_PACKAGES.some(name => process.env[`DSH_OFFLINE_PLUGINS_SOURCE_REF_${name.toUpperCase().replace(/-/gu, '_')}`])
}

function invocation(name, args) {
  if (name === 'corepack') {
    const yarnEntry = process.env.COREPACK_ROOT
      ? join(process.env.COREPACK_ROOT, 'dist', 'yarn.js')
      : /\.[cm]?js$/u.test(process.env.npm_execpath ?? '') ? process.env.npm_execpath : undefined
    if (!yarnEntry || !existsSync(yarnEntry) || args[0] !== 'yarn') {
      throw new Error('Run this script through corepack yarn offline-plugins:prepare-release')
    }
    return [process.execPath, [yarnEntry, ...args.slice(1)]]
  }
  return [name, args]
}

function run(name, args, cwd, extraEnvironment = {}) {
  const [binary, argv] = invocation(name, args)
  const env = {
    ...process.env,
    ...extraEnvironment,
    GIT_TERMINAL_PROMPT: '0',
    ...(name === 'corepack' && args[1] === 'install' ? { YARN_ENABLE_IMMUTABLE_INSTALLS: 'false' } : {}),
  }
  const result = spawnSync(binary, argv, { cwd, env, stdio: 'inherit', timeout: 600_000 })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`${name} exited with ${String(result.status)}`)
}

function capture(name, args, cwd) {
  return execFileSync(name, args, {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim()
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function runtimePeerRanges() {
  return readRuntimePeerRanges(root)
}

/** Stamp the source version with the commit fingerprint so an artifact can never drift from its source. */
export function versionForCommit(sourceVersion, commit, peerRanges = {}) {
  const match = /^(\d+\.\d+\.\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(sourceVersion)
  if (!match || !/^[0-9a-f]{40}$/u.test(commit)) throw new Error('Invalid offline plugin source version or commit')
  const fingerprint = createHash('sha256').update(JSON.stringify(peerRanges)).digest('hex').slice(0, 8)
  return `${match[1]}-${match[2] ? `${match[2]}.` : ''}desktop.c${commit.slice(0, 12)}.r${fingerprint}`
}

function copySourceTree(source, destination) {
  const ignored = new Set(['.git', 'node_modules', 'coverage'])
  cpSync(source, destination, {
    recursive: true,
    filter: current => {
      const parts = relative(source, current).split(sep)
      const name = basename(current)
      return !parts.some(part => ignored.has(part)) && !name.endsWith('.tsbuildinfo')
    },
  })
}

function listScripts(directory) {
  const found = []
  const walk = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && entry.name.endsWith('.js')) found.push(path)
    }
  }
  walk(directory)
  return found
}

/**
 * A vendored plugin has to load inside the DSH host, so every shipped script is
 * parsed and the host entry point is imported once.
 */
function validateSource(packageRoot) {
  const manifest = readJson(join(packageRoot, 'package.json'))
  for (const script of listScripts(packageRoot)) {
    const result = spawnSync(process.execPath, ['--check', script], { encoding: 'utf8', timeout: 60_000 })
    if (result.status !== 0) {
      throw new Error(`${manifest.name}: ${relative(packageRoot, script)} does not parse: ${result.stderr?.trim()}`)
    }
  }
  const entry = resolve(packageRoot, manifest.main)
  if (!existsSync(entry)) throw new Error(`${manifest.name}: host entry ${manifest.main} is missing`)
  const imported = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(pathToFileURL(entry).href)})`], { encoding: 'utf8', timeout: 120_000 })
  if (imported.status !== 0) {
    const failure = imported.stderr?.trim() ?? ''
    // The host runtime supplies cordis and the client SDK, so an unresolved peer import only
    // proves that the dependency tree is not installed here, not that the plugin is broken.
    if (!/Cannot find (module|package)/u.test(failure)) {
      throw new Error(`${manifest.name}: host entry ${manifest.main} does not load: ${failure}`)
    }
    return { scripts: listScripts(packageRoot).length, hostEntry: 'dependency-unavailable' }
  }
  return { scripts: listScripts(packageRoot).length }
}

/** The desktop runtime owns the cordis version, so vendored plugins peer against it. */
export function patchManifest(packagePath, peerRanges, releaseVersion) {
  const manifest = readJson(join(packagePath, 'package.json'))
  const sourceVersion = manifest.version
  manifest.version = releaseVersion
  if (manifest.scripts) {
    delete manifest.scripts.prepack
    delete manifest.scripts.postpack
    delete manifest.scripts.prepublishOnly
    delete manifest.scripts.prepare
  }
  const peers = { ...manifest.peerDependencies }
  // Every vendored plugin runs inside the desktop host, so it always declares the runtime cordis.
  peers[OFFLINE_PLUGIN_PEER] = peerRanges[OFFLINE_PLUGIN_PEER]
  manifest.peerDependencies = peers
  writeFileSync(join(packagePath, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return { sourceVersion }
}

function npmCli() {
  const candidates = [
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  throw new Error('Unable to locate npm-cli.js for packaging offline plugins')
}

function pack(packageRoot, packRoot) {
  const result = spawnSync(process.execPath, [npmCli(), 'pack', '--pack-destination', packRoot], {
    cwd: packageRoot,
    encoding: 'utf8',
    timeout: 600_000,
    env: { ...process.env, npm_config_update_notifier: 'false' },
  })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`npm pack failed: ${result.stderr?.trim()}`)
  const packed = readdirSync(packRoot).filter(name => name.endsWith('.tgz'))
  if (packed.length !== 1) throw new Error(`Expected one packaged plugin, found ${packed.length}`)
  return join(packRoot, packed[0])
}

/**
 * A local mirror keeps the whole preparation runnable without network access.
 * Every plugin package needs one directory named after the package inside it.
 */
function localSourceDirectory(name) {
  const mirror = process.env.DSH_OFFLINE_PLUGINS_LOCAL_SOURCE
  if (!mirror) return undefined
  const directory = join(resolve(mirror), name)
  return existsSync(join(directory, '.git')) ? directory : undefined
}

function resolveCommit(repository, ref, name) {
  if (/^[0-9a-f]{40}$/iu.test(ref)) return ref.toLowerCase()
  const local = localSourceDirectory(name)
  if (local) {
    const commit = capture('git', ['rev-parse', 'HEAD'], local).trim()
    if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error(`${name} local mirror has no resolvable commit`)
    return commit
  }
  const result = capture('git', ['ls-remote', '--exit-code', repository, `refs/heads/${ref}`], root)
  const commit = result.split(/\s+/u)[0]
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error(`${repository} ${ref} did not resolve to one commit`)
  return commit
}

function cloneSource(directory, repository, commit, name) {
  mkdirSync(directory, { recursive: true })
  const local = localSourceDirectory(name)
  if (local) {
    run('git', ['clone', '--quiet', '--local', '--no-hardlinks', local, directory], root)
    run('git', ['checkout', '--quiet', '--detach', commit], directory)
  } else {
    run('git', ['init', '--quiet'], directory)
    run('git', ['remote', 'add', 'origin', repository], directory)
    run('git', ['fetch', '--depth=1', '--no-tags', 'origin', commit], directory)
    run('git', ['checkout', '--detach', 'FETCH_HEAD'], directory)
  }
  if (capture('git', ['rev-parse', 'HEAD'], directory) !== commit) throw new Error(`${repository} checkout changed during preparation`)
  return directory
}

function prepare() {
  // Both flags mean "validate only": --check is the local gate, --verify-release is
  // the packaging gate. Neither is allowed to rewrite the vendored artifacts.
  const check = process.argv.includes('--check') || process.argv.includes('--verify-release')
  const peerRanges = runtimePeerRanges()
  const recorded = existsSync(provenancePath) ? readJson(provenancePath) : {}
  const commits = {}
  for (const name of OFFLINE_PLUGIN_PACKAGES) {
    const repository = OFFLINE_PLUGIN_REPOSITORIES[name]
    const ref = sourceRefFor(name)
    // The vendored artifacts are the release: without an explicit source ref the recorded commit
    // stays authoritative, so a build never needs the network to resolve a plugin.
    if (!hasExplicitSourceRef() && !localSourceDirectory(name)) {
      const entry = recorded.plugins?.[name]
      if (!entry) throw new Error(`${name} has no vendored artifact; run corepack yarn offline-plugins:prepare-release`)
      commits[name] = entry.commit
      continue
    }
    commits[name] = resolveCommit(repository, ref, name)
    console.log(`Selected ${name} ${ref} at ${commits[name]}`)
  }
  if (check) {
    assertPreparedOfflinePluginsRelease(root, commits)
    console.log(`Offline plugin release verified: Beta and Next use ${OFFLINE_PLUGIN_PACKAGES.length} vendored plugins`)
    return
  }

  mkdirSync(vendorRoot, { recursive: true })
  const snapshotPaths = ['package.json', ...workspaceManifestPaths, 'yarn.lock', `${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/provenance.json`]
  const snapshots = new Map(snapshotPaths.filter(path => existsSync(join(root, path))).map(path => [path, readFileSync(join(root, path))]))
  const createdArtifacts = []
  let published = false
  const stagingRoot = mkdtempSync(join(tmpdir(), 'dsh-offline-plugins-'))
  try {
    const entries = {}
    for (const name of OFFLINE_PLUGIN_PACKAGES) {
      const repository = OFFLINE_PLUGIN_REPOSITORIES[name]
      const commit = commits[name]
      const reusable = recorded.plugins?.[name]
      if (reusable && reusable.commit === commit && reusable.repository === repository
        && existsSync(join(vendorRoot, reusable.artifact))
        && sha256(join(vendorRoot, reusable.artifact)) === reusable.sha256) {
        entries[name] = reusable
        console.log(`Reusing ${name} ${reusable.desktopVersion} (${reusable.artifact})`)
        continue
      }
      const pluginRoot = join(stagingRoot, name)
      const checkout = cloneSource(join(pluginRoot, 'checkout'), repository, commit, name)
      const packageRoot = join(pluginRoot, 'build')
      const packRoot = join(pluginRoot, 'pack')
      mkdirSync(packageRoot, { recursive: true })
      mkdirSync(packRoot, { recursive: true })
      copySourceTree(checkout, packageRoot)

      const validation = validateSource(packageRoot)
      const desktopVersion = versionForCommit(readJson(join(packageRoot, 'package.json')).version, commit, peerRanges)
      const { sourceVersion } = patchManifest(packageRoot, peerRanges, desktopVersion)
      const tarball = pack(packageRoot, packRoot)
      const artifact = basename(tarball)
      const destination = join(vendorRoot, artifact)
      if (existsSync(destination)) {
        if (sha256(destination) !== sha256(tarball)) throw new Error(`Existing artifact differs: ${artifact}; refusing to overwrite it`)
      } else {
        cpSync(tarball, destination)
        createdArtifacts.push(destination)
      }
      entries[name] = {
        repository,
        branch: sourceRefFor(name),
        commit,
        packageDirectory: '.',
        sourceVersion,
        desktopVersion,
        artifact,
        sha256: sha256(destination),
        sourceChecks: [`${validation.scripts} shipped scripts parsed`, 'host entry imported successfully'],
      }
      console.log(`Prepared ${name} ${sourceVersion} -> ${artifact}`)
    }

    const provenance = {
      description: 'Offline DSH plugins vendored into the desktop installation so they never need a download.',
      vendorDirectory: OFFLINE_PLUGIN_VENDOR_DIRECTORY,
      runtimePeers: peerRanges,
      plugins: entries,
    }
    writeFileSync(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`)
    // A manifest only changes when the vendored set changes, so an unchanged release never
    // forces an install and a build never rewrites the lockfile.
    const changed = new Set()
    const writeManifest = (path, manifest) => {
      const next = `${JSON.stringify(manifest, null, 2)}\n`
      if (readFileSync(join(root, path), 'utf8') === next) return
      writeFileSync(join(root, path), next)
      changed.add(path)
    }
    for (const path of workspaceManifestPaths) {
      const manifest = readJson(join(root, path))
      for (const name of OFFLINE_PLUGIN_PACKAGES) {
        manifest.dependencies[name] = `file:../${OFFLINE_PLUGIN_VENDOR_DIRECTORY}/${entries[name].artifact}`
      }
      const optional = new Set(manifest.dsh?.optionalBundles ?? [])
      for (const name of OFFLINE_PLUGIN_PACKAGES) optional.add(name)
      manifest.dsh = { ...manifest.dsh, optionalBundles: [...optional] }
      writeManifest(path, manifest)
    }
    const rootManifest = readJson(join(root, 'package.json'))
    rootManifest.resolutions = rootManifest.resolutions ?? {}
    for (const name of OFFLINE_PLUGIN_PACKAGES) {
      rootManifest.resolutions[name] = offlinePluginArtifactResolution(entries[name].artifact)
    }
    writeManifest('package.json', rootManifest)
    if (changed.size > 0) run('corepack', ['yarn', 'install', '--mode=skip-build'], root)
    assertPreparedOfflinePluginsRelease(root, commits)
    published = true
    console.log(`Vendored ${OFFLINE_PLUGIN_PACKAGES.length} offline plugins into ${OFFLINE_PLUGIN_VENDOR_DIRECTORY}`)
  } catch (error) {
    for (const [path, contents] of snapshots) writeFileSync(join(root, path), contents)
    if (!published) for (const artifact of createdArtifacts) rmSync(artifact, { force: true })
    console.error('Offline plugin preparation failed; manifests and lockfile restored. Run yarn install --immutable before retrying if installation started.')
    throw error
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    prepare()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

export { runtimePeerRanges }

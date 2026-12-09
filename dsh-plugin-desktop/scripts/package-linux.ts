/** Build an unsigned Linux AppImage and Debian package for the host CPU on a native Linux host. */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { create as createTar } from 'tar'
import { prepareFsExtForElectron } from './prepare-fs-ext.ts'
import { electronBuilderEnvironment } from './electron-builder-environment.ts'
import { prepareDesktopInterpreters, verifyPreparedDesktopRuntime } from './prepare-runtime.ts'

const LINUX_SIGNING_KEYS = [
  'CSC_IDENTITY_AUTO_DISCOVERY',
  'CSC_KEY_PASSWORD',
  'CSC_LINK',
  'CSC_NAME',
] as const

const LINUX_COMPRESSION_LEVELS = new Set(['store', 'normal', 'maximum'])

/**
 * Read an optional electron-builder compression override for unsigned CI
 * artifacts. Single-threaded xz compression dominates the Linux job while the
 * CI artifacts are never published, so CI may select `store`; release builds
 * leave the variable unset and keep the default compression.
 * @param environment - Environment of the packaging process.
 * @returns The override, or `undefined` to keep the package configuration.
 */
export function linuxCompressionOverride(
  environment: NodeJS.ProcessEnv,
): string | undefined {
  const value = environment.DSH_LINUX_PACKAGE_COMPRESSION
  if (value === undefined || value === '') return undefined
  if (!LINUX_COMPRESSION_LEVELS.has(value)) {
    throw new Error(
      `DSH_LINUX_PACKAGE_COMPRESSION must be store, normal, or maximum; received ${JSON.stringify(value)}`,
    )
  }
  return value
}

/** Directory electron-builder unpacks one Linux application into below its output directory. */
export function linuxUnpackedDirectory(architecture: string): string {
  return architecture === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked'
}

/** Executable name electron-builder writes inside the unpacked Linux application directory. */
export const LINUX_APPLICATION_EXECUTABLE = 'dsh-desktop-beta'

/** Electron Builder Linux target an edition can build. */
export type LinuxPackageTarget = 'AppImage' | 'deb'

/**
 * Archive the unpacked Linux application directory into a portable `<name>.tar.gz`, so a user can
 * extract it anywhere and run the executable without installing the Debian package.
 * @param options - Packaging root, product version and host architecture to archive.
 * @returns The absolute path of the written archive.
 */
export async function packageLinuxPortable({
  desktopRoot,
  version,
  architecture,
}: {
  readonly desktopRoot: string
  readonly version: string
  readonly architecture: string
}): Promise<string> {
  const distDir = join(desktopRoot, 'dist')
  const directory = linuxUnpackedDirectory(architecture)
  const archiveName = `SystemYuan-${version}-${architecture}-portable.tar.gz`
  const archivePath = join(distDir, archiveName)
  await createTar(
    {
      gzip: true,
      cwd: distDir,
      file: archivePath,
      portable: true,
      // Keep the top-level application directory so extracting creates it rather than splattering
      // the tree into the current working directory.
      noDirRecurse: false,
    },
    [directory],
  )
  return archivePath
}


/** Injectable native Linux packaging boundary used by focused tests. */
export interface LinuxPackageOptions {
  /** Environment inherited by the packaging command. */
  readonly env: NodeJS.ProcessEnv
  /** Platform executing the package build. */
  readonly platform: NodeJS.Platform
  /** Node architecture executing the package build. */
  readonly arch: string
  /** CPUs the edition can package; Stable carries an x64 payload only and keeps the x64 default. */
  readonly supportedArchs?: readonly string[]
  /** Node version executing the package build. */
  readonly nodeVersion: string
  /** Repository root containing the Yarn workspace. */
  readonly workspaceRoot: string
  /** Desktop package root containing electron-builder configuration. */
  readonly desktopRoot: string
  /** Absolute electron-builder CLI module. */
  readonly builderCli: string
  /** Package targets to build; the AppImage and the Debian package by default. */
  readonly targets?: readonly LinuxPackageTarget[]
  /** Prepare platform-specific native runtime dependencies before packaging. */
  readonly prepareRuntime: () => void
  /** Absolute packaged-artifact verification script. */
  readonly verifier: string
  /** Writes the portable `<name>.tar.gz` from the unpacked application directory; omitted to skip it. */
  readonly packagePortable?: (options: { readonly desktopRoot: string; readonly version: string; readonly architecture: string }) => Promise<string>
  /** Node executable used to run package-local scripts. */
  readonly nodeExecutable: string
  /** Execute one packaging command. */
  readonly run: (
    command: string,
    args: readonly string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
  ) => void
  /** Report non-secret packaging progress. */
  readonly log: (message: string) => void
}

/**
 * Remove all certificate discovery and secret variables from an unsigned build.
 * @param environment - Environment that may contain Linux signing configuration.
 * @returns A copy suitable for checks and unsigned packaging.
 */
export function withoutLinuxSigningSecrets(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const sanitized = { ...environment }
  const signingKeys = new Set<string>(LINUX_SIGNING_KEYS)
  for (const key of Object.keys(sanitized)) {
    if (signingKeys.has(key.toUpperCase())) delete sanitized[key]
  }
  return sanitized
}

function run(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): void {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with ${String(result.status)}`)
  }
}

/** Create the native packaging options for a verifier entry point. */
export function createLinuxPackageOptions(verifier = './verify-linux-artifacts.ts'): LinuxPackageOptions {
  const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const workspaceRoot = resolve(desktopRoot, '..')
  const require = createRequire(import.meta.url)
  return {
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    workspaceRoot,
    desktopRoot,
    builderCli: require.resolve('electron-builder/cli.js'),
    prepareRuntime: () => {
      prepareFsExtForElectron({ platform: 'linux', arch: 'x64', desktopRoot })
      verifyPreparedDesktopRuntime(desktopRoot, 'linux')
    },
    verifier: fileURLToPath(new URL(verifier, import.meta.url)),
    nodeExecutable: process.execPath,
    run,
    log: message => console.log(message),
  }
}

/** Run the shared host and Node release gates before packaging. */
function assertLinuxPackageHost(options: LinuxPackageOptions): void {
  if (options.platform !== 'linux') {
    throw new Error('Linux artifacts must be built on a native Linux host')
  }
  const supportedArchs = options.supportedArchs ?? ['x64']
  if (!supportedArchs.includes(options.arch)) {
    throw new Error(`Linux artifacts require ${supportedArchs.join(' or ')} Node; received ${options.arch}`)
  }
  const versionMatch = /^(\d+)\.(\d+)\./u.exec(options.nodeVersion)
  const major = Number(versionMatch?.[1])
  const minor = Number(versionMatch?.[2])
  if (!((major === 22 && minor >= 19) || major === 24)) {
    throw new Error(
      `Linux artifacts require Node 22.19+ or Node 24.x with bundled Corepack; received ${options.nodeVersion}`,
    )
  }
}

/** Run the gates and package the unsigned Linux AppImage and Debian package for the host CPU. */
export async function packageLinuxArtifacts(
  options: LinuxPackageOptions = createLinuxPackageOptions(),
): Promise<void> {
  assertLinuxPackageHost(options)
  const compression = linuxCompressionOverride(options.env)
  const targets = options.targets ?? ['AppImage', 'deb']
  if (targets.length === 0) throw new Error('Linux packaging needs at least one target')

  const cleanEnvironment = withoutLinuxSigningSecrets(options.env)
  const artifacts = targets.map(target => target === 'deb' ? 'Debian package' : target).join(' and ')
  options.log(`Building unsigned Linux ${options.arch} ${artifacts}; signing is a separate release step.`)
  if (compression !== undefined) {
    options.log(`Packaging the Linux artifacts with ${compression} compression.`)
  }
  if (options.env.DSH_PACKAGE_CHECK_ALREADY_RAN !== '1') {
    options.run(
      'corepack',
      ['yarn', 'workspace', 'dsh-plugin-desktop', 'check:linux-package'],
      options.workspaceRoot,
      cleanEnvironment,
    )
  } else {
    options.log('Skipping the Linux package preflight; the package gate already passed.')
  }
  options.prepareRuntime()
  options.run(
    options.nodeExecutable,
    [
      options.builderCli,
      '--linux',
      ...targets,
      `--${options.arch}`,
      '--publish',
      'never',
      '--config.npmRebuild=false',
      '--config.electronFuses.onlyLoadAppFromAsar=false',
      ...(compression === undefined ? [] : [`--config.compression=${compression}`]),
      ...(compression === 'store' && targets.includes('deb') ? ['--config.deb.compression=gz'] : []),
    ],
    options.desktopRoot,
    electronBuilderEnvironment({
      ...cleanEnvironment,
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    }),
  )
  options.run(
    options.nodeExecutable,
    [options.verifier],
    options.desktopRoot,
    cleanEnvironment,
  )
  // `DSH_LINUX_PORTABLE` adds the portable archive beside the installers. It follows the unpacked
  // directory electron-builder just wrote, so it is produced after verification, never instead of it.
  if (options.packagePortable) {
    const version = (JSON.parse(readFileSync(join(options.desktopRoot, 'package.json'), 'utf8')) as { version: string }).version
    const archive = await options.packagePortable({
      desktopRoot: options.desktopRoot,
      version: options.env.DSH_BETA_BUILD_VERSION ?? version,
      architecture: options.arch,
    })
    options.log(`Wrote portable Linux archive ${archive}`)
  }
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  try {
    await prepareDesktopInterpreters({ desktopRoot: resolve(dirname(fileURLToPath(import.meta.url)), '..') })
    await packageLinuxArtifacts()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

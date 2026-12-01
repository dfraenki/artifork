/**
 * Resolve the public SDK launch configuration to one artifork subprocess.
 * @module @artifork/sdk-client/launch
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { HarnessClientOptions } from './types.ts'

/** Default bound for a profile to answer the SDK initialize handshake. */
export const DEFAULT_INITIALIZE_TIMEOUT_MS = 10_000

/** Internal generic process launch used by the transport and fake-runtime tests. */
export interface RuntimeProcessOptions {
  command: string
  args: string[]
  cwd?: string
  /** Materialize the complete child environment when the client starts its subprocess. */
  environment: () => NodeJS.ProcessEnv
  description: string
  initializeTimeoutMs: number
  requestTimeoutMs?: number
  shutdownTimeoutMs?: number
  disposeEofGraceMs?: number
  disposeGraceMs?: number
}

/** Node argv plus internal profile patches required by one resolved artifork entry. */
export interface ArtiforkNodeLaunch {
  /** Arguments before the profile selector. */
  nodeArgs: string[]
  /** Internal patches applied below caller-supplied patches. */
  patches: string[]
  /** Environment values required by the resolved entry mode. */
  environment: NodeJS.ProcessEnv
}

interface PackageManifest {
  version?: unknown
  bin?: unknown
}

/** Read a package manifest from one resolved package.json URL. */
function manifest(url: string): PackageManifest {
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8')) as PackageManifest
}

/**
 * Resolve and version-check a artifork executable from package manifests.
 * @param artiforkManifestUrl - resolved URL of the artifork package manifest.
 * @param clientManifestUrl - resolved URL of the SDK client manifest.
 * @returns the absolute artifork executable path.
 */
export function resolveArtiforkBinFromManifests(artiforkManifestUrl: string, clientManifestUrl: string): string {
  const artiforkManifest = manifest(artiforkManifestUrl)
  const clientManifest = manifest(clientManifestUrl)
  if (typeof artiforkManifest.version !== 'string' || artiforkManifest.version !== clientManifest.version) {
    throw new Error(`artifork SDK client ${String(clientManifest.version)} requires the same artifork version, got ${String(artiforkManifest.version)}`)
  }
  const bin = typeof artiforkManifest.bin === 'object' && artiforkManifest.bin !== null
    ? (artiforkManifest.bin as Record<string, unknown>).artifork
    : artiforkManifest.bin
  if (typeof bin !== 'string' || bin === '') throw new Error('@artifork/cli declares no artifork executable')
  return resolve(dirname(fileURLToPath(artiforkManifestUrl)), bin)
}

/**
 * Resolve and version-check the built artifork executable installed with this SDK.
 * @returns the absolute built executable path, whether or not it exists in a source checkout.
 */
export function installedArtiforkBin(): string {
  return resolveArtiforkBinFromManifests(
    import.meta.resolve('@artifork/cli/package.json'),
    new URL('../package.json', import.meta.url).href,
  )
}

/**
 * Resolve the Node launch for one same-version artifork package.
 * @param artiforkManifestUrl - resolved URL of the artifork package manifest.
 * @param clientManifestUrl - resolved URL of the SDK client manifest.
 * @param sourceLoaderUrl - optional absolute tsx loader URL for deterministic tests.
 * @returns built output, or the source entry plus its compatibility patch and tsx environment.
 */
export function resolveArtiforkNodeLaunchFromManifests(
  artiforkManifestUrl: string,
  clientManifestUrl: string,
  sourceLoaderUrl?: string,
): ArtiforkNodeLaunch {
  const bin = resolveArtiforkBinFromManifests(artiforkManifestUrl, clientManifestUrl)
  if (existsSync(bin)) return { nodeArgs: [bin], patches: [], environment: {} }

  const packageDir = dirname(fileURLToPath(artiforkManifestUrl))
  const sourceBin = resolve(packageDir, 'src/bin.ts')
  const sourcePatch = resolve(packageDir, 'src/sdk-source.cordis.patch.yml')
  const sourceTsconfig = resolve(packageDir, 'tsconfig.json')
  if (!existsSync(sourceBin) || !existsSync(sourcePatch) || !existsSync(sourceTsconfig)) {
    throw new Error(
      `@artifork/cli is missing its built executable ${bin} and complete source launch files ${sourceBin}, ${sourcePatch}, ${sourceTsconfig}`,
    )
  }
  const loader = sourceLoaderUrl ?? import.meta.resolve('tsx/esm')
  return {
    nodeArgs: ['--import', loader, sourceBin],
    patches: [sourcePatch],
    environment: { TSX_TSCONFIG_PATH: sourceTsconfig },
  }
}

/**
 * Resolve the installed artifork package to a built or source Node launch.
 * @returns the launch descriptor for the current checkout or installed package.
 */
function installedArtiforkNodeLaunch(): ArtiforkNodeLaunch {
  return resolveArtiforkNodeLaunchFromManifests(
    import.meta.resolve('@artifork/cli/package.json'),
    new URL('../package.json', import.meta.url).href,
  )
}

/**
 * Resolve caller-relative filesystem inputs and construct canonical artifork argv.
 * @param options - public SDK launch options.
 * @param callerCwd - parent-process directory used for lexical resolution.
 * @returns one generic subprocess spec for the JSON-RPC transport.
 */
export function resolveArtiforkLaunch(
  options: HarnessClientOptions = {},
  callerCwd: string = process.cwd(),
): RuntimeProcessOptions {
  const profile = options.profile ?? 'sdk'
  const artiforkLaunch = options.artiforkBin === undefined
    ? installedArtiforkNodeLaunch()
    : { nodeArgs: [resolve(callerCwd, options.artiforkBin)], patches: [], environment: {} }
  const patches = [
    ...artiforkLaunch.patches,
    ...(options.patches ?? []).map(path => resolve(callerCwd, path)),
  ]
  const artiforkHome = options.artiforkHome === undefined ? undefined : resolve(callerCwd, options.artiforkHome)
  return {
    command: process.execPath,
    args: [...artiforkLaunch.nodeArgs, '--profile', profile, ...patches.flatMap(path => ['--patch', path])],
    ...options.processCwd === undefined ? {} : { cwd: resolve(callerCwd, options.processCwd) },
    environment: () => ({
      ...(options.env ?? process.env),
      ...artiforkLaunch.environment,
      ...artiforkHome === undefined ? {} : { ARTIFORK_HOME: artiforkHome },
    }),
    description: `artifork profile ${JSON.stringify(profile)}`,
    initializeTimeoutMs: options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS,
    ...options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs },
    ...options.shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs: options.shutdownTimeoutMs },
    ...options.disposeEofGraceMs === undefined ? {} : { disposeEofGraceMs: options.disposeEofGraceMs },
    ...options.disposeGraceMs === undefined ? {} : { disposeGraceMs: options.disposeGraceMs },
  }
}

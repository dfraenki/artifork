/**
 * Public package manifest and plugin display types, plus the one runtime
 * reader every bundle consumer shares.
 * @module @artifork/package-manifest
 */

import type { ArtiforkBundleManifest, ArtiforkManifest } from './types.ts'

export type {
  ArtiforkBundleManifest,
  ArtiforkClientManifest,
  ArtiforkEnginesManifest,
  ArtiforkManifest,
  ArtiforkPackageManifest,
  ArtiforkProfileManifest,
  LocalizedText,
  PluginLocalizedMeta,
} from './types.ts'

/** The manifest slice the bundle declaration is read from, as every caller's parsed package.json provides it. */
export interface BundleDeclarationSource {
  /** ARTIFORK author declarations. */
  readonly artifork?: ArtiforkManifest
  /** Upstream DeepSeek Harness author declarations, the accepted alias. */
  readonly dsh?: ArtiforkManifest
}

/**
 * The bundle declaration a manifest carries: its own `artifork.bundle`, else
 * the upstream DeepSeek Harness `dsh.bundle` alias, so ecosystem bundles
 * written for the upstream runtime load unchanged. Undefined when the package
 * declares no bundle in either form.
 */
export function bundleDeclarationOf(manifest: BundleDeclarationSource): ArtiforkBundleManifest | undefined {
  return manifest.artifork?.bundle ?? manifest.dsh?.bundle
}

/** Filesystem ownership for the Electron-managed desktop installation. */

import { join } from 'node:path'
import { resolveArtiforkHome } from '@artifork/home-paths'

/** Stable desktop installation paths under the shared Harness home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/**
 * Resolve every Electron-owned path without changing the shared data roots.
 * @param artiforkHome - Harness home shared with npm-installed artifork.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(artiforkHome: string = resolveArtiforkHome()): DesktopPaths {
  return {
    profile: join(artiforkHome, 'profiles', 'desktop'),
    lock: join(artiforkHome, 'profiles', 'desktop', 'lock'),
  }
}

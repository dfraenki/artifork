/** The bundle package names the artifork installation selects, offers, installs on demand, or retires. */

/** Installation-owned defaults used when a shipped profile is first opened. */
export interface ProfileTemplate {
  /** Ordered bundle layer list. */
  bundles: readonly string[]
}

/** The shipped profile templates auto-initialized on first use, by name. */
export const PROFILE_TEMPLATES: Record<string, ProfileTemplate> = {
  acp: {
    bundles: ['@artifork/base', '@artifork/acp-app'],
  },
  web: {
    bundles: ['@artifork/base', '@artifork/web-app'],
  },
  headless: {
    bundles: ['@artifork/base', '@artifork/headless'],
  },
  sdk: {
    bundles: ['@artifork/base', '@artifork/sdk-app'],
  },
  'sdk-minimal': {
    bundles: ['@artifork/sdk-minimal'],
  },
}

/**
 * Installation-owned bundle tuples that an earlier release wrote into a shipped profile; app-boot replaces an exact
 * match with the {@link PROFILE_TEMPLATES} entry of the same name and leaves every other list untouched.
 */
export const INSTALLATION_OWNED_PROFILE_TUPLES: Readonly<Record<string, readonly string[]>> = {
  headless: ['@artifork/base', '@artifork/web-app', '@artifork/headless'],
}

/** Bundles an earlier release shipped and the installation no longer carries; app-boot removes them from profiles. */
export const RETIRED_BUNDLES: ReadonlySet<string> = new Set([
  // The Web composition mounts Schedule itself
  // ([upgrade guide](../../../../docs/upgrade-guide/v0.2.0-rc.2/schedule-bundle-retired/guide.md)).
  '@artifork/experimental-schedule-bundle',
])

/** The bundle list a `artifork plugin` init uses for a name with no shipped template. */
export const DEFAULT_PROFILE_BUNDLES: readonly string[] = ['@artifork/base']

/**
 * The bundles the artifork installation ships for a person to switch on: each a
 * runtime dependency of the installation that declares `artifork.bundle.patch`,
 * an `icon`, and `./locale/*.json` display metadata, selected by no shipped
 * template, and offered switched off by the plugin manager except persistent
 * terminals, which have no page switch
 * ([rationale](../../../../.agents/notes/implemented/process/2026-09-15-shipped-optional-bundles.md),
 * [admission](../../../../.agents/notes/implemented/architecture/2026-09-21-experimental-capabilities-as-optional-bundles.md)).
 */
export const OPTIONAL_BUNDLES: readonly string[] = [
  '@artifork/personalized-recommendations',
  '@artifork/experimental-session-search',
  '@artifork/experimental-ralph-bundle',
  '@artifork/experimental-terminal-bundle',
  '@artifork/experimental-badge-skill-bundle',
  '@artifork/experimental-session-titles-bundle',
  '@artifork/experimental-agent-team-profile',
  '@artifork/experimental-voice-input-bundle',
  '@artifork/experimental-cot-translation-bundle',
  '@artifork/experimental-auto-review',
  '@artifork/experimental-inspector-profile',
  '@artifork/experimental-liveshare',
  '@artifork/experimental-plugin-market-bundle',
  '@artifork/experimental-tool-worktree',
  '@artifork/experimental-forge-bundle',
  '@artifork/experimental-factory-bundle',
]

/** Public ARTIFORK release members available through the ordinary on-demand bundle installer. */
export const ON_DEMAND_BUNDLES: readonly string[] = [
  '@artifork/subagent-claude-code',
  '@artifork/subagent-codex',
  '@artifork/cua-bundle',
]

/** The package names the plugin manager protects, hides, orders, or marks experimental. */

/**
 * Plugin packages the plugin manager refuses to disable or remove, because management itself needs them; a bundle that
 * contains one is read-only as well. Removing a name drops only this `management-required` refusal; the manager's own
 * entry, installation-carried bundles, and unaddressable rows stay protected by their own rules.
 */
export const PROTECTED_PLUGINS: ReadonlySet<string> = new Set([
  '@artifork/plugin-manager', '@artifork/cordis-plugin-loader',
  '@artifork/cordis-plugin-include', '@artifork/api-gateway',
  '@artifork/host-webserver', '@artifork/client-modules',
  '@artifork/client-ui-settings-plugin-inventory', '@artifork/client-ui-plugin-manager',
  '@artifork/host-plugin-inventory', '@artifork/typert-registry',
  '@artifork/api-remotes', '@artifork/api-remote-access',
  '@artifork/cordis-plugin-timer', '@artifork/client-connection',
  '@artifork/host-frontend-static', '@artifork/tools',
  '@artifork/hmr',
])

/**
 * Built-in profile bundles and persistent terminals, which have no plugin manager page.
 * Their Host availability and activation stay intact.
 */
export const HIDDEN_BUNDLES: ReadonlySet<string> = new Set([
  '@artifork/base',
  '@artifork/web-app',
  '@artifork/headless',
  '@artifork/sdk-app',
  '@artifork/acp-app',
  '@artifork/sdk-minimal',
  '@artifork/experimental-terminal-bundle',
])

/**
 * The optional bundles the plugin manager's main and More lists rank first, in this order. {@link MORE_BUNDLES}, not
 * this list, decides whether a bundle appears on the main list.
 */
export const EXTENSION_BUNDLES: readonly string[] = [
  '@artifork/experimental-agent-team-profile',
  '@artifork/experimental-voice-input-bundle',
  '@artifork/experimental-plugin-market-bundle',
  '@artifork/experimental-auto-review',
]

/**
 * The optional bundles the plugin manager's main list leaves out until the profile enables them; its More list,
 * which includes every eligible bundle, ranks them last in this order.
 */
export const MORE_BUNDLES: readonly string[] = [
  '@artifork/personalized-recommendations',
  '@artifork/experimental-inspector-profile',
  '@artifork/cua-bundle',
  '@artifork/experimental-tool-worktree',
  '@artifork/experimental-cot-translation-bundle',
  '@artifork/experimental-session-search',
  '@artifork/experimental-session-titles-bundle',
  '@artifork/experimental-badge-skill-bundle',
  '@artifork/experimental-ralph-bundle',
  '@artifork/subagent-codex',
  '@artifork/subagent-claude-code',
]

/** Official bundles the plugin manager marks with the Experimental badge. */
export const EXPERIMENTAL_BUNDLES: ReadonlySet<string> = new Set([
  '@artifork/personalized-recommendations',
  '@artifork/cua-bundle',
  '@artifork/experimental-agent-team-profile',
  '@artifork/experimental-voice-input-bundle',
  '@artifork/experimental-auto-review',
  '@artifork/experimental-inspector-profile',
  '@artifork/experimental-forge-bundle',
  '@artifork/experimental-tool-worktree',
  '@artifork/experimental-cot-translation-bundle',
  '@artifork/experimental-session-search',
  '@artifork/experimental-session-titles-bundle',
  '@artifork/experimental-badge-skill-bundle',
  '@artifork/experimental-ralph-bundle',
  '@artifork/experimental-plugin-market-bundle',
  '@artifork/experimental-liveshare',
])

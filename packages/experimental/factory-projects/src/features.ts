/**
 * The surface's optional features, individually switchable from configuration:
 * everything layered on the minimal two-level interface — health probing,
 * litters, skill backflow, budget, the adversarial challenge, the repair
 * alert, and desktop notifications — can be turned off without touching code,
 * so the base structure stays reachable at any time.
 * @module @artifork/experimental-factory-projects/features
 */

/** The switchable surface features and their resolved state. */
export interface Features {
  /** Probe each tool's reserved preview port to derive its health. */
  readonly healthProbe: boolean
  /** The wake-the-maker repair alert for a down preview. */
  readonly wakeMaker: boolean
  /** The adversarial challenge button in the mission bar. */
  readonly challenge: boolean
  /** Birth budget fields, mission-bar budget state, and one-click enforcement. */
  readonly budget: boolean
  /** Same-goal litters: the birth field and the sibling standings. */
  readonly litters: boolean
  /** Skill backflow: pending proposals, the distill button, and skills visibility. */
  readonly skillBackflow: boolean
  /** Desktop notifications for unread relay traffic. */
  readonly notifications: boolean
}

/** Configuration overrides: every unset feature falls back to enabled. */
export type FeatureOverrides = { readonly [K in keyof Features]?: boolean | undefined }

/** Every feature enabled: the surface's default state. */
export const DEFAULT_FEATURES: Features = {
  healthProbe: true,
  wakeMaker: true,
  challenge: true,
  budget: true,
  litters: true,
  skillBackflow: true,
  notifications: true,
}

/** Resolve the effective features from optional configuration overrides. */
export function resolveFeatures(overrides?: FeatureOverrides): Features {
  return {
    healthProbe: overrides?.healthProbe ?? true,
    wakeMaker: overrides?.wakeMaker ?? true,
    challenge: overrides?.challenge ?? true,
    budget: overrides?.budget ?? true,
    litters: overrides?.litters ?? true,
    skillBackflow: overrides?.skillBackflow ?? true,
    notifications: overrides?.notifications ?? true,
  }
}

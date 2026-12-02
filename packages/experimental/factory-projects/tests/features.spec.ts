import { describe, expect, it } from 'vitest'
import { DEFAULT_FEATURES, resolveFeatures } from '../src/features.ts'

describe('resolveFeatures', () => {
  it('enables every feature by default', () => {
    expect(resolveFeatures()).toEqual(DEFAULT_FEATURES)
    for (const enabled of Object.values(resolveFeatures())) expect(enabled).toBe(true)
  })

  it('resolves each override and keeps the rest enabled', () => {
    const features = resolveFeatures({ healthProbe: false, budget: false })
    expect(features.healthProbe).toBe(false)
    expect(features.budget).toBe(false)
    expect(features.wakeMaker).toBe(true)
    expect(features.challenge).toBe(true)
    expect(features.litters).toBe(true)
    expect(features.skillBackflow).toBe(true)
    expect(features.notifications).toBe(true)
  })

  it('resolves an all-off configuration', () => {
    const features = resolveFeatures({
      healthProbe: false, wakeMaker: false, challenge: false, budget: false, litters: false, skillBackflow: false, notifications: false,
    })
    for (const enabled of Object.values(features)) expect(enabled).toBe(false)
  })
})

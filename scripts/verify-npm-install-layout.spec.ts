import { describe, expect, it } from 'vitest'
import type { NpmPackageLock, RegistryIndex } from './benchmark-npm-resolution.ts'
import {
  assertDualArtiforkInstallLayout,
  assertResolutionWorkBudget,
  buildDualArtiforkRegistry,
  MAX_RESOLUTION_WORK_UNITS,
} from './verify-npm-install-layout.ts'

function validLayout(): NpmPackageLock {
  return {
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { '@artifork/cli': '0.2.0', 'artifork-previous': 'npm:@artifork/cli@0.1.0' } },
      'node_modules/@artifork/cordis': { version: '4.0.1' },
      'node_modules/@artifork/cli': {
        version: '0.2.0',
        dependencies: { '@artifork/child': '^0.2.0' },
        peerDependencies: { '@artifork/cordis': '^4.0.1' },
      },
      'node_modules/@artifork/child': {
        version: '0.2.0',
        dependencies: { '@artifork/leaf': '^0.2.0' },
      },
      'node_modules/@artifork/leaf': { version: '0.2.0' },
      'node_modules/artifork-previous': {
        name: '@artifork/cli',
        version: '0.1.0',
        dependencies: { '@artifork/child': '^0.1.0' },
        peerDependencies: { '@artifork/cordis': '^4.0.1' },
      },
      'node_modules/artifork-previous/node_modules/@artifork/child': {
        version: '0.1.0',
        dependencies: { '@artifork/leaf': '^0.1.0' },
      },
      'node_modules/artifork-previous/node_modules/@artifork/leaf': { version: '0.1.0' },
    },
  }
}

describe('npm install layout verifier', () => {
  it('creates two incompatible versions of every ARTIFORK package', () => {
    const index: RegistryIndex = new Map([
      ['@artifork/cli', new Map([['0.1.1-rc.2', {
        name: '@artifork/cli',
        version: '0.1.1-rc.2',
        dependencies: { '@artifork/child': '^0.1.1-rc.2' },
        peerDependencies: { '@artifork/cordis': '^4.0.1' },
      }]])],
      ['@artifork/child', new Map([['0.1.1-rc.2', {
        name: '@artifork/child',
        version: '0.1.1-rc.2',
      }]])],
      ['@artifork/cordis', new Map([['4.0.1', {
        name: '@artifork/cordis',
        version: '4.0.1',
      }]])],
    ])

    const dual = buildDualArtiforkRegistry(index, '0.1.1-rc.2')

    expect([...dual.get('@artifork/cli')?.keys() ?? []]).toEqual(['0.1.0', '0.2.0'])
    expect(dual.get('@artifork/cli')?.get('0.1.0')).toMatchObject({
      version: '0.1.0',
      dependencies: { '@artifork/child': '^0.1.0' },
      peerDependencies: { '@artifork/cordis': '^4.0.1' },
    })
    expect(dual.get('@artifork/cli')?.get('0.2.0')).toMatchObject({
      version: '0.2.0',
      dependencies: { '@artifork/child': '^0.2.0' },
    })
    expect(dual.get('@artifork/cordis')).toBe(index.get('@artifork/cordis'))
  })

  it('accepts isolated ARTIFORK releases with one shared Cordis installation', () => {
    expect(assertDualArtiforkInstallLayout(validLayout())).toEqual({
      artiforkPackagesPerVersion: 3,
      checkedArtiforkEdges: 4,
    })
  })

  it.each([
    ['react', 'node_modules/react'],
    ['react-dom', 'node_modules/react-dom'],
    ['react', 'node_modules/artifork-previous/node_modules/react'],
    ['react-dom', 'node_modules/artifork-previous/node_modules/react-dom'],
  ])('rejects browser runtime %s installed at %s in the ARTIFORK-only consumer', (name, path) => {
    const layout = validLayout()
    const packages = { ...layout.packages, [path]: { version: '18.3.1' } }
    expect(() => assertDualArtiforkInstallLayout({ ...layout, packages })).toThrow(
      `${path}: ${name} is a browser build input`,
    )
  })

  it('rejects an internal edge that crosses release versions', () => {
    const layout = validLayout()
    const packages = { ...layout.packages }
    Reflect.deleteProperty(packages, 'node_modules/artifork-previous/node_modules/@artifork/leaf')

    expect(() => assertDualArtiforkInstallLayout({ ...layout, packages })).toThrow(
      'node_modules/artifork-previous/node_modules/@artifork/child: dependencies '
      + '@artifork/leaf resolves to node_modules/@artifork/leaf@0.2.0, expected 0.1.0',
    )
  })

  it('rejects a second Cordis installation', () => {
    const layout = validLayout()
    const packages = {
      ...layout.packages,
      'node_modules/artifork-previous/node_modules/@artifork/cordis': { version: '4.0.1' },
    }

    expect(() => assertDualArtiforkInstallLayout({ ...layout, packages })).toThrow(
      'expected one shared @artifork/cordis',
    )
  })
})

describe('resolution work budget', () => {
  it.each([
    [277, 2524, 699_148],
    [316, 2780, 878_480],
    [316, 2786, 880_376],
    [317, 2786, 883_162],
    [320, 2836, 907_520],
  ])('accepts the measured dual-release graph with %i packages and %i edges', (packages, edges, units) => {
    expect(assertResolutionWorkBudget({ artiforkPackagesPerVersion: packages, checkedArtiforkEdges: edges }))
      .toBe(units)
  })

  it('accepts a graph exactly at the budget and rejects one internal edge above it', () => {
    const packages = 320
    const edgesAtBudget = Math.floor(MAX_RESOLUTION_WORK_UNITS / packages)

    expect(packages * edgesAtBudget).toBe(MAX_RESOLUTION_WORK_UNITS)
    expect(assertResolutionWorkBudget({ artiforkPackagesPerVersion: packages, checkedArtiforkEdges: edgesAtBudget }))
      .toBe(MAX_RESOLUTION_WORK_UNITS)
    expect(() => assertResolutionWorkBudget({
      artiforkPackagesPerVersion: packages,
      checkedArtiforkEdges: edgesAtBudget + 1,
    })).toThrow(`= ${String(MAX_RESOLUTION_WORK_UNITS + packages)} unit(s), budget ${String(MAX_RESOLUTION_WORK_UNITS)} unit(s)`)
  })

  it('accepts the headroom and rejects a runaway graph with its own measured counts', () => {
    expect(assertResolutionWorkBudget({ artiforkPackagesPerVersion: 350, checkedArtiforkEdges: 3200 }))
      .toBe(1_120_000)
    expect(() => assertResolutionWorkBudget({ artiforkPackagesPerVersion: 400, checkedArtiforkEdges: 3000 }))
      .toThrow(`400 package(s) per release x 3000 internal edge(s) = 1200000 unit(s), budget ${String(MAX_RESOLUTION_WORK_UNITS)} unit(s)`)
  })
})

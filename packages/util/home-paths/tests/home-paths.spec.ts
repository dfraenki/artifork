import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENTS_HOME_DIR_NAME,
  DEFAULT_AGENTS_HOME_DISPLAY,
  DEFAULT_ARTIFORK_HOME_DISPLAY,
  ARTIFORK_HOME_DIR_NAME,
  agentsHomeDisplay,
  canonicalizeWatchPath,
  defaultAgentsHome,
  defaultArtiforkHome,
  artiforkCachePath,
  artiforkHomeDisplay,
  artiforkHomePath,
  expandHomePath,
  resolveAgentsHome,
  resolveArtiforkHome,
} from '@artifork/home-paths'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('artifork path helpers', () => {
  it('owns the shared default ARTIFORK home directory name', () => {
    expect(ARTIFORK_HOME_DIR_NAME).toBe('.artifork')
    expect(DEFAULT_ARTIFORK_HOME_DISPLAY).toBe('~/.artifork')
    expect(defaultArtiforkHome()).toBe(join(homedir(), '.artifork'))
  })

  it('expands tilde paths without changing non-tilde paths', () => {
    expect(expandHomePath('~')).toBe(homedir())
    expect(expandHomePath('~/.artifork')).toBe(join(homedir(), '.artifork'))
    expect(expandHomePath('~\\.artifork')).toBe(join(homedir(), '.artifork'))
    expect(expandHomePath('/tmp/.artifork')).toBe('/tmp/.artifork')
    expect(expandHomePath('~other/.artifork')).toBe('~other/.artifork')
  })

  it('resolves explicit path before ARTIFORK_HOME and the default', () => {
    const envHome = join(homedir(), 'env-artifork')

    expect(resolveArtiforkHome('/tmp/explicit-artifork', { ARTIFORK_HOME: '~/env-artifork' })).toBe(resolve('/tmp/explicit-artifork'))
    expect(resolveArtiforkHome(undefined, { ARTIFORK_HOME: '~/env-artifork' })).toBe(envHome)
    expect(resolveArtiforkHome(undefined, {})).toBe(defaultArtiforkHome())
  })

  it('treats an empty or whitespace-only ARTIFORK_HOME as unset', () => {
    expect(resolveArtiforkHome(undefined, { ARTIFORK_HOME: '' })).toBe(defaultArtiforkHome())
    expect(resolveArtiforkHome(undefined, { ARTIFORK_HOME: '   ' })).toBe(defaultArtiforkHome())
  })

  it('joins child segments onto the resolved ARTIFORK_HOME', () => {
    vi.stubEnv('ARTIFORK_HOME', '~/env-artifork')
    expect(artiforkHomePath()).toBe(join(homedir(), 'env-artifork'))
    expect(artiforkHomePath('storages', 'cache')).toBe(join(homedir(), 'env-artifork', 'storages', 'cache'))
  })

  it('labels a resolved home by whether it is the default root', () => {
    expect(artiforkHomeDisplay(resolve(defaultArtiforkHome()))).toBe('~/.artifork')
    expect(artiforkHomeDisplay('/some/other/root')).toBe('$ARTIFORK_HOME')
  })

  it('owns the shared default agents home directory name', () => {
    expect(AGENTS_HOME_DIR_NAME).toBe('.agents')
    expect(DEFAULT_AGENTS_HOME_DISPLAY).toBe('~/.agents')
    expect(defaultAgentsHome()).toBe(join(homedir(), '.agents'))
  })

  it('resolves an explicit agents home before ARTIFORK_AGENTS_HOME and the default', () => {
    const envHome = join(homedir(), 'env-agents')

    expect(resolveAgentsHome('/tmp/explicit-agents', { ARTIFORK_AGENTS_HOME: '~/env-agents' })).toBe(resolve('/tmp/explicit-agents'))
    expect(resolveAgentsHome(undefined, { ARTIFORK_AGENTS_HOME: '~/env-agents' })).toBe(envHome)
    expect(resolveAgentsHome(undefined, {})).toBe(defaultAgentsHome())
  })

  it('treats an empty or whitespace-only ARTIFORK_AGENTS_HOME as unset', () => {
    expect(resolveAgentsHome(undefined, { ARTIFORK_AGENTS_HOME: '' })).toBe(defaultAgentsHome())
    expect(resolveAgentsHome(undefined, { ARTIFORK_AGENTS_HOME: '   ' })).toBe(defaultAgentsHome())
  })

  it('labels a resolved agents home by whether it is the default root', () => {
    expect(agentsHomeDisplay(resolve(defaultAgentsHome()))).toBe('~/.agents')
    expect(agentsHomeDisplay('/some/other/root')).toBe('$ARTIFORK_AGENTS_HOME')
  })

  it.each([
    [undefined, join(homedir(), '.artifork')],
    ['', join(homedir(), '.artifork')],
    ['   ', join(homedir(), '.artifork')],
    ['~/env-artifork', join(homedir(), 'env-artifork')],
    ['./relative-artifork', resolve('./relative-artifork')],
  ] as const)('resolves cache paths with ARTIFORK_HOME=%j', (home, expectedHome) => {
    vi.stubEnv('ARTIFORK_HOME', home)
    try {
      expect(artiforkCachePath()).toBe(join(expectedHome, 'cache'))
      expect(artiforkCachePath('models', 'index.json')).toBe(join(expectedHome, 'cache', 'models', 'index.json'))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('resolves configured cache homes before the environment', () => {
    vi.stubEnv('ARTIFORK_HOME', '~/env-artifork')
    try {
      expect(artiforkCachePath({ artiforkHome: '~/explicit-artifork' })).toBe(join(homedir(), 'explicit-artifork', 'cache'))
      expect(artiforkCachePath({ artiforkHome: './explicit-artifork' }, 'attachments', 'request-images'))
        .toBe(resolve('./explicit-artifork/cache/attachments/request-images'))
      expect(artiforkCachePath({}, 'attachments')).toBe(join(homedir(), 'env-artifork', 'cache', 'attachments'))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('canonicalizes a watcher ancestor while preserving a missing suffix', async () => {
    const root = await mkdtemp(join(tmpdir(), 'artifork-watch-path-'))
    const target = join(root, 'target')
    const alias = join(root, 'alias')
    try {
      await mkdir(target)
      await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
      await expect(canonicalizeWatchPath(alias)).resolves.toBe(await realpath(target))
      await expect(canonicalizeWatchPath(join(alias, 'later', 'config.yml'))).resolves.toBe(
        join(await realpath(target), 'later', 'config.yml'),
      )
      const file = join(root, 'file')
      await writeFile(file, 'not a directory')
      await expect(canonicalizeWatchPath(join(file, 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

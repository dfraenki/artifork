/**
 * The identity, timestamp, link, mutation, and durability-sink guarantees
 * MemoryVfs owes its consumers, asserted directly rather than through the
 * `node:fs` bridge.
 *
 * `artifork-fs-local` builds a version token from `dev:ino:size:mtimeNs:ctimeNs` and
 * refuses a write whose token moved since it read. Two properties carry that:
 * `ino` identifies the entry at a path, and `mtimeMs` moves on every write. The
 * timestamp cases freeze the clock, because these writes are in memory and two
 * revisions routinely land in the same millisecond — a real-clock test passes
 * whether or not the strict increment exists.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryVfs } from '../../src/storage/memory.ts'
import type { VfsBigIntStats, VfsMutation, VfsMutationSink, VfsStats } from '../../src/storage/types.ts'

const identity = (vfs: MemoryVfs, path: string): bigint =>
  (vfs.statSync(path, { bigint: true }) as VfsBigIntStats).ino

const linkCount = (vfs: MemoryVfs, path: string): bigint =>
  (vfs.statSync(path, { bigint: true }) as VfsBigIntStats).nlink

const modified = (vfs: MemoryVfs, path: string): number => (vfs.statSync(path) as VfsStats).mtimeMs

afterEach(() => { vi.restoreAllMocks() })

describe('entry identity', () => {
  it('distinguishes paths and holds each identity across repeated stats', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/one.txt', 'one')
    vfs.seed('/artifork/two.txt', 'two')
    const first = identity(vfs, '/artifork/one.txt')
    expect(identity(vfs, '/artifork/two.txt')).not.toBe(first)
    expect(identity(vfs, '/artifork/one.txt')).toBe(first)
  })

  it('forgets the identities under a directory removed as a subtree', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/skills/git/SKILL.md', '# git\n')
    const before = identity(vfs, '/artifork/skills/git/SKILL.md')
    vfs.rmSync('/artifork/skills', { recursive: true })
    vfs.seed('/artifork/skills/git/SKILL.md', '# git rebuilt\n')
    expect(identity(vfs, '/artifork/skills/git/SKILL.md')).not.toBe(before)
  })

  it('moves the source identity when a file replaces another path', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/from.txt', 'moved')
    vfs.seed('/artifork/to.txt', 'replaced')
    const [source, destination] = [identity(vfs, '/artifork/from.txt'), identity(vfs, '/artifork/to.txt')]
    vfs.renameSync('/artifork/from.txt', '/artifork/to.txt')
    const renamed = identity(vfs, '/artifork/to.txt')
    expect(vfs.readFileSync('/artifork/to.txt', 'utf8')).toBe('moved')
    expect([renamed === source, renamed === destination]).toEqual([true, false])
  })
})

describe('modification time', () => {
  it('hydrates explicit metadata without confusing timestamps with permission bits', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/restored', 'value', { mode: 0o600, mtimeMs: 1_600_000_000_000 })
    vfs.seedDirectory('/artifork/restored-directory', { mode: 0o700, mtimeMs: 1_600_000_000_001 })
    const stats = vfs.statSync('/artifork/restored') as VfsStats
    const directory = vfs.statSync('/artifork/restored-directory') as VfsStats
    expect([stats.mode & 0o777, stats.mtimeMs]).toEqual([0o600, 1_600_000_000_000])
    expect([directory.mode & 0o777, directory.mtimeMs]).toEqual([0o700, 1_600_000_000_001])
  })

  it('advances on every write even while the clock stands still', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/log.jsonl', 'first\n')
    const seeded = modified(vfs, '/artifork/log.jsonl')
    vfs.writeFileSync('/artifork/log.jsonl', 'second\n')
    const written = modified(vfs, '/artifork/log.jsonl')
    vfs.appendFileSync('/artifork/log.jsonl', 'third\n')
    const appended = modified(vfs, '/artifork/log.jsonl')
    vfs.truncateSync('/artifork/log.jsonl', 6)
    const truncated = modified(vfs, '/artifork/log.jsonl')
    expect([written > seeded, appended > written, truncated > appended]).toEqual([true, true, true])
    // One millisecond per revision: the increment is the minimum that separates
    // two tokens, not a coarser bump that would skew a real timestamp.
    expect(truncated - seeded).toBe(3)
  })

  it('takes the clock once the clock has passed the entry', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/log.jsonl', 'first\n')
    clock.mockReturnValue(1_700_000_005_000)
    vfs.writeFileSync('/artifork/log.jsonl', 'second\n')
    expect(modified(vfs, '/artifork/log.jsonl')).toBe(1_700_000_005_000)
  })

  it('extends truncation with zero bytes', async () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/file', new Uint8Array([1, 2]))
    vfs.truncateSync('/artifork/file', 5)
    expect([...vfs.readFileSync('/artifork/file') as Uint8Array]).toEqual([1, 2, 0, 0, 0])
    const handle = vfs.open('/artifork/file', 'r+')
    await handle.truncate(7)
    expect([...vfs.readFileSync('/artifork/file') as Uint8Array]).toEqual([1, 2, 0, 0, 0, 0, 0])
  })

  it('advances a directory only when its immediate entry set changes', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const vfs = new MemoryVfs()
    vfs.seedDirectory('/artifork/workspace')
    const empty = modified(vfs, '/artifork/workspace')
    vfs.writeFileSync('/artifork/workspace/file.txt', 'one')
    const created = modified(vfs, '/artifork/workspace')
    vfs.writeFileSync('/artifork/workspace/file.txt', 'two')
    const rewritten = modified(vfs, '/artifork/workspace')
    vfs.rmSync('/artifork/workspace/file.txt')
    const removed = modified(vfs, '/artifork/workspace')
    expect([created > empty, rewritten === created, removed > rewritten]).toEqual([true, true, true])
  })
})

describe('mutation publication', () => {
  it('publishes only committed runtime changes and keeps image seeding silent', () => {
    const vfs = new MemoryVfs()
    const mutations: VfsMutation[] = []
    vfs.subscribe((mutation) => { mutations.push(mutation) })
    vfs.seed('/artifork/seeded.txt', 'seeded')
    expect(mutations).toEqual([])
    vfs.writeFileSync('/artifork/seeded.txt', 'changed')
    vfs.mkdirSync('/artifork/created')
    vfs.chmodSync('/artifork/created', 0o700)
    vfs.renameSync('/artifork/seeded.txt', '/artifork/renamed.txt')
    vfs.rmSync('/artifork/created', { recursive: true })
    expect(mutations.map(mutation => ({
      kind: mutation.kind,
      path: mutation.path,
      ...mutation.kind === 'write' ? { entryChanged: mutation.entryChanged } : {},
      ...mutation.kind === 'chmod' ? { mode: mutation.mode } : {},
    }))).toEqual([
      { kind: 'write', path: '/artifork/seeded.txt', entryChanged: false },
      { kind: 'mkdir', path: '/artifork/created' },
      { kind: 'chmod', path: '/artifork/created', mode: 0o700 },
      { kind: 'remove', path: '/artifork/seeded.txt' },
      { kind: 'write', path: '/artifork/renamed.txt', entryChanged: true },
      { kind: 'remove', path: '/artifork/created' },
    ])
    const renamed = mutations[4]
    expect(renamed?.kind === 'write' && new TextDecoder().decode(renamed.bytes)).toBe('changed')
    expect(() => { vfs.writeFileSync('/missing/file', 'no') }).toThrow(/ENOENT/)
    expect(mutations).toHaveLength(6)
  })

  it('contains a faulty observer and lets disposal stop later notifications', () => {
    const vfs = new MemoryVfs()
    vfs.seedDirectory('/artifork')
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = vfs.subscribe(() => { throw new Error('observer failed') })
    const seen: string[] = []
    const second = vfs.subscribe((mutation) => { seen.push(mutation.path) })
    vfs.writeFileSync('/artifork/one', '1')
    first()
    second()
    vfs.writeFileSync('/artifork/two', '2')
    expect(seen).toEqual(['/artifork/one'])
    expect(reported).toHaveBeenCalledOnce()
  })

  it('feeds the same complete mutations to a durable sink and live subscribers', async () => {
    const recorded: VfsMutation[] = []
    let flushes = 0
    const sink: VfsMutationSink = {
      record: (mutation) => { recorded.push(mutation) },
      flush: async () => { flushes += 1 },
    }
    const vfs = new MemoryVfs({ sink })
    vfs.seedDirectory('/artifork')
    const observed: VfsMutation[] = []
    vfs.subscribe((mutation) => { observed.push(mutation) })
    vfs.writeFileSync('/artifork/log', 'a')
    vfs.appendFileSync('/artifork/log', 'bc')
    await vfs.flush()
    expect(observed).toEqual(recorded)
    expect(observed[0]).toBe(recorded[0])
    expect(recorded[0]).toMatchObject({ kind: 'write', path: '/artifork/log', mode: 0o644, entryChanged: true })
    expect(recorded[1]).toMatchObject({ kind: 'write', path: '/artifork/log', mode: 0o644, entryChanged: false, appendedFrom: 1 })
    expect(recorded[1]?.kind === 'write' && new TextDecoder().decode(recorded[1].bytes)).toBe('abc')
    expect(flushes).toBe(1)
  })

  it('publishes descriptor writes at the file identity current path', () => {
    const mutations: VfsMutation[] = []
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/source', 'old')
    const descriptor = vfs.openFileSync('/artifork/source', 'r+')
    vfs.subscribe((mutation) => { mutations.push(mutation) })
    vfs.renameSync('/artifork/source', '/artifork/destination')
    mutations.length = 0
    descriptor.write(0, new TextEncoder().encode('new'))
    expect(mutations.map(mutation => mutation.path)).toEqual(['/artifork/destination'])
    expect(vfs.readFileSync('/artifork/destination', 'utf8')).toBe('new')
    vfs.unlinkSync('/artifork/destination')
    mutations.length = 0
    descriptor.write(0, new TextEncoder().encode('detached'))
    expect(mutations).toEqual([])
    expect(new TextDecoder().decode(descriptor.read(0, descriptor.stat().size))).toBe('detached')
  })

  it('reports the path identity through a BigInt file handle stat', async () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/session.lock', '')
    const handle = vfs.open('/artifork/session.lock', 'w')
    const held = await handle.stat({ bigint: true }) as VfsBigIntStats
    const current = vfs.statSync('/artifork/session.lock', { bigint: true }) as VfsBigIntStats

    expect([held.dev, held.ino]).toEqual([current.dev, current.ino])
    await handle.chmod(0o600)
    expect((vfs.statSync('/artifork/session.lock') as VfsStats).mode & 0o777).toBe(0o600)
    await handle.close()
  })

  it('decomposes a directory rename into replayable destination state', () => {
    const recorded: VfsMutation[] = []
    const vfs = new MemoryVfs({
      sink: { record: (mutation) => { recorded.push(mutation) }, flush: () => Promise.resolve() },
    })
    vfs.seedDirectory('/artifork/staging/nested', { mode: 0o700 })
    vfs.seed('/artifork/staging/nested/file', 'value', { mode: 0o600 })
    vfs.renameSync('/artifork/staging', '/artifork/published')

    expect(recorded.map(mutation => [mutation.kind, mutation.path])).toEqual([
      ['remove', '/artifork/staging'],
      ['mkdir', '/artifork/published'],
      ['mkdir', '/artifork/published/nested'],
      ['write', '/artifork/published/nested/file'],
    ])
    expect(recorded[3]).toMatchObject({ kind: 'write', mode: 0o600, entryChanged: true })
    expect(recorded[3]?.kind === 'write' && new TextDecoder().decode(recorded[3].bytes)).toBe('value')
  })
})

describe('directory rename', () => {
  it('rejects file, non-empty directory, and missing-parent destinations before mutation', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/source/nested/file', 'source')
    vfs.seed('/artifork/file', 'destination')
    vfs.seed('/artifork/non-empty/child', 'destination')
    const mutations: VfsMutation[] = []
    vfs.subscribe((mutation) => { mutations.push(mutation) })

    expect(() => { vfs.renameSync('/artifork/source', '/artifork/file') })
      .toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
    expect(() => { vfs.renameSync('/artifork/source', '/artifork/non-empty') })
      .toThrow(expect.objectContaining({ code: 'ENOTEMPTY' }))
    expect(() => { vfs.renameSync('/artifork/source', '/missing/destination') })
      .toThrow(expect.objectContaining({ code: 'ENOENT' }))

    expect(vfs.readFileSync('/artifork/source/nested/file', 'utf8')).toBe('source')
    expect(vfs.readFileSync('/artifork/file', 'utf8')).toBe('destination')
    expect(vfs.readFileSync('/artifork/non-empty/child', 'utf8')).toBe('destination')
    expect(mutations).toEqual([])
  })

  it('replaces an empty directory with the source subtree', () => {
    const vfs = new MemoryVfs()
    vfs.seedDirectory('/artifork/source/nested', { mode: 0o700 })
    vfs.seed('/artifork/source/nested/file', 'source')
    vfs.seedDirectory('/artifork/destination', { mode: 0o711 })

    vfs.renameSync('/artifork/source', '/artifork/destination')

    expect(vfs.existsSync('/artifork/source')).toBe(false)
    expect(vfs.readFileSync('/artifork/destination/nested/file', 'utf8')).toBe('source')
    expect((vfs.statSync('/artifork/destination') as VfsStats).mode & 0o777).toBe(0o755)
    expect((vfs.statSync('/artifork/destination/nested') as VfsStats).mode & 0o777).toBe(0o700)
  })
})

describe('hard links', () => {
  it('shares identity, bytes, and mode until one name is removed', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/session.jsonl', 'committed\n')
    vfs.linkSync('/artifork/session.jsonl', '/artifork/session-latest.jsonl')
    vfs.linkSync('/artifork/session-latest.jsonl', '/artifork/session-archive.jsonl')
    expect(identity(vfs, '/artifork/session-latest.jsonl')).toBe(identity(vfs, '/artifork/session.jsonl'))
    expect(linkCount(vfs, '/artifork/session.jsonl')).toBe(3n)
    expect(vfs.readFileSync('/artifork/session-latest.jsonl', 'utf8')).toBe('committed\n')
    const changedPaths: string[] = []
    vfs.subscribe((mutation) => { changedPaths.push(mutation.path) })
    vfs.appendFileSync('/artifork/session.jsonl', 'appended\n')
    expect(changedPaths).toEqual([
      '/artifork/session.jsonl',
      '/artifork/session-latest.jsonl',
      '/artifork/session-archive.jsonl',
    ])
    expect(vfs.readFileSync('/artifork/session.jsonl', 'utf8')).toBe('committed\nappended\n')
    expect(vfs.readFileSync('/artifork/session-latest.jsonl', 'utf8')).toBe('committed\nappended\n')
    vfs.chmodSync('/artifork/session-latest.jsonl', 0o600)
    expect((vfs.statSync('/artifork/session.jsonl') as VfsStats).mode & 0o777).toBe(0o600)
    vfs.unlinkSync('/artifork/session-latest.jsonl')
    expect(linkCount(vfs, '/artifork/session.jsonl')).toBe(2n)
    vfs.unlinkSync('/artifork/session-archive.jsonl')
    expect(linkCount(vfs, '/artifork/session.jsonl')).toBe(1n)
    expect(vfs.readFileSync('/artifork/session.jsonl', 'utf8')).toBe('committed\nappended\n')
  })

  it('treats rename between names of the same node as a no-op', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/source', 'value')
    vfs.linkSync('/artifork/source', '/artifork/alias')
    const mutations: VfsMutation[] = []
    vfs.subscribe((mutation) => { mutations.push(mutation) })

    vfs.renameSync('/artifork/source', '/artifork/alias')

    expect(vfs.readFileSync('/artifork/source', 'utf8')).toBe('value')
    expect(vfs.readFileSync('/artifork/alias', 'utf8')).toBe('value')
    expect(linkCount(vfs, '/artifork/source')).toBe(2n)
    expect(mutations).toEqual([])
  })

  it('retargets linked names through file replacement and directory moves', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/replacement', 'replacement')
    vfs.seed('/artifork/target', 'old')
    vfs.linkSync('/artifork/target', '/artifork/target-alias')
    const replaced = vfs.openFileSync('/artifork/target', 'r+')
    vfs.renameSync('/artifork/replacement', '/artifork/target')
    const mutations: VfsMutation[] = []
    vfs.subscribe((mutation) => { mutations.push(mutation) })

    replaced.write(0, new TextEncoder().encode('changed'))
    expect(mutations.map(mutation => mutation.path)).toEqual(['/artifork/target-alias'])
    expect(vfs.readFileSync('/artifork/target', 'utf8')).toBe('replacement')
    expect(vfs.readFileSync('/artifork/target-alias', 'utf8')).toBe('changed')
    expect(linkCount(vfs, '/artifork/target-alias')).toBe(1n)

    vfs.seed('/artifork/tree/file', 'tree')
    vfs.linkSync('/artifork/tree/file', '/artifork/outside')
    const moved = vfs.openFileSync('/artifork/tree/file', 'r+')
    vfs.renameSync('/artifork/tree', '/artifork/moved')
    mutations.length = 0
    moved.write(0, new TextEncoder().encode('moved'))
    expect(mutations.map(mutation => mutation.path)).toEqual(['/artifork/outside', '/artifork/moved/file'])
    expect(linkCount(vfs, '/artifork/moved/file')).toBe(2n)

    vfs.rmSync('/artifork/moved', { recursive: true })
    mutations.length = 0
    moved.write(0, new TextEncoder().encode('kept!'))
    expect(mutations.map(mutation => mutation.path)).toEqual(['/artifork/outside'])
    expect(vfs.readFileSync('/artifork/outside', 'utf8')).toBe('kept!')
    expect(linkCount(vfs, '/artifork/outside')).toBe(1n)
  })

  it('rejects renaming a file over an existing directory', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/artifork/file', 'value')
    vfs.seedDirectory('/artifork/directory')
    expect(() => { vfs.renameSync('/artifork/file', '/artifork/directory') }).toThrow(expect.objectContaining({ code: 'EISDIR' }))
    expect(vfs.readFileSync('/artifork/file', 'utf8')).toBe('value')
    expect(vfs.statSync('/artifork/directory').isDirectory()).toBe(true)
  })
})

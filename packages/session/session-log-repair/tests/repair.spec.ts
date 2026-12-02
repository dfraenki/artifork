/** Every repair decision the salvage pass can reach, against logs the backend itself would refuse or recover. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { SESSION_FORMAT_VERSION, SessionId } from '@artifork/session'
import { scanLog } from '@artifork/session-persistence-jsonl'
import { repairSessionLog } from '../src/index.ts'

const id = SessionId('log-repair')
const header = { type: 'session', version: SESSION_FORMAT_VERSION, id, createdAt: 1000, isSeeded: false, delegationDepth: 0 }
const start = { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } }
const end = { type: 'turn/end', seq: 1, time: 2, data: { turn: 1 } }
const prefix = [header, start].map(row => JSON.stringify(row)).join('\n') + '\n'

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'artifork-log-repair-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function log(root: string, body: string): string {
  const path = join(root, 'generation-log.v4.jsonl')
  writeFileSync(path, body)
  return path
}

it('reports a whole log as clean and writes nothing', () => {
  const root = scratch()
  const path = log(root, prefix + JSON.stringify(end) + '\n')
  expect(repairSessionLog(path)).toEqual({
    status: 'clean', path, bytes: Buffer.byteLength(prefix) + Buffer.byteLength(JSON.stringify(end) + '\n'),
    keptBytes: Buffer.byteLength(prefix) + Buffer.byteLength(JSON.stringify(end) + '\n'), droppedBytes: 0, events: 2,
  })
  expect(existsSync(`${path}.bak`)).toBe(false)
})

it('truncates a torn final record to the committed prefix and backs the original up', () => {
  const root = scratch()
  const torn = prefix + JSON.stringify(end) + '\n' + '{"type":"turn/star'
  const path = log(root, torn)
  const report = repairSessionLog(path)
  expect(report.status).toBe('repaired')
  expect(report.keptBytes).toBe(Buffer.byteLength(prefix) + Buffer.byteLength(JSON.stringify(end) + '\n'))
  expect(report.droppedBytes).toBe(torn.length - report.keptBytes)
  expect(report.events).toBe(2)
  expect(report.backupPath).toBe(`${path}.bak`)
  expect(readFileSync(report.backupPath!, 'utf8')).toBe(torn)
  expect(scanLog(readFileSync(path)).committedBytes).toBe(report.keptBytes)
})

it('salvages the prefix before mid-log damage the backend refuses on open', () => {
  const root = scratch()
  const body = prefix + '{"type":"user/message",\n' + JSON.stringify(end) + '\n'
  const path = log(root, body)
  expect(() => scanLog(Buffer.from(body))).toThrow('corrupt session log')
  const report = repairSessionLog(path)
  expect(report.status).toBe('repaired')
  expect(report.keptBytes).toBe(Buffer.byteLength(prefix))
  expect(report.events).toBe(1)
  expect(scanLog(readFileSync(path)).events.map(event => event.type)).toEqual(['turn/start'])
})

it('keeps every complete record before an unparsable line even without a turn/end after it', () => {
  const root = scratch()
  const good = { type: 'user/message', seq: 1, time: 2, surfaceOp: 'append',
    data: { id: 'user-a', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } } }
  const body = prefix + JSON.stringify(good) + '\n' + 'not json at all\n' + JSON.stringify(end) + '\n'
  const path = log(root, body)
  const report = repairSessionLog(path)
  expect(report.status).toBe('repaired')
  expect(report.keptBytes).toBe(Buffer.byteLength(prefix) + Buffer.byteLength(JSON.stringify(good) + '\n'))
  expect(report.events).toBe(2)
})

it('refuses a foreign format version untouched', () => {
  const root = scratch()
  const future = { ...header, version: SESSION_FORMAT_VERSION + 1 }
  const body = [future, start].map(row => JSON.stringify(row)).join('\n') + '\n'
  const path = log(root, body)
  const report = repairSessionLog(path)
  expect(report.status).toBe('refused')
  expect(report.reason).toContain('upgrade the harness')
  expect(readFileSync(path, 'utf8')).toBe(body)
})

it('refuses an unreadable header and a header-less file untouched', () => {
  const root = scratch()
  const broken = log(root, '{"type":"session",\n' + JSON.stringify(start) + '\n')
  expect(repairSessionLog(broken)).toMatchObject({ status: 'refused' })
  expect(readFileSync(broken, 'utf8')).toBe('{"type":"session",\n' + JSON.stringify(start) + '\n')
  expect(repairSessionLog(log(root, ''))).toMatchObject({ status: 'refused', reason: 'empty or header-less session log' })
})

it('refuses zstd artifacts in place', () => {
  const root = scratch()
  const path = join(root, 'generation-log.v4.jsonl.zstd')
  writeFileSync(path, Buffer.from([0x28, 0xb5, 0x2f, 0xfd]))
  const report = repairSessionLog(path)
  expect(report.status).toBe('refused')
  expect(report.reason).toContain('zstd-compressed logs are not repaired in place')
})

it('numbers successive backups instead of overwriting them', () => {
  const root = scratch()
  const path = log(root, prefix)
  writeFileSync(`${path}.bak`, 'earlier backup')
  const torn = prefix + '{"type":"turn/e'
  writeFileSync(path, torn)
  const report = repairSessionLog(path)
  expect(report.backupPath).toBe(`${path}.bak.1`)
  expect(readFileSync(`${path}.bak`, 'utf8')).toBe('earlier backup')
  expect(readFileSync(`${path}.bak.1`, 'utf8')).toBe(torn)
})

it('skips the backup when the caller opts out', () => {
  const root = scratch()
  const path = log(root, prefix + '{"type":"turn/e')
  const report = repairSessionLog(path, { backup: false })
  expect(report.status).toBe('repaired')
  expect(report.backupPath).toBeUndefined()
  expect(existsSync(`${path}.bak`)).toBe(false)
})

import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HEALTH_TIMEOUT_MS, probeHealth } from '../src/health.ts'

let server: Server
let port: number

beforeAll(async () => {
  server = createServer((_request, response) => {
    response.writeHead(500)
    response.end('broken but listening')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => (error === undefined ? resolve() : reject(error))))
})

describe('probeHealth', () => {
  it('answers up for any HTTP response, even an error status', async () => {
    expect(await probeHealth(port)).toBe('up')
  })

  it('answers down when nothing listens behind the port', async () => {
    expect(await probeHealth(1)).toBe('down')
  })

  it('exposes the probe timeout as a public constant', () => {
    expect(HEALTH_TIMEOUT_MS).toBeGreaterThan(0)
  })
})

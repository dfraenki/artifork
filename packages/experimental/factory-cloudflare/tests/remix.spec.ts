import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { GOAL_FILE_NAME, SPAWN_RECORD_NAME } from '@deepseek-ai/dsh-experimental-factory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { remixServerless, renderWorkerEntry, renderWorkerPackage, renderWorkerReadme, renderWorkerTsconfig, renderWranglerConfig, WORKER_DIR_NAME } from '../src/remix.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n- M2: Interface\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n\n- M2: `echo ui > ui.ts` builds\n'

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

async function completedApp(root: string, name: string, withWeb = true): Promise<string> {
  const app = join(root, name)
  await mkdir(withWeb ? join(app, 'apps', 'web') : app, { recursive: true })
  await writeFile(join(app, SPAWN_RECORD_NAME), '{}\n')
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await writeFile(join(app, 'ui.ts'), 'ui\n')
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Mutation: M2 Interface'])
  return app
}

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'dsh-factory-cloudflare-remix-'))
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('render functions', () => {
  it('renders the wrangler manifest with assets only for web surfaces', () => {
    const today = '2026-02-03'
    const web = renderWranglerConfig('My App', 'web', today)
    expect(web).toContain('"name": "my-app"')
    expect(web).toContain(`"compatibility_date": "${today}"`)
    expect(web).toContain('"directory": "../apps/web/dist"')
    expect(web).toContain('"binding": "ASSETS"')
    const headless = renderWranglerConfig('My App', 'headless', today)
    expect(headless).not.toContain('ASSETS')
    expect(renderWorkerPackage('My App')).toContain('"deploy": "wrangler deploy"')
    expect(renderWorkerTsconfig()).toContain('@cloudflare/workers-types')
    expect(renderWorkerReadme('My App', 'web')).toContain('ASSETS binding')
    expect(renderWorkerReadme('My App', 'headless')).toContain('pure API worker')
  })

  it('renders the typed fetch handler per surface', () => {
    const web = renderWorkerEntry('my-app', 'web')
    expect(web).toContain('readonly ASSETS: Fetcher')
    expect(web).toContain("url.pathname === '/api/health'")
    expect(web).toContain('env.ASSETS.fetch(request)')
    expect(web).toContain('satisfies ExportedHandler<Env>')
    const headless = renderWorkerEntry('my-app', 'headless')
    expect(headless).not.toContain('ASSETS')
    expect(headless).toContain("json({ error: 'not found' }, 404)")
  })
})

describe('remixServerless', () => {
  it('restructures a complete web app and commits the worker project', async () => {
    const app = await completedApp(workspace, 'remixed-app')
    const report = await remixServerless({ appPath: app })
    expect(report.app).toBe('remixed-app')
    expect(report.workerDir).toBe(join(app, WORKER_DIR_NAME))
    expect(report.entry).toBe(join(app, WORKER_DIR_NAME, 'index.ts'))
    expect(report.commit).not.toBe('')
    const wrangler = await readFile(join(report.workerDir, 'wrangler.jsonc'), 'utf8')
    expect(wrangler).toContain('"binding": "ASSETS"')
    const entry = await readFile(report.entry, 'utf8')
    expect(entry).toContain('/api/health')
    expect(await readFile(join(report.workerDir, 'package.json'), 'utf8')).toContain('remixed-app-worker')
    expect(await readFile(join(report.workerDir, 'tsconfig.json'), 'utf8')).toContain('workers-types')
    const lastSubject = await git(app, ['log', '-1', '--format=%s'])
    expect(lastSubject).toBe('Remix: serverless worker structure (Cloudflare Workers)')
  })

  it('remixes a headless app without an assets binding', async () => {
    const app = await completedApp(workspace, 'remixed-headless', false)
    const report = await remixServerless({ appPath: app })
    const wrangler = await readFile(join(report.workerDir, 'wrangler.jsonc'), 'utf8')
    expect(wrangler).not.toContain('ASSETS')
    const entry = await readFile(report.entry, 'utf8')
    expect(entry).toContain("json({ error: 'not found' }, 404)")
  })

  it('refuses checkouts that are not factory apps', async () => {
    const bare = join(workspace, 'bare-remix')
    await mkdir(bare, { recursive: true })
    await expect(remixServerless({ appPath: bare })).rejects.toThrow('not a spawned factory app')
  })

  it('refuses an incomplete application', async () => {
    const app = await completedApp(workspace, 'remix-wip')
    await writeFile(join(app, 'dirty.ts'), 'dirty\n')
    await expect(remixServerless({ appPath: app })).rejects.toThrow('is not complete (status in-progress)')
  })
})

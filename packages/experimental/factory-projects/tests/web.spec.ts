import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@artifork/cordis'
import { GOAL_FILE_NAME, MUTATION_HOME_NAME, REHEARSAL_SKILLS_DIR_NAME, SPAWN_RECORD_NAME, isPaused, parseGoal, sendCloneReply, sendMotherMessage } from '@artifork/experimental-factory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { projectsView, type ProjectsViewModel, type ToolView } from '../src/projects.ts'
import {
  FILE_MAX_BYTES,
  GOAL_TEMPLATES,
  PROJECTS_JSON_PATH,
  PROJECTS_PAGE_PATH,
  TREE_MAX_ENTRIES,
  WORKSHOP_NEW_PATH,
  WORKSHOP_PREFIX_PATH,
  buildTree,
  escapeHtml,
  handleSpawnPost,
  htmlResponse,
  jsonResponse,
  readToolFile,
  renderLitterResultPage,
  renderProjectsPage,
  renderSpawnResultPage,
  renderWorkshopPage,
  resolveToolClone,
  safeToolFilePath,
  siblingNames,
  statusGlyph,
  validateSpawnForm,
  writeBudgetLimits,
} from '../src/web.ts'
import { resolveFeatures } from '../src/features.ts'
import { SKILL_PROPOSALS_DIR_NAME } from '../src/skills.ts'
import { registerProjectsWeb } from '../src/web.ts'
import { TOOL_SESSION_NAME } from '../src/sessions.ts'

const run = promisify(execFile)

const GOAL = '## Milestones\n\n- M1: Engine\n\n## Acceptance criteria\n\n- M1: `echo core > core.ts` builds\n'

let workspace: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-projects-web-'))
  // One shared spawned-tool fixture: the served workshop/tree/file tests all read it.
  const tool = await toolFixture(join(workspace, 'served-apps'), 'served-tool', 'suite')
  await writeFile(join(tool, 'hello.txt'), 'hello world')
  await git(tool, ['add', '-A'])
  await git(tool, ['commit', '-m', 'hello'])
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function git(cwd: string, args: string[]): Promise<string> {
  return run('git', args, { cwd }).then(({ stdout }) => stdout.trim())
}

/** Create a spawned-tool fixture with the goal committed as the spawn baseline. */
async function toolFixture(root: string, name: string, project?: string): Promise<string> {
  const app = join(root, name)
  await mkdir(join(app, MUTATION_HOME_NAME), { recursive: true })
  const record = {
    version: 1,
    sourceCommit: 'a'.repeat(40),
    createdAt: '2026-01-01T00:00:00.000Z',
    goalSha256: 'b'.repeat(64),
    homePath: '.mutation-home',
    port: 34567,
    ...(project === undefined ? {} : { project }),
  }
  await writeFile(join(app, SPAWN_RECORD_NAME), `${JSON.stringify(record, null, 2)}\n`)
  await writeFile(join(app, GOAL_FILE_NAME), GOAL)
  await git(app, ['init'])
  await git(app, ['config', 'user.name', 'Fixture'])
  await git(app, ['config', 'user.email', 'fixture@example.test'])
  await git(app, ['add', '-A'])
  await git(app, ['commit', '-m', 'Spawn mutation baseline'])
  return app
}

function toolView(overrides: Partial<ToolView> = {}): ToolView {
  return {
    name: 'widget',
    project: 'widget',
    status: 'in-progress',
    milestone: 1,
    milestonesTotal: 3,
    lastGreenCommit: 'a'.repeat(40),
    ...overrides,
  }
}

describe('escapeHtml', () => {
  it('escapes every HTML-significant character', () => {
    expect(escapeHtml('<script>"x"&amp;</script>')).toBe('&lt;script&gt;&quot;x&quot;&amp;amp;&lt;/script&gt;')
  })
})

describe('statusGlyph', () => {
  it('maps each lifecycle status to its glyph', () => {
    expect(statusGlyph('complete')).toBe('\u{1F7E9}')
    expect(statusGlyph('in-progress')).toBe('\u{1F7E6}')
    expect(statusGlyph('paused')).toBe('\u23F8')
  })
})

describe('buildTree', () => {
  it('returns an empty tree for a missing root', async () => {
    const tree = await buildTree(join(workspace, 'missing-root'))
    expect(tree.entries).toEqual([])
    expect(tree.truncated).toBe(false)
  })

  it('lists files and directories dirs-first, skipping heavy and private directories', async () => {
    const root = join(workspace, 'tree-fixture')
    await mkdir(join(root, 'src/inner'), { recursive: true })
    await mkdir(join(root, 'node_modules/pkg'), { recursive: true })
    await mkdir(join(root, '.git'), { recursive: true })
    await mkdir(join(root, '.mutation-home'), { recursive: true })
    await mkdir(join(root, '.rehearsal-home'), { recursive: true })
    await writeFile(join(root, 'b.txt'), 'b')
    await writeFile(join(root, 'a.txt'), 'a')
    await writeFile(join(root, 'src/inner/deep.ts'), 'deep')
    await writeFile(join(root, 'node_modules/pkg/index.js'), 'hidden')
    const tree = await buildTree(root)
    expect(tree.truncated).toBe(false)
    expect(tree.entries.map(entry => entry.path)).toEqual([
      'a.txt',
      'b.txt',
      'src',
      'src/inner',
      'src/inner/deep.ts',
    ])
    expect(tree.entries.find(entry => entry.path === 'src')).toMatchObject({ type: 'dir' })
    expect(tree.entries.find(entry => entry.path === 'a.txt')).toMatchObject({ type: 'file' })
  })

  it('truncates at the entry budget', async () => {
    const root = join(workspace, 'tree-wide')
    await mkdir(root, { recursive: true })
    for (let index = 0; index <= TREE_MAX_ENTRIES; index += 1) {
      await writeFile(join(root, `file-${String(index).padStart(4, '0')}.txt`), 'x')
    }
    const tree = await buildTree(root)
    expect(tree.entries.length).toBe(TREE_MAX_ENTRIES)
    expect(tree.truncated).toBe(true)
  })

  it('skips entries that are neither directories nor regular files', async () => {
    const root = join(workspace, 'tree-link')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'real.txt'), 'x')
    await symlink('nowhere', join(root, 'dangling'))
    const tree = await buildTree(root)
    expect(tree.entries.map(entry => entry.path)).toEqual(['real.txt'])
  })

  it('fails loud when a directory cannot be read at all', async () => {
    const root = join(workspace, 'tree-sealed')
    await mkdir(join(root, 'sealed'), { recursive: true })
    await writeFile(join(root, 'sealed/inner.txt'), 'x')
    await chmod(join(root, 'sealed'), 0o000)
    try {
      await expect(buildTree(root)).rejects.toThrow()
    } finally {
      await chmod(join(root, 'sealed'), 0o755)
    }
  })

  it('stops descending past the depth budget', async () => {
    let deep = join(workspace, 'tree-deep')
    for (let level = 0; level < 9; level += 1) deep = join(deep, `level-${String(level)}`)
    await mkdir(deep, { recursive: true })
    await writeFile(join(deep, 'bottom.txt'), 'x')
    const tree = await buildTree(join(workspace, 'tree-deep'))
    expect(tree.truncated).toBe(false)
    expect(tree.entries.some(entry => entry.path.endsWith('bottom.txt'))).toBe(false)
  })
})

describe('safeToolFilePath', () => {
  it('accepts clone-relative paths inside the clone and refuses every escape', () => {
    const clonePath = join(workspace, 'path-guard')
    expect(safeToolFilePath(clonePath, 'src/index.ts')).toBe(join(clonePath, 'src/index.ts'))
    expect(safeToolFilePath(clonePath, '.')).toBe(clonePath)
    expect(safeToolFilePath(clonePath, '')).toBeUndefined()
    expect(safeToolFilePath(clonePath, '/etc/passwd')).toBeUndefined()
    expect(safeToolFilePath(clonePath, 'ok\0bad')).toBeUndefined()
    expect(safeToolFilePath(clonePath, '../../escape')).toBeUndefined()
  })
})

describe('readToolFile', () => {
  it('reads a capped text file', async () => {
    const root = join(workspace, 'file-fixture')
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'hello.txt'), 'hello world')
    expect(await readToolFile(root, 'hello.txt')).toEqual({ path: 'hello.txt', content: 'hello world' })
  })

  it('refuses escapes, directories, oversized files, and binary content', async () => {
    const root = join(workspace, 'file-fixture')
    await mkdir(join(root, 'dir'), { recursive: true })
    await writeFile(join(root, 'big.txt'), 'x'.repeat(FILE_MAX_BYTES + 1))
    await writeFile(join(root, 'bin.dat'), Buffer.from([0x61, 0x00, 0x62]))
    await expect(readToolFile(root, '../escape')).rejects.toThrow('outside the clone')
    await expect(readToolFile(root, 'dir')).rejects.toThrow('not a regular file')
    await expect(readToolFile(root, 'big.txt')).rejects.toThrow('read cap')
    await expect(readToolFile(root, 'bin.dat')).rejects.toThrow('binary')
  })
})

describe('validateSpawnForm', () => {
  it('accepts a safe name, optional project, and non-empty goal', () => {
    expect(validateSpawnForm({ name: 'widget', project: 'suite', goal: '# Goal' })).toEqual({ name: 'widget', project: 'suite', goal: '# Goal' })
    expect(validateSpawnForm({ name: 'widget', project: '  ', goal: '# Goal' })).toEqual({ name: 'widget', goal: '# Goal' })
  })

  it('rejects unsafe names, empty goals, and unsafe projects', () => {
    expect(() => validateSpawnForm({ name: '../escape', project: null, goal: 'x' })).toThrow('tool name')
    expect(() => validateSpawnForm({ name: '.', project: null, goal: 'x' })).toThrow('tool name')
    expect(() => validateSpawnForm({ name: 'widget', project: null, goal: '   ' })).toThrow('goal')
    expect(() => validateSpawnForm({ name: 'widget', project: '../escape', goal: 'x' })).toThrow('project')
    expect(() => validateSpawnForm({ name: 'widget', project: '..', goal: 'x' })).toThrow('project')
  })

  it('carries the optional litter size and budget limits', () => {
    expect(validateSpawnForm({ name: 'widget', goal: '# Goal', litter: '3', maxAttempts: '5', maxMinutes: '90' })).toEqual({
      name: 'widget',
      goal: '# Goal',
      litter: 3,
      maxAttempts: 5,
      maxMinutes: 90,
    })
    expect(validateSpawnForm({ name: 'widget', goal: '# Goal', litter: '  ' })).toEqual({ name: 'widget', goal: '# Goal' })
    expect(validateSpawnForm({ name: 'widget', goal: '# Goal', maxAttempts: null, maxMinutes: undefined })).toEqual({ name: 'widget', goal: '# Goal' })
  })

  it('rejects out-of-range litter sizes and non-positive budget limits', () => {
    expect(() => validateSpawnForm({ name: 'widget', goal: 'x', litter: '6' })).toThrow('litter')
    expect(() => validateSpawnForm({ name: 'widget', goal: 'x', litter: '0' })).toThrow('litter')
    expect(() => validateSpawnForm({ name: 'widget', goal: 'x', litter: 'two' })).toThrow('litter')
    expect(() => validateSpawnForm({ name: 'widget', goal: 'x', maxAttempts: '0' })).toThrow('max attempts')
    expect(() => validateSpawnForm({ name: 'widget', goal: 'x', maxAttempts: '1.5' })).toThrow('max attempts')
    expect(() => validateSpawnForm({ name: 'widget', goal: 'x', maxMinutes: '-3' })).toThrow('max minutes')
  })
})

describe('writeBudgetLimits', () => {
  it('writes nothing when the birth set no limits', async () => {
    const root = join(workspace, 'budget-none')
    await mkdir(join(root, '.mutation-home'), { recursive: true })
    await writeBudgetLimits(root, '.mutation-home', {})
    await expect(readFile(join(root, '.mutation-home', 'BUDGET.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('persists either or both ceilings', async () => {
    const root = join(workspace, 'budget-some')
    await mkdir(join(root, '.mutation-home'), { recursive: true })
    await writeBudgetLimits(root, '.mutation-home', { maxAttempts: 4 })
    expect(JSON.parse(await readFile(join(root, '.mutation-home', 'BUDGET.json'), 'utf8'))).toEqual({ maxAttempts: 4 })
    await writeBudgetLimits(root, '.mutation-home', { maxMinutes: 60 })
    expect(JSON.parse(await readFile(join(root, '.mutation-home', 'BUDGET.json'), 'utf8'))).toEqual({ maxMinutes: 60 })
    await writeBudgetLimits(root, '.mutation-home', { maxAttempts: 4, maxMinutes: 60 })
    expect(JSON.parse(await readFile(join(root, '.mutation-home', 'BUDGET.json'), 'utf8'))).toEqual({ maxAttempts: 4, maxMinutes: 60 })
  })
})

describe('renderLitterResultPage', () => {
  it('lists every forged sibling with its workshop link', () => {
    const page = renderLitterResultPage([
      { name: 'widget-1', project: 'suite', clonePath: 'apps/widget-1', port: 40001 },
      { name: 'widget-2', project: 'suite', clonePath: 'apps/widget-2', port: 40002 },
    ])
    expect(page).toContain('A litter of 2 tools is born')
    expect(page).toContain(`href="${WORKSHOP_PREFIX_PATH}widget-1"`)
    expect(page).toContain('port 40002')
  })
})

describe('response helpers', () => {
  it('build HTML and JSON responses with the right types and statuses', async () => {
    const html = htmlResponse('<p>hi</p>')
    expect(html.status).toBe(200)
    expect(html.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(jsonResponse({ a: 1 }, 404).status).toBe(404)
    expect((await jsonResponse({ a: 1 }).json())).toEqual({ a: 1 })
  })
})

describe('resolveToolClone', () => {
  it('accepts a spawned tool and refuses unsafe names and non-spawned directories', async () => {
    const apps = join(workspace, 'resolve-apps')
    await mkdir(apps, { recursive: true })
    await toolFixture(apps, 'real-tool')
    expect(resolveToolClone(apps, 'real-tool')).toBe(join(apps, 'real-tool'))
    expect(resolveToolClone(apps, '../escape')).toBeUndefined()
    expect(resolveToolClone(apps, '.')).toBeUndefined()
    expect(resolveToolClone(apps, 'ghost-tool')).toBeUndefined()
    await mkdir(join(apps, 'unspawned'), { recursive: true })
    expect(resolveToolClone(apps, 'unspawned')).toBeUndefined()
  })
})

describe('renderProjectsPage', () => {
  it('renders an explicit empty state and the birth form', () => {
    const page = renderProjectsPage({ projects: [], skipped: [], generatedAt: '2026-01-01T00:00:00.000Z' })
    expect(page).toContain('No projects yet')
    expect(page).toContain('Forge a new tool')
    expect(page).toContain(`action="${WORKSHOP_NEW_PATH}"`)
  })

  it('renders escaped project sections with status, publish, and preview links', () => {
    const page = renderProjectsPage({
      projects: [{
        name: 'suite',
        tools: [
          toolView({
            name: '<script>alert(1)</script>',
            status: 'complete',
            publish: { version: 1, app: 'x', decision: 'manifest-ready', target: 'cloudflare', surface: 'web', commit: 'a'.repeat(40), createdAt: '2026-01-01T00:00:00.000Z' },
            previewHref: 'http://localhost:34567',
          }),
          toolView({ name: 'draft', status: 'in-progress' }),
          toolView({ name: 'halted', status: 'paused' }),
        ],
      }],
      skipped: [{ name: 'sealed', reason: 'EACCES: sealed' }],
      generatedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(page).not.toContain('<script>alert')
    expect(page).toContain('&lt;script&gt;')
    expect(page).toContain('manifest-ready (cloudflare)')
    expect(page).toContain(`href="http://localhost:34567"`)
    expect(page).toContain(`href="${WORKSHOP_PREFIX_PATH}draft"`)
    expect(page).toContain('skipped:')
    expect(page).toContain('sealed')
  })
})

describe('renderSpawnResultPage', () => {
  it('renders the birth result with the workshop link', () => {
    const page = renderSpawnResultPage({ name: 'widget', project: 'suite', clonePath: '/tmp/widget', port: 34567 })
    expect(page).toContain('widget is born')
    expect(page).toContain('suite')
    expect(page).toContain('34567')
    expect(page).toContain(`href="${WORKSHOP_PREFIX_PATH}widget"`)
  })
})

describe('renderWorkshopPage', () => {
  it('renders the chat pane, the toggle, and the preview iframe when a port exists', () => {
    const page = renderWorkshopPage(toolView({ previewPort: 34567, previewHref: 'http://localhost:34567' }), 'http://localhost:8080')
    expect(page).toContain('<iframe id="chat" src="/" title="Mother chat"></iframe>')
    expect(page).toContain('id="tab-code"')
    expect(page).toContain('id="tab-preview"')
    expect(page).toContain('id="tab-relay"')
    expect(page).toContain('id="relay-inbox"')
    expect(page).toContain('id="relay-outbox"')
    expect(page).toContain(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent('widget')}/relay`)
    expect(page).toContain('loadRelay')
    expect(page).toContain('src="http://localhost:34567"')
    expect(page).toContain(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent('widget')}/tree`)
  })

  it('derives the preview link from the port when the record carries no href', () => {
    const page = renderWorkshopPage(toolView({ previewPort: 34567 }), 'http://localhost:8080')
    expect(page).toContain('src="http://localhost:34567"')
  })

  it('deep-links the chat pane to the dedicated session', () => {
    const page = renderWorkshopPage(toolView(), 'http://localhost:8080', 'sess-42')
    expect(page).toContain('src="/?session=sess-42"')
  })

  it('explains the missing preview without a port and ignores an unparseable origin', () => {
    const page = renderWorkshopPage(toolView(), 'http://localhost:8080')
    expect(page).toContain('No preview port')
    const odd = renderWorkshopPage(toolView({ previewPort: 34567 }), '::::')
    expect(odd).toContain('No preview port')
  })
})

describe('workshop mission UI', () => {
  it('renders the mission bar, the changes tab, the relay form, and the preview controls', () => {
    const page = renderWorkshopPage(toolView({ previewPort: 34567 }), 'http://localhost:8080')
    expect(page).toContain('id="mission-bar"')
    expect(page).toContain('id="mission-chips"')
    expect(page).toContain('id="pause-btn"')
    expect(page).toContain('id="tab-changes"')
    expect(page).toContain('id="commits"')
    expect(page).toContain('id="diff"')
    expect(page).toContain('id="relay-form"')
    expect(page).toContain('id="relay-send"')
    expect(page).toContain('id="relay-badge"')
    expect(page).toContain('id="preview-reload"')
    expect(page).toContain('id="device-buttons"')
    expect(page).toContain('__ARTIFORK_MISSION_URL__')
    expect(page).toContain('__ARTIFORK_DIFF_URL__')
    expect(page).toContain('__ARTIFORK_EVENTS_URL__')
    expect(page).toContain('new EventSource(window.__ARTIFORK_EVENTS_URL__)')
    expect(page).toContain('applySnapshot')
    expect(page).toContain('loadCommits')
    expect(page).toContain('renderCode')
    expect(page).toContain('highlightLine')
  })

  it('still renders the preview stage controls for a ported tool', () => {
    const page = renderWorkshopPage(toolView({ previewPort: 34567 }), 'http://localhost:8080')
    expect(page).toContain('id="preview-viewport"')
    expect(page).toContain('src="http://localhost:34567"')
  })
})

describe('GOAL_TEMPLATES', () => {
  it('offers only valid goal contracts', () => {
    expect(GOAL_TEMPLATES.length).toBeGreaterThan(0)
    for (const template of GOAL_TEMPLATES) {
      const parsed = parseGoal(template.goal)
      expect(parsed.milestones.length).toBeGreaterThan(0)
      expect(parsed.criteria.length).toBeGreaterThan(0)
    }
  })
})

describe('renderProjectsPage badges', () => {
  const view = (tool: ToolView): ProjectsViewModel => ({
    projects: [{ name: 'suite', tools: [tool] }],
    skipped: [],
    generatedAt: '2026-01-01T00:00:00.000Z',
  })

  it('shows the relay badge and the in-progress pulse', () => {
    const page = renderProjectsPage(view(toolView({ status: 'in-progress', pendingInbox: 2, pendingOutbox: 1 })))
    expect(page).toContain('class="pulse"')
    expect(page).toContain('\u2709 3')
    expect(page).toContain('goal-input')
    expect(page).toContain('id="templates"')
    expect(page).toContain('__ARTIFORK_TEMPLATES__')
    expect(page).toContain('__ARTIFORK_VIEW__')
    expect(page).toContain('__ARTIFORK_PROJECTS_JSON__')
    expect(page).toContain('?tab=code')
    const skilled = renderProjectsPage(view(toolView({ name: 'wrench', skills: ['git-discipline', 'vitest-lane'] })))
    expect(skilled).toContain('title="git-discipline, vitest-lane"')
    expect(skilled).toContain('\u{1F9E9} 2')
    expect(page).toContain('data-tool=')
    expect(page).toContain('id="birth-error"')
  })

  it('shows neither for a quiet complete tool', () => {
    const page = renderProjectsPage(view(toolView({ status: 'complete' })))
    const section = /<section class="project">[\s\S]*?<\/section>/.exec(page)
    expect(section).not.toBeNull()
    expect(section![0]).not.toContain('class="pulse"')
    expect(section![0]).not.toContain('\u2709')
  })

  it('embeds a syntactically valid inline script on every surface page', () => {
    for (const page of [renderProjectsPage(view(toolView({}))), renderWorkshopPage(toolView({ previewPort: 34567 }), 'http://localhost:8080')]) {
      const script = /<script>([\s\S]*?)<\/script>/.exec(page)
      expect(script).not.toBeNull()
      expect(() => new Function(script![1]!)).not.toThrow()
    }
  })

  it('links the sibling clones of one project in the workshop header', () => {
    const middle = renderWorkshopPage(toolView({ name: 'b', project: 'suite' }), 'http://localhost:8080', undefined, { prev: 'a', next: 'c' })
    expect(middle).toContain('title="previous clone in this project"')
    expect(middle).toContain('title="next clone in this project"')
    expect(middle).toContain('href="/factory/tools/a"')
    expect(middle).toContain('href="/factory/tools/c"')
    const only = renderWorkshopPage(toolView({ name: 'solo', project: 'suite' }), 'http://localhost:8080')
    expect(only).not.toContain('previous clone in this project')
    expect(only).not.toContain('next clone in this project')
  })

  it('marks every clone as exposed to external agents through the factory mcp', () => {
    expect(renderWorkshopPage(toolView({ name: 'wrench' }), 'http://localhost:8080')).toContain('mcp: clone_wrench')
    expect(renderWorkshopPage(toolView({ name: 'my.tool' }), 'http://localhost:8080')).toContain('mcp: clone_my_tool')
  })

  it('shows the clone\'s birth skills and the notify control in the workshop', () => {
    const skilled = renderWorkshopPage(toolView({ name: 'wrench', skills: ['git-discipline'] }), 'http://localhost:8080')
    expect(skilled).toContain('skills: 1')
    expect(skilled).toContain('title="git-discipline"')
    const bare = renderWorkshopPage(toolView({ name: 'wrench' }), 'http://localhost:8080')
    expect(bare).toContain('skills: 0')
    expect(bare).toContain('no rehearsed skills at birth')
    expect(bare).toContain('id="notify-btn"')
    expect(bare).toContain('Notification.requestPermission')
    expect(bare).toContain('new Notification(baseTitle')
  })

  it('opens the workshop directly on the requested tab', () => {
    expect(renderWorkshopPage(toolView({}), 'http://localhost:8080')).toContain('URLSearchParams')
    expect(renderWorkshopPage(toolView({}), 'http://localhost:8080')).toContain('requestedTab')
  })

  it('flags the litter race and pending skill proposals on the row and the workshop', () => {
    const page = renderProjectsPage(view(toolView({ litter: { base: 'widget', rank: 1, size: 3 }, pendingProposals: 2 })))
    expect(page).toContain('racing 3 same-goal siblings')
    expect(page).toContain('\u{1F3C1} 1/3')
    expect(page).toContain('\u{1F9EA} 2')
    expect(page).toContain('skill proposals waiting to be distilled')
    const shop = renderWorkshopPage(toolView({ litter: { base: 'widget', rank: 2, size: 3 }, pendingProposals: 1 }), 'http://localhost:8080')
    expect(shop).toContain('racing 3 same-goal siblings')
    expect(shop).toContain('id="promote-btn"')
    expect(shop).toContain('__ARTIFORK_RELAY_URL__.replace')
  })

  it('flags a down preview on the row and arms the wake control in the workshop', () => {
    const page = renderProjectsPage(view(toolView({ health: 'down' })))
    expect(page).toContain('\u{1F534} down')
    expect(renderProjectsPage(view(toolView({ health: 'up' })))).not.toContain('\u{1F534} down')
    const shop = renderWorkshopPage(toolView({ health: 'down', previewPort: 34567 }), 'http://localhost:8080')
    expect(shop).toContain('\u{1F534} preview down')
    expect(shop).toContain('__ARTIFORK_REPAIR__')
    expect(shop).toContain('HEALTH ALERT for widget')
    expect(shop).toContain('id="wake-btn"')
    const healthy = renderWorkshopPage(toolView({ health: 'up', previewPort: 34567 }), 'http://localhost:8080')
    expect(healthy).toContain('\u{1F7E2} preview up')
  })

  it('carries the adversarial challenge and the budget enforcement into the workshop', () => {
    const shop = renderWorkshopPage(toolView({ milestone: 2 }), 'http://localhost:8080')
    expect(shop).toContain('__ARTIFORK_CHALLENGE__')
    expect(shop).toContain('ADVERSARIAL PASS requested for widget')
    expect(shop).toContain('id="challenge-btn"')
    expect(shop).toContain('__ARTIFORK_BUDGET_REASON__')
    expect(shop).toContain('budgetBtn.hidden')
    expect(shop).toContain('id="budget-btn"')
    expect(shop).toContain('id="wake-btn"')
  })

  it('paints every surface page with the shared dark theme', () => {
    for (const page of [renderProjectsPage(view(toolView({}))), renderWorkshopPage(toolView({ previewPort: 34567 }), 'http://localhost:8080'), renderSpawnResultPage({ name: 'wrench', project: 'main', clonePath: 'apps/wrench', port: 1 })]) {
      expect(page).toContain('repeating-conic-gradient')
      expect(page).toContain('--accent-deep')
      expect(page).toContain('--bg: #0b0d11')
    }
  })
})

describe('feature switches', () => {
  const view = (tool: ToolView): ProjectsViewModel => ({
    projects: [{ name: 'suite', tools: [tool] }],
    skipped: [],
    generatedAt: '2026-01-01T00:00:00.000Z',
  })
  const ALL_OFF = resolveFeatures({ healthProbe: false, wakeMaker: false, challenge: false, budget: false, litters: false, skillBackflow: false, notifications: false })

  it('strips the optional controls from the projects page and birth form', () => {
    const page = renderProjectsPage(view(toolView({ skills: ['git-discipline'], pendingProposals: 2, litter: { base: 'widget', rank: 1, size: 3 }, health: 'down' })), ALL_OFF)
    expect(page).not.toContain('name="litter"')
    expect(page).not.toContain('name="max-attempts"')
    expect(page).not.toContain('name="max-minutes"')
    const section = /<section class="project">[\s\S]*?<\/section>/.exec(page)
    expect(section).not.toBeNull()
    expect(section![0]).not.toContain('racing 3 same-goal siblings')
    expect(section![0]).not.toContain('skill proposals waiting to be distilled')
    expect(page).toContain('__ARTIFORK_FEATURES__')
    expect(page).toContain('"litters":false')
  })

  it('strips the optional controls from the workshop page', () => {
    const page = renderWorkshopPage(toolView({ previewPort: 34567, health: 'down' }), 'http://localhost:8080', undefined, undefined, ALL_OFF)
    expect(page).not.toContain('id="notify-btn"')
    expect(page).not.toContain('id="promote-btn"')
    expect(page).not.toContain('id="budget-btn"')
    expect(page).not.toContain('id="challenge-btn"')
    expect(page).not.toContain('id="wake-btn"')
    expect(page).not.toContain('__ARTIFORK_CHALLENGE__')
    expect(page).not.toContain('__ARTIFORK_REPAIR__')
    expect(page).not.toContain('__ARTIFORK_BUDGET_REASON__')
    expect(page).not.toContain('challenge sent')
    expect(page).not.toContain('budgetBtn.hidden')
    expect(page).not.toContain('Notification.requestPermission')
    expect(page).not.toContain('skills:')
  })

  it('keeps the base surface untouched with every switch off', () => {
    const page = renderWorkshopPage(toolView({ previewPort: 34567 }), 'http://localhost:8080', undefined, undefined, ALL_OFF)
    expect(page).toContain('id="pause-btn"')
    expect(page).toContain('id="tab-code"')
    expect(page).toContain('id="tab-relay"')
    expect(page).toContain('relay-send')
    const script = /<script>([\s\S]*?)<\/script>/.exec(page)
    expect(script).not.toBeNull()
    expect(() => new Function(script![1]!)).not.toThrow()
  })
})

describe('siblingNames', () => {
  const projects = [
    { name: 'suite', tools: [toolView({ name: 'a', project: 'suite' }), toolView({ name: 'b', project: 'suite' }), toolView({ name: 'c', project: 'suite' })] },
  ]

  it('reads the name-ordered neighbours inside the tool\'s project', () => {
    expect(siblingNames(projects, 'a')).toEqual({ prev: undefined, next: 'b' })
    expect(siblingNames(projects, 'b')).toEqual({ prev: 'a', next: 'c' })
    expect(siblingNames(projects, 'c')).toEqual({ prev: 'b', next: undefined })
  })

  it('answers empty for a tool outside every project', () => {
    expect(siblingNames(projects, 'ghost')).toEqual({ prev: undefined, next: undefined })
  })
})

describe('handleSpawnPost', () => {
  it('refuses to spawn from a clone checkout', async () => {
    const cloneRoot = join(workspace, 'clone-checkout')
    await mkdir(cloneRoot, { recursive: true })
    await writeFile(join(cloneRoot, SPAWN_RECORD_NAME), '{}\n')
    const deps = { repositoryPath: cloneRoot, appsDir: join(cloneRoot, 'apps'), spawn: async () => ({ record: { version: 1, sourceCommit: '', createdAt: '', goalSha256: '', homePath: '', port: 1 }, rehearsedSkills: [] }) }
    const response = await handleSpawnPost(deps, new Request('http://localhost/factory/tools', { method: 'POST', body: new FormData() }))
    expect(response.status).toBe(403)
    expect(await response.text()).toContain('Only the mother')
  })

  it('answers 400 with the validation message for an invalid form', async () => {
    const deps = { repositoryPath: workspace, appsDir: join(workspace, 'apps-birth'), spawn: async () => { throw new Error('never') } }
    const form = new FormData()
    form.set('name', '../escape')
    form.set('goal', 'x')
    const response = await handleSpawnPost(deps, new Request('http://localhost/factory/tools', { method: 'POST', body: form }))
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('tool name')
  })

  it('answers 500 with the spawn failure message', async () => {
    const deps = { repositoryPath: workspace, appsDir: join(workspace, 'apps-birth'), spawn: async () => { throw new Error('checkout is dirty') } }
    const form = new FormData()
    form.set('name', 'widget')
    form.set('goal', '# Goal')
    const response = await handleSpawnPost(deps, new Request('http://localhost/factory/tools', { method: 'POST', body: form }))
    expect(response.status).toBe(500)
    expect(await response.text()).toContain('checkout is dirty')
  })

  it('spawns with and without a project and renders the result page', async () => {
    const apps = join(workspace, 'apps-birth')
    const seen: { name?: string; project?: string; target?: string }[] = []
    const deps = {
      repositoryPath: workspace,
      appsDir: apps,
      spawn: async (options: { targetPath: string; project?: string }) => {
        seen.push({ project: options.project, target: options.targetPath })
        return { record: { version: 1, sourceCommit: 'a'.repeat(40), createdAt: '', goalSha256: 'b'.repeat(64), homePath: '', port: 40001 }, rehearsedSkills: [] }
      },
    }
    const withProject = new FormData()
    withProject.set('name', 'widget')
    withProject.set('project', 'suite')
    withProject.set('goal', '# Goal')
    const first = await handleSpawnPost(deps, new Request('http://localhost/factory/tools', { method: 'POST', body: withProject }))
    expect(first.status).toBe(200)
    expect(await first.text()).toContain('widget is born')
    const withoutProject = new FormData()
    withoutProject.set('name', 'lone')
    withoutProject.set('goal', '# Goal')
    const second = await handleSpawnPost(deps, new Request('http://localhost/factory/tools', { method: 'POST', body: withoutProject }))
    expect(second.status).toBe(200)
    expect(seen[0]).toEqual({ project: 'suite', target: join(apps, 'widget') })
    expect(seen[1]).toEqual({ target: join(apps, 'lone') })
  })

  it('forges a litter of same-goal siblings and writes the budget file', async () => {
    const apps = join(workspace, 'apps-litter')
    const seen: string[] = []
    const deps = {
      repositoryPath: workspace,
      appsDir: apps,
      spawn: async (options: { targetPath: string }) => {
        seen.push(basename(options.targetPath))
        await mkdir(join(options.targetPath, '.mutation-home'), { recursive: true })
        return { record: { version: 1, sourceCommit: 'a'.repeat(40), createdAt: '', goalSha256: 'b'.repeat(64), homePath: '.mutation-home', port: 40000 + seen.length }, rehearsedSkills: [] }
      },
    }
    const form = new FormData()
    form.set('name', 'widget')
    form.set('goal', '# Goal')
    form.set('litter', '2')
    form.set('max-attempts', '5')
    const response = await handleSpawnPost(deps, new Request('http://localhost/factory/tools', { method: 'POST', body: form }))
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('A litter of 2 tools is born')
    expect(seen).toEqual(['widget-1', 'widget-2'])
    expect(JSON.parse(await readFile(join(apps, 'widget-1', '.mutation-home', 'BUDGET.json'), 'utf8'))).toEqual({ maxAttempts: 5 })
    expect(JSON.parse(await readFile(join(apps, 'widget-2', '.mutation-home', 'BUDGET.json'), 'utf8'))).toEqual({ maxAttempts: 5 })
  })
})

interface RegisteredRoute {
  kind: 'exact' | 'prefix'
  path: string
  resource: (request: Request) => Promise<Response>
}

interface FakeWeb {
  origin: string
  routes: Map<string, RegisteredRoute>
  disposed: number
}

function fakeWebServer(origin = 'http://localhost:8080'): { web: FakeWeb; service: unknown } {
  const web: FakeWeb = { origin, routes: new Map(), disposed: 0 }
  const service = {
    getOrigin: () => web.origin,
    register: (route: RegisteredRoute) => {
      web.routes.set(route.path, route)
      return () => {
        web.disposed += 1
        web.routes.delete(route.path)
      }
    },
  }
  return { web, service }
}

function fakeCtx(service: unknown): Context {
  return { webServer: service, connection: { requestRejection: () => undefined } } as unknown as Context
}

describe('registerProjectsWeb', () => {
  it('registers the four routes and disposes them together', async () => {
    const apps = join(workspace, 'served-apps')
    const { web, service } = fakeWebServer()
    const dispose = registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    expect([...web.routes.keys()]).toEqual([PROJECTS_JSON_PATH, PROJECTS_PAGE_PATH, WORKSHOP_NEW_PATH, WORKSHOP_PREFIX_PATH])

    const json = await web.routes.get(PROJECTS_JSON_PATH)!.resource(new Request(`http://localhost${PROJECTS_JSON_PATH}`))
    expect(json.status).toBe(200)
    expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8')
    const body = await json.json() as { projects: { name: string; tools: { name: string; previewHref?: string }[] }[] }
    expect(body.projects.find(project => project.name === 'suite')?.tools[0]?.previewHref).toBe('http://localhost:34567')

    const page = await web.routes.get(PROJECTS_PAGE_PATH)!.resource(new Request(`http://localhost${PROJECTS_PAGE_PATH}`))
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await page.text()).toContain('Artifork projects')

    dispose()
    expect(web.disposed).toBe(4)
    expect(web.routes.size).toBe(0)
  })

  it('refuses rejected requests before any scan runs, on every route', async () => {
    const { web, service } = fakeWebServer()
    const ctx = { webServer: service, connection: { requestRejection: () => 403 } } as unknown as Context
    registerProjectsWeb(ctx, { repositoryPath: workspace, appsDir: join(workspace, 'never-read') })
    for (const path of [PROJECTS_JSON_PATH, PROJECTS_PAGE_PATH, WORKSHOP_PREFIX_PATH]) {
      const response = await web.routes.get(path)!.resource(new Request(`http://localhost${path}`))
      expect(response.status).toBe(403)
    }
  })

  it('serves the workshop, the tree, and files over the prefix route', async () => {
    const apps = join(workspace, 'served-apps')
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })

    const workshop = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool`))
    expect(workshop.status).toBe(200)
    expect(await workshop.text()).toContain('served-tool')

    const tree = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/tree`))
    expect(tree.status).toBe(200)
    const treeBody = await tree.json() as { name: string; entries: { path: string }[] }
    expect(treeBody.name).toBe('served-tool')
    expect(treeBody.entries.map(entry => entry.path)).toContain('hello.txt')

    const file = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/file?path=${encodeURIComponent('hello.txt')}`))
    expect(file.status).toBe(200)
    expect((await file.json() as { content: string }).content).toBe('hello world')

    const refused = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/file?path=${encodeURIComponent('../escape')}`))
    expect(refused.status).toBe(400)

    const missing = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/file`))
    expect(missing.status).toBe(400)

    const unknown = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/vibes`))
    expect(unknown.status).toBe(404)
  })

  it('serves the relay peek without consuming either mailbox', async () => {
    const apps = join(workspace, 'served-apps')
    const tool = join(apps, 'served-tool')
    await sendCloneReply(tool, 'M1 is green', undefined)
    await sendMotherMessage(tool, 'steer toward M2', undefined)
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    const route = web.routes.get(WORKSHOP_PREFIX_PATH)!
    const first = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`))
    expect(first.status).toBe(200)
    const body = await first.json() as { tool: string; inbox: { text: string }[]; outbox: { text: string }[] }
    expect(body.tool).toBe('served-tool')
    expect(body.inbox.map(message => message.text)).toEqual(['steer toward M2'])
    expect(body.outbox.map(message => message.text)).toEqual(['M1 is green'])
    // peeking never consumes: a second look sees the same pending traffic
    const second = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`))
    const again = await second.json() as { inbox: unknown[]; outbox: unknown[] }
    expect(again.inbox.length).toBe(1)
    expect(again.outbox.length).toBe(1)
    const unknown = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/relay`))
    expect(unknown.status).toBe(404)
    await rm(join(tool, MUTATION_HOME_NAME, 'relay'), { recursive: true, force: true })
  })

  it('sends a mother message through the relay POST and refuses bad bodies', async () => {
    const apps = join(workspace, 'served-apps')
    const toolPath = join(apps, 'served-tool')
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    const route = web.routes.get(WORKSHOP_PREFIX_PATH)!
    const send = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'steer toward M2' }) }))
    expect(send.status).toBe(200)
    expect(await send.json() as { tool: string; message: { text: string } }).toMatchObject({ tool: 'served-tool', message: { text: 'steer toward M2' } })
    const peek = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`))
    expect(((await peek.json() as { inbox: { text: string }[] }).inbox).map(message => message.text)).toContain('steer toward M2')
    const malformed = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`, { method: 'POST', body: 'not json' }))
    expect(malformed.status).toBe(400)
    const nonString = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 5 }) }))
    expect(nonString.status).toBe(400)
    const empty = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '   ' }) }))
    expect(empty.status).toBe(400)
    const method = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`, { method: 'PUT' }))
    expect(method.status).toBe(405)
    const ghost = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'x' }) }))
    expect(ghost.status).toBe(404)
    await rm(join(toolPath, MUTATION_HOME_NAME, 'relay'), { recursive: true, force: true })
  })

  it('peeks pending skill proposals on the relay GET and distills them on POST', async () => {
    const apps = join(workspace, 'served-apps')
    const toolPath = join(apps, 'served-tool')
    await mkdir(join(toolPath, SKILL_PROPOSALS_DIR_NAME), { recursive: true })
    await writeFile(join(toolPath, SKILL_PROPOSALS_DIR_NAME, 'port-picking.md'), 'name: port-picking\n')
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    const route = web.routes.get(WORKSHOP_PREFIX_PATH)!
    const peek = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/relay`))
    expect((await peek.json() as { proposals: { topic: string; name: string }[] }).proposals).toEqual([{ topic: 'port-picking', name: 'port-picking' }])
    const distill = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/skills`, { method: 'POST' }))
    expect(distill.status).toBe(200)
    const body = await distill.json() as { tool: string; results: { topic: string; result: string }[] }
    expect(body.tool).toBe('served-tool')
    expect(body.results).toEqual([{ topic: 'port-picking', result: 'promoted' }])
    expect(await readFile(join(workspace, REHEARSAL_SKILLS_DIR_NAME, 'port-picking.md'), 'utf8')).toContain('name: port-picking')
    const skillsPeek = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/skills`))
    expect((await skillsPeek.json() as { proposals: unknown[] }).proposals).toEqual([])
    const ghost = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/skills`, { method: 'POST' }))
    expect(ghost.status).toBe(404)
    const method = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/skills`, { method: 'PUT' }))
    expect(method.status).toBe(405)
    await rm(join(workspace, REHEARSAL_SKILLS_DIR_NAME), { recursive: true, force: true })
    await rm(join(toolPath, SKILL_PROPOSALS_DIR_NAME), { recursive: true, force: true })
  })

  it('serves the mission panel data for a spawned tool', async () => {
    const apps = join(workspace, 'served-apps')
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    const route = web.routes.get(WORKSHOP_PREFIX_PATH)!
    const mission = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/mission`))
    expect(mission.status).toBe(200)
    const body = await mission.json() as { tool: string; paused: boolean; milestonesTotal: number; milestones: { id: number; status: string }[]; commits: { subject: string }[] }
    expect(body.tool).toBe('served-tool')
    expect(body.paused).toBe(false)
    expect(body.milestonesTotal).toBe(1)
    expect(body.milestones[0]).toEqual({ id: 1, title: 'Engine', status: 'current' })
    expect(body.commits.length).toBeGreaterThan(0)
    const ghost = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/mission`))
    expect(ghost.status).toBe(404)
  })

  it('serves the working diff against the last green commit', async () => {
    const apps = join(workspace, 'served-apps')
    const toolPath = join(apps, 'served-tool')
    await writeFile(join(toolPath, 'hello.txt'), 'hello world, changed')
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    const route = web.routes.get(WORKSHOP_PREFIX_PATH)!
    const diff = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/diff`))
    expect(diff.status).toBe(200)
    const body = await diff.json() as { tool: string; from: string; patch: string }
    expect(body.tool).toBe('served-tool')
    expect(body.from).toBe(await git(toolPath, ['rev-parse', 'HEAD']))
    expect(body.patch).toContain('+hello world, changed')
    const ghost = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/diff`))
    expect(ghost.status).toBe(404)
    await git(toolPath, ['checkout', '--', 'hello.txt'])
  })

  it('pauses and resumes the loop through the human pause endpoints', async () => {
    const apps = join(workspace, 'served-apps')
    const toolPath = join(apps, 'served-tool')
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    const route = web.routes.get(WORKSHOP_PREFIX_PATH)!
    const paused = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/pause`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: ' need human eyes ' }) }))
    expect(paused.status).toBe(200)
    expect(await paused.json() as { tool: string; paused: boolean; reason: string }).toEqual({ tool: 'served-tool', paused: true, reason: 'need human eyes' })
    expect(await isPaused(toolPath)).toBe(true)
    const resumed = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/resume`, { method: 'POST' }))
    expect(resumed.status).toBe(200)
    expect(await resumed.json() as { tool: string; paused: boolean }).toEqual({ tool: 'served-tool', paused: false })
    expect(await isPaused(toolPath)).toBe(false)
    const malformed = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/pause`, { method: 'POST', body: 'not json' }))
    expect(malformed.status).toBe(400)
    const nonString = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/pause`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 7 }) }))
    expect(nonString.status).toBe(400)
    const empty = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/pause`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: '  ' }) }))
    expect(empty.status).toBe(400)
    const wrongMethod = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/pause`))
    expect(wrongMethod.status).toBe(405)
    const wrongResume = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/resume`))
    expect(wrongResume.status).toBe(405)
    const ghost = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/pause`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'x' }) }))
    expect(ghost.status).toBe(404)
    const ghostResume = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/resume`, { method: 'POST' }))
    expect(ghostResume.status).toBe(404)
  })

  it('streams the live snapshot channel over the events endpoint', async () => {
    const apps = join(workspace, 'served-apps')
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    const route = web.routes.get(WORKSHOP_PREFIX_PATH)!
    const ghost = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/events`))
    expect(ghost.status).toBe(404)
    const client = new AbortController()
    const events = await route.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool/events`, { signal: client.signal }))
    expect(events.status).toBe(200)
    expect(events.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(events.headers.get('cache-control')).toBe('no-store')
    const reader = events.body!.getReader()
    try {
      const decoder = new TextDecoder()
      let text = ''
      let snapshot: { mission: { milestones: unknown[] }; inbox: unknown[] } | undefined
      while (snapshot === undefined) {
        const { value, done } = await reader.read()
        if (done) break
        text += decoder.decode(value)
        const dataMatch = /^data: (.+)$/m.exec(text)
        if (dataMatch !== null) snapshot = JSON.parse(dataMatch[1]!) as typeof snapshot
      }
      expect(snapshot?.mission.milestones.length).toBeGreaterThan(0)
      expect(snapshot?.inbox).toEqual([])
    } finally {
      await reader.cancel()
      client.abort()
    }
  })

  it('counts pending relay traffic on the projects view', async () => {
    const apps = join(workspace, 'relay-view-apps')
    const toolPath = await toolFixture(apps, 'relay-tool', 'suite')
    await sendMotherMessage(toolPath, 'hello', undefined)
    await sendCloneReply(toolPath, 'hi', undefined)
    const view = await projectsView(apps)
    const tool = view.projects.flatMap(project => project.tools).find(entry => entry.name === 'relay-tool')
    expect(tool?.pendingInbox).toBe(1)
    expect(tool?.pendingOutbox).toBe(1)
    await toolFixture(apps, 'quiet-tool', 'suite')
    const quiet = await projectsView(apps)
    const quietTool = quiet.projects.flatMap(project => project.tools).find(entry => entry.name === 'quiet-tool')
    expect(quietTool?.pendingInbox).toBeUndefined()
    expect(quietTool?.pendingOutbox).toBeUndefined()
    await rm(join(toolPath, MUTATION_HOME_NAME, 'relay'), { recursive: true, force: true })
  })

  it('serves the workshop on the dedicated session, created once', async () => {
    const apps = join(workspace, 'served-apps')
    const created: string[] = []
    const sessions = {
      create: async () => {
        const id = `sess-${String(created.length + 1)}`
        created.push(id)
        return { sessionId: id }
      },
      rename: async () => undefined,
    }
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps, sessions })
    const first = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool`))
    expect(first.status).toBe(200)
    expect(await first.text()).toContain('src="/?session=sess-1"')
    const second = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}served-tool`))
    expect(await second.text()).toContain('src="/?session=sess-1"')
    expect(created).toEqual(['sess-1'])
    const mapping = JSON.parse(await readFile(join(apps, 'served-tool', MUTATION_HOME_NAME, TOOL_SESSION_NAME), 'utf8')) as { sessionId: string }
    expect(mapping.sessionId).toBe('sess-1')
  })

  it('serves the birth form through the registered exact route on POST', async () => {
    const apps = join(workspace, 'birth-route-apps')
    await mkdir(apps, { recursive: true })
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps, spawn: async () => ({ record: { version: 1, sourceCommit: 'a'.repeat(40), createdAt: '', goalSha256: 'b'.repeat(64), homePath: '', port: 40002 }, rehearsedSkills: [] }) })
    const form = new FormData()
    form.set('name', 'born-here')
    form.set('goal', '# Goal')
    const response = await web.routes.get(WORKSHOP_NEW_PATH)!.resource(new Request(`http://localhost${WORKSHOP_NEW_PATH}`, { method: 'POST', body: form }))
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('born-here is born')
  })

  it('answers 404 for unknown tools on every tool route and 405 for GET on the birth form', async () => {
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: join(workspace, 'never-read') })
    const workshop = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost`))
    const tree = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/tree`))
    const file = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}ghost/file?path=x`))
    const birth = await web.routes.get(WORKSHOP_NEW_PATH)!.resource(new Request(`http://localhost${WORKSHOP_NEW_PATH}`))
    expect(workshop.status).toBe(404)
    expect(tree.status).toBe(404)
    expect(file.status).toBe(404)
    expect(birth.status).toBe(405)
  })

  it('answers 404 when a named tool exists but its state cannot be derived', async () => {
    const apps = join(workspace, 'sealed-apps')
    await mkdir(join(apps, 'sealed-tool'), { recursive: true })
    await writeFile(join(apps, 'sealed-tool', SPAWN_RECORD_NAME), '{}\n')
    const { web, service } = fakeWebServer()
    registerProjectsWeb(fakeCtx(service), { repositoryPath: workspace, appsDir: apps })
    const workshop = await web.routes.get(WORKSHOP_PREFIX_PATH)!.resource(new Request(`http://localhost${WORKSHOP_PREFIX_PATH}sealed-tool`))
    expect(workshop.status).toBe(404)
    expect(await workshop.text()).toContain('could not be derived')
  })
})

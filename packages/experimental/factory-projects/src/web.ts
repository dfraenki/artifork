/**
 * The factory-projects web surface: when the composition runs the web GUI's
 * `webServer`, the plugin serves `GET /factory/projects` (the two-level home:
 * projects, each grouping its spawned tools with live status), the same facts
 * as JSON, the per-tool workshop at `GET /factory/tools/<name>` (chat pane on
 * the left, a Code/Preview/Relay toggle on the right), the tool's read-only
 * code tree and file content, the tool's pending relay traffic peek, and the
 * human-driven birth form `POST /factory/tools`
 * that turns the birth question ("what tool shall we build?") into a real
 * `spawn_and_mutate` clone inside the chosen project.
 * @module @artifork/experimental-factory-projects/web
 */

import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { IncomingMessage } from 'node:http'
import type { Context } from '@artifork/cordis'
import type {} from '@artifork/host-webserver'
import { REHEARSAL_SKILLS_DIR_NAME, SPAWN_RECORD_NAME, errorMessage, peekRelay, sendMotherMessage, spawnClone } from '@artifork/experimental-factory'
import { existsSync } from 'node:fs'
import type { AppStatus, PublishRecord, SkippedApp } from '@artifork/experimental-factory-catalog'
import { projectsView, previewHref, type ProjectView, type ProjectsViewModel, type ToolView } from './projects.ts'
import { ensureToolSession, type SessionsController } from './sessions.ts'
import { buildMission, clearHumanPause, diffSinceGreen, setHumanPause } from './mission.ts'
import { TOOL_EVENTS_HEADERS, createToolEventStream } from './events.ts'
import { DEFAULT_FEATURES, resolveFeatures, type FeatureOverrides, type Features } from './features.ts'
import { budgetPauseReason, challengeMessage, repairMessage } from './prompts.ts'
import { listSkillProposals, promoteSkillProposal } from './skills.ts'

/** The HTML projects home path. */
export const PROJECTS_PAGE_PATH = '/factory/projects'

/** The JSON projects path. */
export const PROJECTS_JSON_PATH = '/factory/projects.json'

/** The prefix of every per-tool route (workshop, tree, file). */
export const WORKSHOP_PREFIX_PATH = '/factory/tools/'

/** The birth form's target: POST turns the birth question into a clone. */
export const WORKSHOP_NEW_PATH = '/factory/tools'

/**
 * The spawned-application name pattern shared with the factory's own spawn
 * validation: tool and project names must be safe directory names.
 */
export const SAFE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/

/** Directories the code tree never descends into (heavy or private to the clone). */
export const TREE_SKIP_NAMES = new Set(['.git', '.mutation-home', '.rehearsal-home', 'node_modules'])

/** Maximum depth the code tree descends to. */
export const TREE_MAX_DEPTH = 6

/** Maximum entries one code tree returns before truncating. */
export const TREE_MAX_ENTRIES = 500

/** Maximum bytes one served file may carry; larger files refuse politely. */
export const FILE_MAX_BYTES = 512 * 1024

/** Escape a value for safe interpolation into HTML text and attribute contexts. */
export function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** The status glyph a tool row shows: green, mutating, or paused. */
export function statusGlyph(status: AppStatus): string {
  return status === 'complete' ? '\u{1F7E9}' : status === 'paused' ? '\u23F8' : '\u{1F7E6}'
}

/** One tool row on the projects page: glyph, name, milestones, and buttons. */
function renderToolRow(tool: ToolView, features: Features): string {
  const preview = tool.previewHref === undefined
    ? ''
    : ` <a class="btn" href="${escapeHtml(tool.previewHref)}" target="_blank" rel="noopener">\u{1F310} preview</a>`
  const publish = tool.publish === undefined
    ? ''
    : ` <span class="muted">${escapeHtml(tool.publish.decision)} (${escapeHtml(tool.publish.target)})</span>`
  const skills = !features.skillBackflow || tool.skills === undefined
    ? ''
    : ` <span class="muted" title="${escapeHtml(tool.skills.join(', '))}">\u{1F9E9} ${String(tool.skills.length)}</span>`
  const litter = !features.litters || tool.litter === undefined
    ? ''
    : ` <span class="muted" title="racing ${String(tool.litter.size)} same-goal siblings">\u{1F3C1} ${String(tool.litter.rank)}/${String(tool.litter.size)}</span>`
  const proposals = !features.skillBackflow || (tool.pendingProposals ?? 0) === 0
    ? ''
    : ` <a class="btn badge" href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}" title="skill proposals waiting to be distilled">\u{1F9EA} ${String(tool.pendingProposals)}</a>`
  const health = tool.health === 'down'
    ? ` <a class="btn badge" href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}" title="preview app not responding; wake its maker">\u{1F534} down</a>`
    : ''
  const pending = (tool.pendingInbox ?? 0) + (tool.pendingOutbox ?? 0)
  const relayBadge = pending === 0
    ? ''
    : ` <a class="btn badge" href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}" title="pending relay messages">\u2709 ${String(pending)}</a>`
  const pulse = tool.status === 'in-progress' ? '<span class="pulse" aria-hidden="true"></span> ' : ''
  return [
    `<li class="tool" data-tool="${escapeHtml(tool.name)}">`,
    `${pulse}${statusGlyph(tool.status)} <a href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}">\u{1F4AC} <strong>${escapeHtml(tool.name)}</strong></a>`,
    ` <a class="btn" href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}?tab=code" title="browse the clone's files">&lt;/&gt; code</a>`,
    ` <span class="muted">M${tool.milestone}/${tool.milestonesTotal} \u00b7 green at ${escapeHtml(tool.lastGreenCommit.slice(0, 12))}</span>`,
    `${health}${litter}${skills}${publish}${preview}${proposals}${relayBadge}`,
    '</li>',
  ].join('')
}

/** One project section: its name and its tools' rows. */
function renderProjectSection(project: ProjectView, features: Features): string {
  return [
    '<section class="project">',
    `<h2>${escapeHtml(project.name)}</h2>`,
    `<ul>${project.tools.map(tool => renderToolRow(tool, features)).join('')}</ul>`,
    '</section>',
  ].join('')
}

/** One pre-written mutation goal the birth form offers as a starting point. */
export interface GoalTemplate {
  /** The template's button label. */
  readonly name: string
  /** The full goal markdown the button fills in. */
  readonly goal: string
}

/** The birth form's one-click starting points; every one is a valid goal contract. */
export const GOAL_TEMPLATES: readonly GoalTemplate[] = [
  {
    name: 'Landing page',
    goal: [
      '## Milestones',
      '',
      '- M1: Structure',
      '- M2: Style',
      '',
      '## Acceptance criteria',
      '',
      '- M1: `test -f index.html` the page ships an index.html',
      '- M2: `grep -q "<style" index.html` the page styles itself inline',
      '',
    ].join('\n'),
  },
  {
    name: 'Todo API',
    goal: [
      '## Milestones',
      '',
      '- M1: Server',
      '- M2: API',
      '',
      '## Acceptance criteria',
      '',
      '- M1: `test -f server.mjs` the server entry exists',
      '- M2: `node --check server.mjs` the server parses',
      '',
    ].join('\n'),
  },
  {
    name: 'CLI tool',
    goal: [
      '## Milestones',
      '',
      '- M1: Entry',
      '- M2: Polish',
      '',
      '## Acceptance criteria',
      '',
      '- M1: `test -f cli.mjs` the CLI entry exists',
      '- M2: `node --check cli.mjs` the CLI parses',
      '',
    ].join('\n'),
  },
]

/** The shared visual language of every projects-surface page: dark panels, blue accent, checkered spine. */
export const SURFACE_CSS = [
  ':root { --bg: #0b0d11; --panel: #151920; --card: #1b2027; --line: #262c36; --text: #e8ebf0; --muted: #8b93a1; --accent: #2f7cf6; --accent-deep: #0066cc; }',
  'html { background: var(--bg); }',
  'body { font-family: system-ui, sans-serif; color: var(--text); }',
  'body::before { content: ""; position: fixed; left: 0; top: 0; bottom: 0; width: 14px; background: repeating-conic-gradient(var(--accent-deep) 0% 25%, #000 0% 50%); background-size: 10px 10px; z-index: 10; }',
  'a { color: var(--accent); }',
  '.muted { color: var(--muted); }',
  '.btn { border: 1px solid var(--line); border-radius: 999px; padding: 0.05rem 0.6rem; font-size: 0.8rem; text-decoration: none; background: var(--panel); color: var(--text); }',
  '.btn:hover { border-color: var(--accent); color: var(--accent); }',
  '.badge { background: var(--accent-deep); border-color: var(--accent-deep); color: #fff; }',
  '.pulse { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 6px var(--accent); animation: pulse 1.6s ease-in-out infinite; }',
  '@keyframes pulse { 50% { opacity: 0.25; } }',
]

/** The birth form: the "what tool shall we build?" question as fields. */
export function birthFormHtml(features: Features = DEFAULT_FEATURES): string {
  return [
  '<section class="birth">',
  '<h2>Forge a new tool</h2>',
  '<p class="muted">Answer the birth question: which project receives it, what the tool is called, and the full mutation goal. Spawning clones the whole factory checkout, so the first response can take minutes.</p>',
  '<form method="post" action="' + WORKSHOP_NEW_PATH + '">',
  '<label>Tool name <input name="name" required pattern="[A-Za-z0-9._-]+"></label>',
  '<label>Project <input name="project" pattern="[A-Za-z0-9._-]+" placeholder="defaults to the tool\'s own project"></label>',
  '<label>Mutation goal (Markdown, milestones + acceptance criteria) <textarea name="goal" id="goal-input" rows="8" required></textarea></label>',
  ...(features.litters ? ['<label>Litter: how many siblings race this same goal (optional, 1-5) <input name="litter" type="number" min="1" max="5" placeholder="1"></label>'] : []),
  ...(features.budget ? [
  '<label>Budget: max attempts per milestone (optional) <input name="max-attempts" type="number" min="1" placeholder="unbounded"></label>',
  '<label>Budget: max minutes from birth (optional) <input name="max-minutes" type="number" min="1" placeholder="unbounded"></label>',
  ] : []),
  '<div id="templates" class="templates"></div>',
  '<div id="goal-stats" class="muted" aria-live="polite"></div>',
  '<div id="birth-error" class="birth-error" hidden></div>',
  '<button type="submit">Spawn tool</button>',
  '</form>',
  '</section>',
  ].join('')
}

/** Render the projects view as one self-contained HTML page; every value is escaped. */
export function renderProjectsPage(view: ProjectsViewModel, features: Features = DEFAULT_FEATURES): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Artifork projects</title>',
    '<style>',
    ...SURFACE_CSS,
    'body { margin: 2rem auto 2rem 2.6rem; max-width: 46rem; padding: 0 1rem; }',
    'h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin-bottom: 0.2rem; }',
    '.muted { font-size: 0.9rem; }',
    'ul { list-style: none; padding: 0; }',
    '.tool { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 0.55rem 0.85rem; margin: 0.5rem 0; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }',
    '.tool a { text-decoration: none; }',
    '.birth { margin-top: 2rem; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 1rem 1.25rem; }',
    '.birth-error { color: #e5534b; margin: 0.4rem 0; }',
    '.birth label { display: block; margin: 0.6rem 0; }',
    '.birth input, .birth textarea { width: 100%; box-sizing: border-box; font: inherit; background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 8px; padding: 0.35rem 0.6rem; }',
    '.birth input:focus, .birth textarea:focus { outline: none; border-color: var(--accent); }',
    '.birth button[type="submit"] { font: inherit; font-size: 0.9rem; margin-top: 0.4rem; padding: 0.35rem 1.2rem; border-radius: 999px; border: 1px solid var(--accent); background: var(--accent); color: #fff; cursor: pointer; }',
    '.birth button[type="submit"]:disabled { opacity: 0.6; cursor: wait; }',
    '.templates { display: flex; gap: 0.5rem; flex-wrap: wrap; margin: 0.4rem 0; }',
    '.templates button { font: inherit; font-size: 0.8rem; padding: 0.15rem 0.7rem; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); color: var(--text); cursor: pointer; }',
    '.templates button:hover { border-color: var(--accent); color: var(--accent); }',
    '</style>',
    '</head>',
    '<body>',
    '<h1>Artifork projects</h1>',
    '<p class="muted">Every project is one factory: the tools born inside it. JSON: <a href="' + PROJECTS_JSON_PATH + '">/factory/projects.json</a> \u00b7 catalog: <a href="/factory/catalog">/factory/catalog</a></p>',
    view.projects.length === 0
      ? '<p class="muted">No projects yet: spawn the first tool below, or ask the mother for <code>spawn_and_mutate</code>.</p>'
      : view.projects.map(project => renderProjectSection(project, features)).join(''),
    view.skipped.length === 0 ? '' : `<h2>Skipped</h2><ul>${view.skipped.map(item => `<li><code>${escapeHtml(item.name)}</code> skipped: ${escapeHtml(item.reason)}</li>`).join('')}</ul>`,
    birthFormHtml(features),
    '<script>',
    `window.__ARTIFORK_TEMPLATES__ = ${JSON.stringify(GOAL_TEMPLATES)};`,
    `window.__ARTIFORK_VIEW__ = ${JSON.stringify(view).replaceAll('<', '\\u003c')};`,
    `window.__ARTIFORK_PROJECTS_JSON__ = ${JSON.stringify(PROJECTS_JSON_PATH)};`,
    `window.__ARTIFORK_WORKSHOP_PREFIX__ = ${JSON.stringify(WORKSHOP_PREFIX_PATH)};`,
    `window.__ARTIFORK_FEATURES__ = ${JSON.stringify(features)};`,
    'const goalInput = document.getElementById("goal-input");',
    'const goalStats = document.getElementById("goal-stats");',
    'goalInput.oninput = () => {',
    '  const milestones = (goalInput.value.match(/^- M\\d+: /gm) ?? []).length;',
    '  const criteria = (goalInput.value.match(/^- M\\d+: `/gm) ?? []).length;',
    '  goalStats.textContent = milestones === 0 && criteria === 0 ? "" : milestones + " milestones \u00b7 " + criteria + " acceptance criteria" + (milestones > 0 && criteria === 0 ? " \u2014 add executable criteria: `- M1: command expectation`" : "");',
    '};',
    'const templates = document.getElementById("templates");',
    'templates.replaceChildren(...window.__ARTIFORK_TEMPLATES__.map(template => {',
    '  const button = document.createElement("button");',
    '  button.type = "button";',
    '  button.textContent = template.name;',
    '  button.onclick = () => { goalInput.value = template.goal; goalInput.oninput(); };',
    '  return button;',
    '}));',
    'goalInput.oninput();',
    'function esc(text) { return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\\\"", "&quot;"); }',
    'function rowHtml(tool) {',
    '  const pending = (tool.pendingInbox ?? 0) + (tool.pendingOutbox ?? 0);',
    '  const glyph = tool.status === "complete" ? "\\u{1F7E9}" : tool.status === "paused" ? "\\u23F8" : "\\u{1F7E6}";',
    '  const pulse = tool.status === "in-progress" ? \'<span class="pulse" aria-hidden="true"></span> \' : "";',
    '  const href = window.__ARTIFORK_WORKSHOP_PREFIX__ + encodeURIComponent(tool.name);',
    '  const publish = tool.publish === undefined ? "" : \' <span class="muted">\' + esc(tool.publish.decision) + " (" + esc(tool.publish.target) + ")</span>";',
    '  const preview = tool.previewHref === undefined ? "" : " <a class=\\"btn\\" href=\\"" + esc(tool.previewHref) + "\\" target=\\"_blank\\" rel=\\"noopener\\">\\u{1F310} preview</a>";',
    '  const badge = pending === 0 ? "" : " <a class=\\"btn badge\\" href=\\"" + href + "\\" title=\\"pending relay messages\\">\\u2709 " + pending + "</a>";',
    '  const health = tool.health === "down" ? " <a class=\\"btn badge\\" href=\\"" + href + "\\" title=\\"preview app not responding; wake its maker\\">\\u{1F534} down</a>" : "";',
    '  const litter = tool.litter === undefined || !window.__ARTIFORK_FEATURES__.litters ? "" : " <span class=\\"muted\\" title=\\"racing " + tool.litter.size + " same-goal siblings\\">\\u{1F3C1} " + tool.litter.rank + "/" + tool.litter.size + "</span>";',
    '  const proposals = !window.__ARTIFORK_FEATURES__.skillBackflow || (tool.pendingProposals ?? 0) === 0 ? "" : " <a class=\\"btn badge\\" href=\\"" + href + "\\" title=\\"skill proposals waiting to be distilled\\">\\u{1F9EA} " + tool.pendingProposals + "</a>";',
    '  const skills = !window.__ARTIFORK_FEATURES__.skillBackflow || tool.skills === undefined ? "" : " <span class=\\"muted\\" title=\\"" + esc(tool.skills.join(", ")) + "\\">\\u{1F9E9} " + tool.skills.length + "</span>";',
    '  return "<li class=\\"tool\\">" + pulse + glyph + " <a href=\\"" + href + "\\">\\u{1F4AC} <strong>" + esc(tool.name) + "</strong></a> <span class=\\"muted\\">M" + tool.milestone + "/" + tool.milestonesTotal + " \\u00b7 green at " + esc(tool.lastGreenCommit.slice(0, 12)) + "</span>" + health + litter + skills + publish + preview + proposals + badge + "</li>";',
    '}',
    'const facts = view => JSON.stringify(view.projects.flatMap(project => project.tools.map(tool => [tool.name, tool.status, tool.milestone, tool.milestonesTotal, tool.lastGreenCommit, tool.pendingInbox ?? 0, tool.pendingOutbox ?? 0])));',
    'let seen = facts(window.__ARTIFORK_VIEW__);',
    'setInterval(async () => {',
    '  try {',
    '    const res = await fetch(window.__ARTIFORK_PROJECTS_JSON__);',
    '    if (!res.ok) return;',
    '    const next = await res.json();',
    '    const names = view => view.projects.flatMap(project => project.tools.map(tool => tool.name)).join(",");',
    '    if (names(next) !== names(window.__ARTIFORK_VIEW__)) { location.reload(); return; }',
    '    if (facts(next) === seen) return;',
    '    seen = facts(next);',
    '    for (const project of next.projects) {',
    '      for (const tool of project.tools) {',
    '        const row = document.querySelector("li[data-tool=\'" + tool.name + "\']");',
    '        if (row !== null) row.outerHTML = rowHtml(tool);',
    '      }',
    '    }',
    '  } catch (error) { /* transient scan races; the next tick retries */ }',
    '}, 10000);',
    'const form = document.querySelector("form");',
    'const errorBox = document.getElementById("birth-error");',
    'form.onsubmit = async event => {',
    '  event.preventDefault();',
    '  errorBox.hidden = true;',
    '  const button = form.querySelector("button[type=submit]");',
    '  button.disabled = true;',
    '  button.textContent = "forging \u2026 (clones the whole factory; minutes)";',
    '  try {',
    '    const res = await fetch(form.action, { method: "POST", body: new FormData(form) });',
    '    const text = await res.text();',
    '    if (res.ok) {',
    '      const doc = new DOMParser().parseFromString(text, "text/html");',
    '      document.body.replaceChildren(...doc.body.childNodes);',
    '      return;',
    '    }',
    '    const parsed = new DOMParser().parseFromString(text, "text/html");',
    '    const message = parsed.body.querySelector("p");',
    '    errorBox.textContent = message === null ? "birth refused (" + res.status + ")" : message.textContent;',
    '    errorBox.hidden = false;',
    '  } catch (error) {',
    '    errorBox.textContent = String(error);',
    '    errorBox.hidden = false;',
    '  } finally {',
    '    button.disabled = false;',
    '    button.textContent = "Spawn tool";',
    '  }',
    '};',
    '</script>',
    `<p class="muted">Generated ${escapeHtml(view.generatedAt)}</p>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** One code-tree entry: a directory or a file with its clone-relative path. */
export interface TreeEntry {
  /** Entry name within its parent directory. */
  readonly name: string
  /** Clone-relative path with `/` separators. */
  readonly path: string
  /** `dir` or `file`. */
  readonly type: 'dir' | 'file'
}

/** What the code tree endpoint returns: entries, sorted dirs-first, plus truncation. */
export interface TreeModel {
  /** The tool's name. */
  readonly name: string
  /** The tree entries. */
  readonly entries: readonly TreeEntry[]
  /** Whether the tree hit the entry budget and stopped early. */
  readonly truncated: boolean
}

/** Collect the clone's code tree read-only, dirs-first, skipping heavy directories. */
export async function buildTree(clonePath: string, signal?: AbortSignal): Promise<TreeModel> {
  const entries: TreeEntry[] = []
  let truncated = false
  const walk = async (relativeDir: string, depth: number): Promise<void> => {
    if (truncated || depth > TREE_MAX_DEPTH) return
    signal?.throwIfAborted()
    const absolute = join(clonePath, relativeDir)
    const dirents = await readdir(absolute, { withFileTypes: true }).catch((error: unknown): void => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
    if (dirents === undefined) return
    for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entries.length >= TREE_MAX_ENTRIES) {
        truncated = true
        return
      }
      const path = relativeDir.length === 0 ? dirent.name : `${relativeDir}/${dirent.name}`
      if (dirent.isDirectory()) {
        if (TREE_SKIP_NAMES.has(dirent.name)) continue
        entries.push({ name: dirent.name, path, type: 'dir' })
        await walk(path, depth + 1)
      } else if (dirent.isFile()) {
        entries.push({ name: dirent.name, path, type: 'file' })
      }
    }
  }
  await walk('', 1)
  return { name: '', entries, truncated }
}

/**
 * Resolve one clone-relative file path safely: rejects absolute paths, `..`
 * escapes, and anything leaving the clone root. Returns the absolute path or
 * undefined when the request is unsafe.
 */
export function safeToolFilePath(clonePath: string, relativePath: string): string | undefined {
  if (relativePath.length === 0 || relativePath.startsWith('/') || relativePath.includes('\0')) return undefined
  const absolute = resolve(clonePath, relativePath)
  return absolute === clonePath || absolute.startsWith(`${clonePath}${sep}`) ? absolute : undefined
}

/** What the file endpoint returns for one readable text file. */
export interface ToolFileModel {
  /** Clone-relative path with `/` separators. */
  readonly path: string
  /** The file's UTF-8 content. */
  readonly content: string
}

/** Read one clone file read-only, capped, refusing binary content. */
export async function readToolFile(clonePath: string, relativePath: string, signal?: AbortSignal): Promise<ToolFileModel> {
  const absolute = safeToolFilePath(clonePath, relativePath)
  if (absolute === undefined) throw new Error(`refusing to read ${JSON.stringify(relativePath)} outside the clone`)
  const info = await stat(absolute)
  if (!info.isFile()) throw new Error(`not a regular file: ${relativePath}`)
  if (info.size > FILE_MAX_BYTES) throw new Error(`file ${relativePath} exceeds the ${String(FILE_MAX_BYTES)}-byte read cap`)
  const content = await readFile(absolute, { encoding: 'utf8', signal })
  if (content.includes('\0')) throw new Error(`file ${relativePath} looks binary; the code view serves text only`)
  return { path: relativePath, content }
}

/** Parse one optional positive-integer form field; empty means unset. */
function parseOptionalInt(raw: FormDataEntryValue | null | undefined, label: string, max: number | undefined): number | undefined {
  if (typeof raw !== 'string' || raw.trim().length === 0) return undefined
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1 || (max !== undefined && value > max)) {
    throw new Error(max === undefined ? `${label} must be a positive integer` : `${label} must be a positive integer up to ${String(max)}`)
  }
  return value
}

/** Validate the birth form: a safe tool name, optional safe project and litter size, and a non-empty goal. */
export function validateSpawnForm(form: {
  readonly name: FormDataEntryValue | null
  readonly project: FormDataEntryValue | null
  readonly goal: FormDataEntryValue | null
  readonly litter?: FormDataEntryValue | null
  readonly maxAttempts?: FormDataEntryValue | null
  readonly maxMinutes?: FormDataEntryValue | null
}): { name: string; project?: string; goal: string; litter?: number; maxAttempts?: number; maxMinutes?: number } {
  const name = form.name
  if (typeof name !== 'string' || !SAFE_NAME_PATTERN.test(name) || name === '.' || name === '..') {
    throw new Error('tool name must match [A-Za-z0-9._-] and must not be "." or ".."')
  }
  const goal = form.goal
  if (typeof goal !== 'string' || goal.trim().length === 0) {
    throw new Error('the mutation goal must be a non-empty Markdown document')
  }
  const litter = parseOptionalInt(form.litter, 'litter', 5)
  const maxAttempts = parseOptionalInt(form.maxAttempts, 'max attempts', undefined)
  const maxMinutes = parseOptionalInt(form.maxMinutes, 'max minutes', undefined)
  const options = {
    ...(litter === undefined ? {} : { litter }),
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    ...(maxMinutes === undefined ? {} : { maxMinutes }),
  }
  const project = form.project
  if (typeof project === 'string' && project.trim().length > 0) {
    if (!SAFE_NAME_PATTERN.test(project) || project === '.' || project === '..') {
      throw new Error('project must match [A-Za-z0-9._-] and must not be "." or ".."')
    }
    return { name, project, goal, ...options }
  }
  return { name, goal, ...options }
}

/** Persist the birth form's budget limits into the clone's mutation home; no file when unbounded. */
export async function writeBudgetLimits(
  clonePath: string,
  homePath: string,
  limits: { readonly maxAttempts?: number; readonly maxMinutes?: number },
): Promise<void> {
  if (limits.maxAttempts === undefined && limits.maxMinutes === undefined) return
  const budget = {
    ...(limits.maxAttempts === undefined ? {} : { maxAttempts: limits.maxAttempts }),
    ...(limits.maxMinutes === undefined ? {} : { maxMinutes: limits.maxMinutes }),
  }
  await writeFile(join(clonePath, homePath, 'BUDGET.json'), `${JSON.stringify(budget)}\n`)
}

/** What a successful birth produced, for the result page. */
export interface SpawnResultView {
  /** The tool's name. */
  readonly name: string
  /** The project the tool joined. */
  readonly project: string
  /** The clone's absolute path. */
  readonly clonePath: string
  /** The reserved preview port. */
  readonly port: number
}

/** The options the web surface needs: where the factory lives and how clones spawn. */
export interface ProjectsWebOptions {
  readonly repositoryPath: string
  readonly appsDir: string
  /** Feature switches; every unset feature falls back to enabled. */
  readonly features?: FeatureOverrides
  /** Overridable for tests; production always spawns real clones. */
  readonly spawn?: typeof spawnClone
  /** The host session controller, present when the composition serves sessions. */
  readonly sessions?: SessionsController
}

/** The trust surface consumed here; the browser-side connection package owns the full type. */
interface ProjectsConnection {
  requestRejection(request: { readonly headers: IncomingMessage['headers'] }): 401 | 403 | undefined
}

/** The web server surface consumed here: route registration plus the origin previews link against. */
interface ProjectsWebServer {
  getOrigin(): string
  register(route: { kind: 'exact' | 'prefix'; path: string; resource: (request: Request) => Promise<Response> }): () => void
}

const HTML_TYPE = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } as const
const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } as const

/** Build one HTML response. */
export function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { ...HTML_TYPE } })
}

/** Build one JSON response. */
export function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { ...JSON_TYPE } })
}

/**
 * Resolve one tool's clone directory and prove it is a spawned tool: the name
 * must be one safe path segment (so the resolved path cannot leave the apps
 * directory) and the directory must carry a spawn record.
 */
export function resolveToolClone(appsDir: string, name: string): string | undefined {
  if (!SAFE_NAME_PATTERN.test(name) || name === '.' || name === '..') return undefined
  const clonePath = join(appsDir, name)
  if (!existsSync(join(clonePath, SPAWN_RECORD_NAME))) return undefined
  return clonePath
}

/** Render the birth-result page after a successful spawn. */
export function renderSpawnResultPage(result: SpawnResultView): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<title>Tool born</title>',
    '<style>',
    ...SURFACE_CSS,
    'body { margin: 3rem 1rem 3rem 2.6rem; max-width: 40rem; padding: 0 1rem; }',
    '</style>',
    '</head>',
    '<body>',
    `<h1>\u{1F476} ${escapeHtml(result.name)} is born</h1>`,
    `<p>Project <strong>${escapeHtml(result.project)}</strong> \u00b7 clone at <code>${escapeHtml(result.clonePath)}</code> \u00b7 reserved preview port ${String(result.port)}.</p>`,
    `<p>The clone's mutation loop starts when a session drives it (<code>mutation_run</code> in the clone, or the mother through the tool's chat). Open the workshop:</p>`,
    `<p><a href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(result.name)}">\u{1F4AC} Open ${escapeHtml(result.name)}'s workshop</a></p>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** Render the birth-result page when a litter of same-goal siblings was forged. */
export function renderLitterResultPage(results: readonly SpawnResultView[]): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<title>Litter born</title>',
    '<style>',
    ...SURFACE_CSS,
    'body { margin: 3rem 1rem 3rem 2.6rem; max-width: 40rem; padding: 0 1rem; }',
    '</style>',
    '</head>',
    '<body>',
    `<h1>\u{1F476} A litter of ${String(results.length)} tools is born</h1>`,
    '<p>The siblings share one goal and now race each other; the projects page shows their standings.</p>',
    '<ul>',
    ...results.map(result => `<li><a href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(result.name)}">\u{1F4AC} ${escapeHtml(result.name)}</a> \u00b7 port ${String(result.port)}</li>`),
    '</ul>',
    `<p><a href="${PROJECTS_PAGE_PATH}">\u{1F4C1} Back to projects</a></p>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** MCP tool names only allow letters, digits, underscores, and dashes; mirrors factory-mcp's capabilityName. */
export function mcpToolName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_')
}

/** The previous and next clone within the same project, for the workshop's sibling arrows. */
export interface Siblings {
  readonly prev: string | undefined
  readonly next: string | undefined
}

/** Locate the tool's project and read its name-ordered neighbours. */
export function siblingNames(projects: readonly ProjectView[], name: string): Siblings {
  const project = projects.find(candidate => candidate.tools.some(tool => tool.name === name))
  if (project === undefined) return { prev: undefined, next: undefined }
  const index = project.tools.findIndex(tool => tool.name === name)
  return {
    prev: index === 0 ? undefined : project.tools[index - 1]?.name,
    next: index === project.tools.length - 1 ? undefined : project.tools[index + 1]?.name,
  }
}

/** Render the tool workshop page: the tool's dedicated mother session left, Code/Preview right. */
export function renderWorkshopPage(tool: ToolView, origin: string | undefined, sessionId?: string, siblings?: Siblings, features: Features = DEFAULT_FEATURES): string {
  const chatSrc = sessionId === undefined ? '/' : `/?session=${encodeURIComponent(sessionId)}`
  const previewHrefValue = tool.previewHref ?? (tool.previewPort === undefined ? undefined : previewHref(origin, tool.previewPort))
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(tool.name)} \u00b7 Artifork workshop</title>`,
    '<style>',
    ...SURFACE_CSS,
    'html, body { height: 100%; margin: 0; }',
    'body { display: flex; flex-direction: column; padding-left: 14px; box-sizing: border-box; }',
    'header { display: flex; align-items: center; gap: 0.75rem; padding: 0.5rem 1rem; background: var(--panel); border-bottom: 1px solid var(--line); }',
    '#mission-bar { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; padding: 0.35rem 1rem; background: var(--panel); border-bottom: 1px solid var(--line); font-size: 0.85rem; }',
    '#mission-bar .spacer { flex: 1; }',
    '.chip { border: 1px solid var(--line); border-radius: 999px; padding: 0.05rem 0.6rem; font-size: 0.75rem; white-space: nowrap; }',
    '.chip.done { opacity: 0.75; }',
    '.chip.current { background: var(--accent-deep); border-color: var(--accent-deep); color: #fff; }',
    '.chip.pending { opacity: 0.5; }',
    '#pause-btn, #budget-btn, #challenge-btn, #wake-btn, #preview-reload, #device-buttons button { font: inherit; font-size: 0.8rem; padding: 0.15rem 0.8rem; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); color: var(--text); cursor: pointer; }',
    '#pause-btn:hover, #budget-btn:hover, #challenge-btn:hover, #wake-btn:hover, #preview-reload:hover, #device-buttons button:hover { border-color: var(--accent); color: var(--accent); }',
    'main { flex: 1; display: flex; min-height: 0; }',
    '#chat { flex: 2 1 40%; border: none; border-right: 1px solid var(--line); min-width: 18rem; }',
    '#stage { flex: 3 1 60%; display: flex; flex-direction: column; min-width: 0; }',
    '#toggle { display: flex; gap: 0.5rem; padding: 0.4rem 0.75rem; border-bottom: 1px solid var(--line); }',
    '#toggle button { font: inherit; padding: 0.2rem 1rem; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); color: var(--text); cursor: pointer; }',
    '#toggle button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: #fff; }',
    '.tab-badge { display: inline-block; background: var(--accent-deep); color: #fff; border-radius: 999px; padding: 0 0.45rem; font-size: 0.7rem; margin-left: 0.3rem; }',
    '#panes { flex: 1; display: flex; min-height: 0; }',
    '#code, #changes, #preview, #relay { flex: 1; display: none; min-width: 0; }',
    '#code.active, #changes.active, #preview.active, #relay.active { display: flex; }',
    '#relay { gap: 0; } .relay-side { flex: 1; overflow: auto; padding: 0.5rem 0.75rem; min-width: 0; } .relay-side + .relay-side { border-left: 1px solid var(--line); }',
    '.relay-side h3 { font-size: 0.8rem; margin: 0 0 0.5rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }',
    '.relay-side ul { list-style: none; margin: 0; padding: 0; } .relay-side li { padding: 0.4rem 0; border-top: 1px solid var(--line); font-size: 0.8rem; }',
    '.relay-side li .seq { color: var(--muted); font-size: 0.7rem; display: block; }',
    '.relay-side li.bubble { border-radius: 0.6rem; margin: 0.3rem 0; padding: 0.4rem 0.6rem; background: var(--card); border: 1px solid var(--line); }',
    '.bubble.mother { margin-right: 15%; }',
    '.bubble.clone { margin-left: 15%; text-align: right; }',
    '#relay-form { display: flex; gap: 0.4rem; padding: 0.5rem 0.75rem; border-top: 1px solid var(--line); }',
    '#relay-text { flex: 1; font: inherit; padding: 0.35rem 0.6rem; background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 8px; box-sizing: border-box; }',
    '#relay-text:focus { outline: none; border-color: var(--accent); }',
    '#relay-send { font: inherit; font-size: 0.8rem; padding: 0.15rem 0.9rem; border-radius: 999px; border: 1px solid var(--accent); background: var(--accent); color: #fff; cursor: pointer; }',
    '#changes { flex-direction: column; }',
    '#commits { list-style: none; margin: 0; padding: 0.4rem 0.75rem; font-size: 0.8rem; max-height: 28%; overflow: auto; border-bottom: 1px solid var(--line); opacity: 0.85; }',
    '#diff { flex: 1; overflow: auto; margin: 0; padding: 0.5rem 0.75rem; font-family: ui-monospace, monospace; font-size: 0.8rem; white-space: pre; }',
    '#diff .add { background: rgba(46, 160, 67, 0.22); }',
    '#diff .del { background: rgba(229, 83, 75, 0.22); }',
    '#diff .hunk { color: var(--muted); }',
    '#diff .meta { color: var(--muted); }',
    '#diff-note { padding: 0.3rem 0.75rem; font-size: 0.8rem; }',
    '#tree { width: 16rem; overflow: auto; border-right: 1px solid var(--line); font-size: 0.85rem; padding: 0.25rem 0; }',
    '#tree div { padding: 0.1rem 0.6rem; cursor: pointer; white-space: nowrap; border-radius: 6px; margin: 0 0.35rem; }',
    '#tree div:hover { background: var(--card); }',
    '#tree div[data-type="dir"] { font-weight: 600; }',
    '#file-pane { flex: 1; display: flex; flex-direction: column; min-width: 0; }',
    '#file-name { padding: 0.3rem 0.75rem; color: var(--muted); font-size: 0.8rem; }',
    '#file-content { flex: 1; overflow: auto; margin: 0; padding: 0.5rem 0; font-family: ui-monospace, monospace; font-size: 0.8rem; }',
    '.cl { display: flex; white-space: pre; padding: 0 0.75rem; }',
    '.ln { width: 3rem; min-width: 3rem; text-align: right; padding-right: 0.75rem; color: var(--muted); user-select: none; }',
    '.lc { white-space: pre; }',
    '.lc .kw { color: #c678dd; }',
    '.lc .str { color: #98c379; }',
    '.lc .com { color: #7f848e; font-style: italic; }',
    '#preview { flex-direction: column; }',
    '#preview-bar { display: flex; align-items: center; gap: 0.4rem; padding: 0.3rem 0.75rem; border-bottom: 1px solid var(--line); }',
    '#device-buttons { display: flex; gap: 0.3rem; margin-left: auto; }',
    '#preview-viewport { flex: 1; display: flex; justify-content: center; min-height: 0; transition: width 0.2s ease; }',
    '#preview-viewport iframe { height: 100%; border: none; background: #fff; }',
    '</style>',
    '</head>',
    '<body>',
    '<header>',
    `<a href="${PROJECTS_PAGE_PATH}">\u2190 projects</a>`,
    `<strong>${escapeHtml(tool.name)}</strong>`,
    `<span>${statusGlyph(tool.status)} ${escapeHtml(tool.status)} \u00b7 project ${escapeHtml(tool.project)} \u00b7 M${String(tool.milestone)}/${String(tool.milestonesTotal)}</span>`,
    siblings?.prev === undefined ? '' : `<a class="btn" href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(siblings.prev)}" title="previous clone in this project">\u2039 ${escapeHtml(siblings.prev)}</a>`,
    siblings?.next === undefined ? '' : `<a class="btn" href="${WORKSHOP_PREFIX_PATH}${encodeURIComponent(siblings.next)}" title="next clone in this project">${escapeHtml(siblings.next)} \u203a</a>`,
    `<span class="chip" title="external agents reach this clone through the factory MCP">mcp: clone_${escapeHtml(mcpToolName(tool.name))}</span>`,
    features.skillBackflow ? `<span class="chip" title="${escapeHtml(tool.skills === undefined ? 'no rehearsed skills at birth' : tool.skills.join(', '))}">\u{1F9E9} skills: ${String(tool.skills?.length ?? 0)}</span>` : '',
    features.litters && tool.litter !== undefined ? `<span class="chip" title="racing ${String(tool.litter.size)} same-goal siblings">\u{1F3C1} ${String(tool.litter.rank)}/${String(tool.litter.size)}</span>` : '',
    tool.health === undefined ? '' : tool.health === 'down' ? '<span class="chip" title="the preview app is not responding on the clone\'s reserved port">\u{1F534} preview down</span>' : '<span class="chip" title="the preview app answers on the clone\'s reserved port">\u{1F7E2} preview up</span>',
    previewHrefValue === undefined ? '' : `<a class="btn" href="${escapeHtml(previewHrefValue)}" target="_blank" rel="noopener">\u{1F310} open preview</a>`,
    '</header>',
    '<div id="mission-bar">',
    '<span id="mission-chips" aria-live="polite"></span>',
    '<span class="spacer"></span>',
    '<span id="pause-reason" class="muted"></span>',
    '<button id="pause-btn" type="button"></button>',
    ...(features.notifications ? ['<button id="notify-btn" type="button" hidden title="desktop alerts when unread relay traffic lands while this tab is hidden">\u{1F514} notify</button>'] : []),
    ...(features.skillBackflow ? ['<button id="promote-btn" type="button" hidden title="distill the clone\'s skill proposals into the mother\'s rehearsal skills, so future spawns are born with them">\u{1F9EA} distill</button>'] : []),
    ...(features.budget ? ['<button id="budget-btn" type="button" hidden title="the birth budget is spent: pause the loop until a human decides what is worth continuing">\u{23F8}\u{FE0F} budget spent</button>'] : []),
    ...(features.challenge ? ['<button id="challenge-btn" type="button" title="ask this clone to red-team its own current milestone before claiming it green">\u{2694}\u{FE0F} challenge</button>'] : []),
    ...(features.wakeMaker ? ['<button id="wake-btn" type="button" hidden title="send the clone a repair alert: its preview app stopped responding">\u{1F527} wake the maker</button>'] : []),
    '</div>',
    '<main>',
    `<iframe id="chat" src="${escapeHtml(chatSrc)}" title="Mother chat"></iframe>`,
    '<section id="stage">',
    '<nav id="toggle">',
    '<button id="tab-code" aria-pressed="false" type="button"><span>Code</span></button>',
    '<button id="tab-changes" aria-pressed="false" type="button"><span>Changes</span></button>',
    '<button id="tab-preview" aria-pressed="true" type="button"><span>Preview</span></button>',
    '<button id="tab-relay" aria-pressed="false" type="button"><span>Relay</span><span id="relay-badge" class="tab-badge" hidden></span></button>',
    '</nav>',
    '<div id="panes">',
    '<div id="code">',
    '<div id="tree" role="tree" aria-label="Clone files"></div>',
    '<div id="file-pane"><div id="file-name" class="muted">pick a file from the tree</div><pre id="file-content"></pre></div>',
    '</div>',
    '<div id="changes">',
    '<ul id="commits"></ul>',
    '<pre id="diff"></pre>',
    '<div id="diff-note" class="muted" hidden>diff truncated; open the file in Code for the rest</div>',
    '</div>',
    '<div id="relay">',
    '<div class="relay-side"><h3>\u2190 mother \u2192 clone</h3><ul id="relay-inbox"></ul></div>',
    '<div class="relay-side"><h3>\u2190 clone \u2192 mother</h3><ul id="relay-outbox"></ul></div>',
    '<div id="relay-form"><textarea id="relay-text" rows="2" placeholder="write to the clone\'s inbox"></textarea><button id="relay-send" type="button">send</button></div>',
    '</div>',
    '<div id="preview" class="active">',
    previewHrefValue === undefined
      ? '<p class="muted" style="padding:1rem">No preview port: the tool\'s spawn record reserves none. Drive the tool\'s web profile to get a live view.</p>'
      : [
          '<div id="preview-bar">',
          '<button id="preview-reload" type="button">\u21bb reload</button>',
          '<span id="device-buttons"><button type="button" data-w="100%">Desktop</button><button type="button" data-w="768px">Tablet</button><button type="button" data-w="390px">Mobile</button></span>',
          '</div>',
          `<div id="preview-viewport"><iframe src="${escapeHtml(previewHrefValue)}" title="${escapeHtml(tool.name)} live preview"></iframe></div>`,
        ].join(''),
    '</div>',
    '</div>',
    '</section>',
    '</main>',
    '<script>',
    `window.__ARTIFORK_TOOL__ = ${JSON.stringify(tool.name)};`,
    `window.__ARTIFORK_TREE_PREFIX__ = ${JSON.stringify(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}/tree`)};`,
    `window.__ARTIFORK_FILE_PREFIX__ = ${JSON.stringify(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}/file?path=`)};`,
    `window.__ARTIFORK_RELAY_URL__ = ${JSON.stringify(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}/relay`)};`,
    `window.__ARTIFORK_MISSION_URL__ = ${JSON.stringify(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}/mission`)};`,
    `window.__ARTIFORK_DIFF_URL__ = ${JSON.stringify(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}/diff`)};`,
    `window.__ARTIFORK_PAUSE_URL__ = ${JSON.stringify(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}/pause`)};`,
    `window.__ARTIFORK_RESUME_URL__ = ${JSON.stringify(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}/resume`)};`,
    `window.__ARTIFORK_EVENTS_URL__ = ${JSON.stringify(`${WORKSHOP_PREFIX_PATH}${encodeURIComponent(tool.name)}/events`)};`,
    ...(features.challenge ? [`window.__ARTIFORK_CHALLENGE__ = ${JSON.stringify(challengeMessage(tool.name, tool.milestone))};`] : []),
    ...(features.wakeMaker ? [`window.__ARTIFORK_REPAIR__ = ${JSON.stringify(repairMessage(tool.name, tool.previewPort ?? 0))};`] : []),
    ...(features.budget ? [`window.__ARTIFORK_BUDGET_REASON__ = ${JSON.stringify(budgetPauseReason())};`] : []),
    'const $ = id => document.getElementById(id);',
    'const tree = $("tree");',
    'const fileName = $("file-name");',
    'const fileContent = $("file-content");',
    'const panes = { code: $("tab-code"), changes: $("tab-changes"), preview: $("tab-preview"), relay: $("tab-relay") };',
    'let activePane = "preview";',
    'let lastUnread = 0;',
    'const baseTitle = document.title;',
    'function press(which) {',
    '  activePane = which;',
    '  for (const key of Object.keys(panes)) {',
    '    const active = key === which;',
    '    panes[key].setAttribute("aria-pressed", String(active));',
    '    $(key).classList.toggle("active", active);',
    '  }',
    '  if (which === "changes") void loadChanges();',
    '}',
    'for (const key of Object.keys(panes)) panes[key].onclick = () => press(key);',
    'const requestedTab = new URLSearchParams(location.search).get("tab");',
    'if (requestedTab !== null && panes[requestedTab]) press(requestedTab);',
    'function applyMission(model) {',
    '  $("mission-chips").replaceChildren(...model.milestones.map(milestone => {',
    '    const chip = document.createElement("span");',
    '    chip.className = "chip " + milestone.status;',
    '    chip.textContent = (milestone.status === "done" ? "\\u2705 " : milestone.status === "current" ? "\\u25cf " : "\\u00b7 ") + "M" + milestone.id + " " + milestone.title;',
    '    return chip;',
    '  }));',
    '  const button = $("pause-btn");',
    '  button.dataset.paused = String(model.paused);',
    '  button.textContent = model.paused ? "\\u25b6 resume" : "\\u23f8 pause";',
    '  $("pause-reason").textContent = model.paused && model.pauseReason ? "paused: " + model.pauseReason : "";',
    ...(features.budget ? [
    '  const budgetBtn = $("budget-btn");',
    '  budgetBtn.hidden = !(model.budget && model.budget.exceeded && !model.paused);',
    ] : []),
    '  loadCommits(model.commits);',
    '}',
    'async function loadMission() {',
    '  const res = await fetch(window.__ARTIFORK_MISSION_URL__);',
    '  if (!res.ok) return;',
    '  applyMission(await res.json());',
    '}',
    '$("pause-btn").onclick = async () => {',
    '  const button = $("pause-btn");',
    '  if (button.dataset.paused === "true") {',
    '    await fetch(window.__ARTIFORK_RESUME_URL__, { method: "POST" });',
    '  } else {',
    '    const reason = window.prompt("Why pause this tool?");',
    '    if (reason === null) return;',
    '    await fetch(window.__ARTIFORK_PAUSE_URL__, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason }) });',
    '  }',
    '  void loadMission();',
    '};',
    ...(features.challenge ? [
    '$("challenge-btn").onclick = async () => {',
    '  const button = $("challenge-btn");',
    '  button.disabled = true;',
    '  const res = await fetch(window.__ARTIFORK_RELAY_URL__, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: window.__ARTIFORK_CHALLENGE__ }) });',
    '  button.disabled = false;',
    '  if (res.ok) button.textContent = "\\u2694\\uFE0F challenge sent";',
    '};',
    ] : []),
    ...(features.wakeMaker ? [
    '$("wake-btn").onclick = async () => {',
    '  const res = await fetch(window.__ARTIFORK_RELAY_URL__, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: window.__ARTIFORK_REPAIR__ }) });',
    '  if (res.ok) $("wake-btn").hidden = true;',
    '};',
    ] : []),
    ...(features.budget ? [
    '$("budget-btn").onclick = async () => {',
    '  await fetch(window.__ARTIFORK_PAUSE_URL__, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: window.__ARTIFORK_BUDGET_REASON__ }) });',
    '  void loadMission();',
    '};',
    ] : []),
    'function loadCommits(commits) {',
    '  $("commits").replaceChildren(...commits.map(commit => {',
    '    const row = document.createElement("li");',
    '    row.textContent = commit.sha + " " + commit.subject + " \\u00b7 " + commit.at;',
    '    return row;',
    '  }));',
    '}',
    'async function loadChanges() {',
    '  const [missionRes, diffRes] = await Promise.all([fetch(window.__ARTIFORK_MISSION_URL__), fetch(window.__ARTIFORK_DIFF_URL__)]);',
    '  if (missionRes.ok) loadCommits((await missionRes.json()).commits);',
    '  if (!diffRes.ok) return;',
    '  const model = await diffRes.json();',
    '  $("diff").replaceChildren(...model.patch.split("\\n").map(line => {',
    '    const row = document.createElement("div");',
    '    row.className = line.startsWith("+++") || line.startsWith("---") ? "meta" : line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";',
    '    row.textContent = line.length === 0 ? " " : line;',
    '    return row;',
    '  }));',
    '  $("diff-note").hidden = !model.truncated;',
    '}',
    'function renderSide(listId, messages, side) {',
    '  const list = $(listId);',
    '  list.replaceChildren(...messages.map(message => {',
    '    const item = document.createElement("li");',
    '    item.className = "bubble " + side;',
    '    const seq = document.createElement("span");',
    '    seq.className = "seq";',
    '    seq.textContent = "#" + message.seq + " \\u00b7 " + message.createdAt;',
    '    item.append(seq, document.createTextNode(message.text));',
    '    return item;',
    '  }));',
    '  return messages.length;',
    '}',
    'function applyRelay(model) {',
    '  renderSide("relay-inbox", model.inbox, "mother");',
    '  renderSide("relay-outbox", model.outbox, "clone");',
    '  const badge = $("relay-badge");',
    '  badge.hidden = model.outbox.length === 0;',
    '  badge.textContent = String(model.outbox.length);',
    '  document.title = model.outbox.length === 0 ? baseTitle : "(" + model.outbox.length + ") " + baseTitle;',
    '  const unread = model.inbox.length + model.outbox.length;',
    ...(features.notifications ? [
    '  if (unread > lastUnread && document.hidden && typeof Notification !== "undefined" && Notification.permission === "granted") {',
    '    new Notification(baseTitle, { body: unread + " unread relay messages in " + window.__ARTIFORK_TOOL__ });',
    '  }',
    ] : []),
    '  lastUnread = unread;',
    ...(features.skillBackflow ? [
    '  const proposals = model.proposals ?? [];',
    '  const promoteBtn = $("promote-btn");',
    '  promoteBtn.hidden = proposals.length === 0;',
    '  promoteBtn.textContent = "\\u{1F9EA} distill " + proposals.length + (proposals.length === 1 ? " skill" : " skills");',
    ] : []),
    '}',
    ...(features.skillBackflow ? [
    '$("promote-btn").onclick = async () => {',
    '  const res = await fetch(window.__ARTIFORK_RELAY_URL__.replace(/\\/relay$/, "/skills"), { method: "POST" });',
    '  if (res.ok) applyRelay(await res.json());',
    '};',
    ] : []),
    'async function loadRelay() {',
    '  const res = await fetch(window.__ARTIFORK_RELAY_URL__);',
    '  if (!res.ok) return;',
    '  applyRelay(await res.json());',
    '}',
    'function applySnapshot(snapshot) {',
    '  applyMission(snapshot.mission);',
    '  applyRelay(snapshot);',
    '  if (activePane === "changes") void loadChanges();',
    '}',
    ...(features.notifications ? [
    'const notifyBtn = $("notify-btn");',
    'if (typeof Notification === "undefined") {',
    '  notifyBtn.hidden = true;',
    '} else {',
    '  const syncNotify = () => { notifyBtn.hidden = Notification.permission !== "default"; };',
    '  notifyBtn.onclick = () => { void Notification.requestPermission().then(syncNotify); };',
    '  syncNotify();',
    '}',
    ] : []),
    '$("relay-send").onclick = async () => {',
    '  const box = $("relay-text");',
    '  const text = box.value.trim();',
    '  if (text.length === 0) return;',
    '  const res = await fetch(window.__ARTIFORK_RELAY_URL__, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });',
    '  if (res.ok) { box.value = ""; void loadRelay(); }',
    '};',
    'async function loadTree() {',
    '  const res = await fetch(window.__ARTIFORK_TREE_PREFIX__);',
    '  const model = await res.json();',
    '  tree.replaceChildren(...model.entries.map(entry => {',
    '    const row = document.createElement("div");',
    '    row.textContent = (entry.type === "dir" ? "\\u{1F4C1} " : "\\u{1F4C4} ") + entry.name;',
    '    row.dataset.type = entry.type;',
    '    row.dataset.path = entry.path;',
    '    return row;',
    '  }));',
    '  if (model.truncated) {',
    '    const note = document.createElement("div");',
    '    note.textContent = "\\u2026 truncated";',
    '    tree.append(note);',
    '  }',
    '}',
    'tree.onclick = async event => {',
    '  const row = event.target.closest("div[data-path]");',
    '  if (row === null || row.dataset.type !== "file") return;',
    '  const res = await fetch(window.__ARTIFORK_FILE_PREFIX__ + encodeURIComponent(row.dataset.path));',
    '  if (!res.ok) { fileName.textContent = "could not read " + row.dataset.path; fileContent.textContent = ""; return; }',
    '  const model = await res.json();',
    '  fileName.textContent = model.path;',
    '  renderCode(model.content);',
    '};',
    'function escapeHtml(text) { return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"); }',
    'const KEYWORDS = /\\b(function|const|let|var|if|else|for|while|return|import|export|from|class|async|await|new|typeof|true|false|null|undefined|def|self|interface|type|enum)\\b/g;',
    'const TOKEN = /(\\/\\/.*$|#.*$|\\/\\*.*?\\*\\/|"[^"]*"|\\x27[^\\x27]*\\x27|`[^`]*`)/;',
    'const QUOTED = /^["\\x27`]/;',
    'function highlightLine(line) {',
    '  return line.split(TOKEN).map((part, index) => {',
    '    if (index % 2 === 1) {',
    '      return "<span class=" + (QUOTED.test(part) ? "str" : "com") + ">" + escapeHtml(part) + "</span>";',
    '    }',
    '    return escapeHtml(part).replace(KEYWORDS, "<span class=kw>$&</span>");',
    '  }).join("");',
    '}',
    'function renderCode(content) {',
    '  const lines = content.split("\\n");',
    '  fileContent.replaceChildren(...lines.slice(0, 2000).map((line, index) => {',
    '    const row = document.createElement("div");',
    '    row.className = "cl";',
    '    const num = document.createElement("span");',
    '    num.className = "ln";',
    '    num.textContent = String(index + 1);',
    '    const body = document.createElement("span");',
    '    body.className = "lc";',
    '    body.innerHTML = highlightLine(line);',
    '    row.append(num, body);',
    '    return row;',
    '  }));',
    '  if (lines.length > 2000) {',
    '    const note = document.createElement("div");',
    '    note.className = "cl muted";',
    '    note.textContent = "\\u2026 truncated at 2000 lines";',
    '    fileContent.append(note);',
    '  }',
    '}',
    '$("preview-reload").onclick = () => {',
    '  const frame = document.querySelector("#preview iframe");',
    '  if (frame !== null) frame.src = frame.src;',
    '};',
    'for (const button of document.querySelectorAll("#device-buttons button")) {',
    '  button.onclick = () => { $("preview-viewport").style.width = button.dataset.w; };',
    '}',
    'press("preview");',
    'void loadMission();',
    'void loadTree();',
    'void loadRelay();',
    'if (typeof EventSource === "undefined") {',
    '  setInterval(() => { void loadRelay(); }, 5000);',
    '  setInterval(() => { void loadMission(); }, 15000);',
    '} else {',
    '  const source = new EventSource(window.__ARTIFORK_EVENTS_URL__);',
    '  source.addEventListener("snapshot", event => { applySnapshot(JSON.parse(event.data)); });',
    '}',
    '</script>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** The collaborators the route handlers need, kept injectable for tests. */
export interface RouteDeps {
  readonly repositoryPath: string
  readonly appsDir: string
  /** The resolved feature switches every route renders against. */
  readonly features: Features
  readonly spawn: typeof spawnClone
  /** The host session controller, present when the composition serves sessions. */
  readonly sessions?: SessionsController
}

/** Serve the JSON projects view after the connection fence. */
async function serveProjectsJson(deps: RouteDeps, origin: string | undefined, request: Request): Promise<Response> {
  const view = await projectsView(deps.appsDir, origin, request.signal, deps.features)
  return jsonResponse(view)
}

/** Serve the HTML projects page after the connection fence. */
async function serveProjectsPage(deps: RouteDeps, origin: string | undefined, request: Request): Promise<Response> {
  const view = await projectsView(deps.appsDir, origin, request.signal, deps.features)
  return htmlResponse(renderProjectsPage(view, deps.features))
}

/** Serve the birth form: refuse on a clone checkout, spawn on the mother. */
export async function handleSpawnPost(deps: RouteDeps, request: Request): Promise<Response> {
  if (existsSync(join(deps.repositoryPath, SPAWN_RECORD_NAME))) {
    return htmlResponse('<!doctype html><html lang="en"><body><h1>403</h1><p>Only the mother forges tools; a clone cannot spawn.</p></body></html>', 403)
  }
  const form = await request.formData()
  let parsed: ReturnType<typeof validateSpawnForm>
  try {
    parsed = validateSpawnForm({
      name: form.get('name'),
      project: form.get('project'),
      goal: form.get('goal'),
      litter: form.get('litter'),
      maxAttempts: form.get('max-attempts'),
      maxMinutes: form.get('max-minutes'),
    })
  } catch (error) {
    return htmlResponse(`<!doctype html><html lang="en"><body><h1>400</h1><p>${escapeHtml(errorMessage(error))}</p><p><a href="${PROJECTS_PAGE_PATH}">back to projects</a></p></body></html>`, 400)
  }
  const spawnOne = async (toolName: string): Promise<SpawnResultView> => {
    const outcome = await deps.spawn({
      repositoryPath: deps.repositoryPath,
      targetPath: join(deps.appsDir, toolName),
      goalMarkdown: parsed.goal,
      ...(parsed.project === undefined ? {} : { project: parsed.project }),
      signal: request.signal,
    })
    await writeBudgetLimits(join(deps.appsDir, toolName), outcome.record.homePath, parsed)
    return {
      name: toolName,
      project: parsed.project ?? parsed.name,
      clonePath: join(deps.appsDir, toolName),
      port: outcome.record.port,
    }
  }
  try {
    if (parsed.litter === undefined) {
      return htmlResponse(renderSpawnResultPage(await spawnOne(parsed.name)))
    }
    const results: SpawnResultView[] = []
    for (let index = 1; index <= parsed.litter; index += 1) {
      results.push(await spawnOne(`${parsed.name}-${String(index)}`))
    }
    return htmlResponse(renderLitterResultPage(results))
  } catch (error) {
    return htmlResponse(`<!doctype html><html lang="en"><body><h1>500</h1><p>${escapeHtml(errorMessage(error))}</p><p><a href="${PROJECTS_PAGE_PATH}">back to projects</a></p></body></html>`, 500)
  }
}

/** Serve the workshop page for one spawned tool, on its dedicated mother session. */
async function serveWorkshop(deps: RouteDeps, name: string, origin: string | undefined, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return htmlResponse('<!doctype html><html lang="en"><body><h1>404</h1><p>No spawned tool with that name.</p></body></html>', 404)
  const view = await projectsView(deps.appsDir, origin, request.signal, deps.features)
  const tool = view.projects.flatMap(project => project.tools).find(candidate => candidate.name === name)
  if (tool === undefined) return htmlResponse('<!doctype html><html lang="en"><body><h1>404</h1><p>The tool exists but its state could not be derived.</p></body></html>', 404)
  const session = await ensureToolSession({
    clonePath,
    name,
    cwd: deps.repositoryPath,
    ...(deps.sessions === undefined ? {} : { sessions: deps.sessions }),
    signal: request.signal,
  })
  return htmlResponse(renderWorkshopPage(tool, origin, session?.sessionId, siblingNames(view.projects, name), deps.features))
}

/** Serve one tool's code tree. */
async function serveTree(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  const tree = await buildTree(clonePath, request.signal)
  return jsonResponse({ ...tree, name })
}

/** Serve one tool's pending relay traffic, read-only: peeking consumes nothing. */
async function serveRelay(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  const [peek, proposals] = await Promise.all([peekRelay(clonePath, request.signal), listSkillProposals(clonePath, request.signal)])
  return jsonResponse({ tool: name, inbox: peek.inbox, outbox: peek.outbox, proposals })
}

/** Distill every pending skill proposal into the mother's rehearsal skills, then answer the fresh peek. */
async function serveSkillsPromote(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  const proposals = await listSkillProposals(clonePath, request.signal)
  const results: Array<{ topic: string; result: string }> = []
  for (const proposal of proposals) {
    const result = await promoteSkillProposal(clonePath, join(deps.repositoryPath, REHEARSAL_SKILLS_DIR_NAME), proposal.topic, request.signal)
    results.push({ topic: proposal.topic, result })
  }
  const [peek, fresh] = await Promise.all([peekRelay(clonePath, request.signal), listSkillProposals(clonePath, request.signal)])
  return jsonResponse({ tool: name, inbox: peek.inbox, outbox: peek.outbox, proposals: fresh, results })
}

/** Send one mother message into the tool's inbox (the relay POST). */
async function serveRelaySend(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  let text: unknown
  try {
    text = (await request.json() as { text?: unknown }).text
  } catch {
    return jsonResponse({ error: 'the request body must be JSON with a text field' }, 400)
  }
  if (typeof text !== 'string') return jsonResponse({ error: 'relay message text must be a string' }, 400)
  try {
    const message = await sendMotherMessage(clonePath, text, request.signal)
    return jsonResponse({ tool: name, message })
  } catch (error) {
    return jsonResponse({ error: errorMessage(error) }, 400)
  }
}

/** Serve the tool's mission panel data: milestones, pause state, commits. */
async function serveMission(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  return jsonResponse({ tool: name, ...(await buildMission(clonePath, request.signal)) })
}

/** Serve the tool's working diff against its last green commit. */
async function serveDiff(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  return jsonResponse({ tool: name, ...(await diffSinceGreen(clonePath, request.signal)) })
}

/** Pause the tool's loop: the human writes the coach pause flag with a reason. */
async function servePause(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  if (request.method !== 'POST') return jsonResponse({ error: 'POST a pause with a reason' }, 405)
  let reason: unknown
  try {
    reason = (await request.json() as { reason?: unknown }).reason
  } catch {
    return jsonResponse({ error: 'the request body must be JSON with a reason field' }, 400)
  }
  if (typeof reason !== 'string') return jsonResponse({ error: 'a pause must state its reason' }, 400)
  try {
    const stated = await setHumanPause(clonePath, reason)
    return jsonResponse({ tool: name, paused: true, reason: stated })
  } catch (error) {
    return jsonResponse({ error: errorMessage(error) }, 400)
  }
}

/** Resume the tool's loop: clear the human pause flag. */
async function serveResume(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  if (request.method !== 'POST') return jsonResponse({ error: 'POST to resume' }, 405)
  await clearHumanPause(clonePath)
  return jsonResponse({ tool: name, paused: false })
}

/** Serve one clone file's text content. */
async function serveFile(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  const relativePath = new URL(request.url).searchParams.get('path') ?? ''
  try {
    return jsonResponse(await readToolFile(clonePath, relativePath, request.signal))
  } catch (error) {
    return jsonResponse({ error: errorMessage(error) }, 400)
  }
}

/** Serve one tool's live server-sent-events snapshot stream. */
async function serveEvents(deps: RouteDeps, name: string, request: Request): Promise<Response> {
  const clonePath = resolveToolClone(deps.appsDir, name)
  if (clonePath === undefined) return jsonResponse({ error: 'no spawned tool with that name' }, 404)
  return new Response(createToolEventStream(clonePath, request.signal), { headers: { ...TOOL_EVENTS_HEADERS } })
}

/** Dispatch one request under the per-tool prefix to its handler. */
async function serveWorkshopPrefix(deps: RouteDeps, origin: string | undefined, request: Request): Promise<Response> {
  const rest = new URL(request.url).pathname.slice(WORKSHOP_PREFIX_PATH.length)
  const slash = rest.indexOf('/')
  const name = slash === -1 ? rest : rest.slice(0, slash)
  const action = slash === -1 ? undefined : rest.slice(slash + 1)
  if (action === 'tree') return serveTree(deps, name, request)
  if (action === 'file') return serveFile(deps, name, request)
  if (action === 'mission') return serveMission(deps, name, request)
  if (action === 'events') return serveEvents(deps, name, request)
  if (action === 'diff') return serveDiff(deps, name, request)
  if (action === 'pause') return servePause(deps, name, request)
  if (action === 'resume') return serveResume(deps, name, request)
  if (action === 'relay') {
    if (request.method === 'POST') return serveRelaySend(deps, name, request)
    if (request.method === 'GET') return serveRelay(deps, name, request)
    return jsonResponse({ error: 'GET peeks the relay; POST sends a mother message' }, 405)
  }
  if (action === 'skills') {
    if (request.method === 'POST') return serveSkillsPromote(deps, name, request)
    if (request.method === 'GET') return serveRelay(deps, name, request)
    return jsonResponse({ error: 'POST distills the pending skill proposals' }, 405)
  }
  if (action === undefined) return serveWorkshop(deps, name, origin, request)
  return jsonResponse({ error: 'unknown tool action' }, 404)
}

/**
 * Register every projects-surface route with the composition's connection
 * fence in front of them, and return the combined disposer.
 */
export function registerProjectsWeb(ctx: Context, options: ProjectsWebOptions): () => void {
  const webServer = Reflect.get(ctx, 'webServer') as ProjectsWebServer
  const connection = Reflect.get(ctx, 'connection') as ProjectsConnection
  const origin = webServer.getOrigin()
  const deps: RouteDeps = {
    repositoryPath: options.repositoryPath,
    appsDir: options.appsDir,
    features: resolveFeatures(options.features),
    spawn: options.spawn ?? spawnClone,
    ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
  }
  const admitted = (request: Request): Response | undefined => {
    const rejection = connection.requestRejection({ headers: Object.fromEntries(request.headers) })
    return rejection === undefined ? undefined : new Response(null, { status: rejection })
  }
  const guarded = (resource: (request: Request) => Promise<Response>): ((request: Request) => Promise<Response>) =>
    async request => {
      const rejected = admitted(request)
      return rejected ?? resource(request)
    }
  const disposers = [
    webServer.register({ kind: 'exact', path: PROJECTS_JSON_PATH, resource: guarded(request => serveProjectsJson(deps, origin, request)) }),
    webServer.register({ kind: 'exact', path: PROJECTS_PAGE_PATH, resource: guarded(request => serveProjectsPage(deps, origin, request)) }),
    webServer.register({
      kind: 'exact',
      path: WORKSHOP_NEW_PATH,
      resource: guarded(async request => request.method === 'POST' ? handleSpawnPost(deps, request) : htmlResponse('<!doctype html><html lang="en"><body><h1>405</h1><p>POST the birth form here.</p></body></html>', 405)),
    }),
    webServer.register({ kind: 'prefix', path: WORKSHOP_PREFIX_PATH, resource: guarded(request => serveWorkshopPrefix(deps, origin, request)) }),
  ]
  return () => {
    for (const dispose of disposers) dispose()
  }
}

/** Re-export the view types the surface renders, for composition consumers. */
export type { ProjectView, ProjectsViewModel, ToolView, AppStatus, PublishRecord, SkippedApp }

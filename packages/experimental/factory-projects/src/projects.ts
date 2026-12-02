/**
 * The Artifork projects model: the human-facing two-level view over the
 * factory. Level one is loose chats (the mother); level two is projects —
 * each project groups the spawned tools (clones) created inside it, and a
 * clone whose spawn record carries no project is its own single-clone
 * project. Like the catalog, this layer keeps no state of its own: every
 * fact derives from the clones' own files and spawn records.
 * @module @artifork/experimental-factory-projects/projects
 */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { peekRelay, readSpawnRecord } from '@artifork/experimental-factory'
import { scanApps, type AppStatus, type PublishRecord, type SkippedApp } from '@artifork/experimental-factory-catalog'
import { resolveFeatures, type FeatureOverrides } from './features.ts'
import { probeHealth, type Health } from './health.ts'
import { listSkillProposals } from './skills.ts'

/** One spawned tool (a clone) as a project page renders it. */
export interface ToolView {
  /** The tool's directory name. */
  readonly name: string
  /** The project (factory) the tool belongs to. */
  readonly project: string
  /** Derived lifecycle status. */
  readonly status: AppStatus
  /** Milestone the loop sits on (or finished at). */
  readonly milestone: number
  /** Total milestones the goal defines. */
  readonly milestonesTotal: number
  /** Commit the loop last verified green. */
  readonly lastGreenCommit: string
  /** The tool's committed publish decision, when one exists. */
  readonly publish?: PublishRecord
  /** The clone's reserved preview port, when its spawn record carries one. */
  readonly previewPort?: number
  /** Absolute preview URL on the web server's own host, when the origin is known. */
  readonly previewHref?: string
  /** Pending mother-to-clone relay messages, when any wait. */
  readonly pendingInbox?: number
  /** Pending clone-to-mother relay replies, when any wait. */
  readonly pendingOutbox?: number
  /** The clone's birth skills, read from its own `.agents/skills` directory, when any exist. */
  readonly skills?: readonly string[]
  /** Skill proposals waiting in the clone's backflow channel, when any exist. */
  readonly pendingProposals?: number
  /** The tool's standing inside a same-goal litter, when it races siblings. */
  readonly litter?: LitterStanding
  /** Whether the preview app answers on the clone's reserved port, when one is reserved. */
  readonly health?: Health
}

/** One project (one factory): the tools created inside it, sorted by name. */
export interface ProjectView {
  /** The project's name; a lone clone uses its own tool name. */
  readonly name: string
  /** The tools inside the project, sorted by name. */
  readonly tools: readonly ToolView[]
}

/** Everything one projects page render needs. */
export interface ProjectsViewModel {
  /** Projects with at least one spawned tool, sorted by name. */
  readonly projects: readonly ProjectView[]
  /** App directories that could not be read, with reasons. */
  readonly skipped: readonly SkippedApp[]
  /** ISO timestamp of the scan. */
  readonly generatedAt: string
}

/** A ToolView under construction. */
type MutableTool = { -readonly [K in keyof ToolView]: ToolView[K] }

/** Read the clone's birth skill names from its own `.agents/skills` directory; undefined when none exist. */
export async function readCloneSkills(appPath: string): Promise<readonly string[] | undefined> {
  const dirents = await readdir(join(appPath, '.agents', 'skills'), { withFileTypes: true }).catch((error: unknown): undefined => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (dirents === undefined) return undefined
  const skills = dirents.filter(dirent => dirent.isDirectory() && !dirent.name.startsWith('.')).map(dirent => dirent.name).sort((a, b) => a.localeCompare(b))
  return skills.length === 0 ? undefined : skills
}

/** One tool's standing inside a same-goal litter. */
export interface LitterStanding {
  /** The base name every litter sibling shares (`base-1`, `base-2`, ...). */
  readonly base: string
  /** 1-based position in the race: furthest milestone first, then name. */
  readonly rank: number
  /** How many siblings race in the litter. */
  readonly size: number
}

const LITTER_NAME_PATTERN = /^(.+)-([1-9]\d*)$/

/**
 * Detect same-goal litters inside one project: sibling names sharing a
 * `base-N` pattern with at least two members. The map keys are tool names.
 */
export function litterStandings(tools: readonly ToolView[]): ReadonlyMap<string, LitterStanding> {
  const groups = new Map<string, ToolView[]>()
  for (const tool of tools) {
    const match = LITTER_NAME_PATTERN.exec(tool.name)
    if (match === null) continue
    const members = groups.get(match[1] as string)
    if (members === undefined) groups.set(match[1] as string, [tool])
    else members.push(tool)
  }
  const standings = new Map<string, LitterStanding>()
  for (const [base, members] of groups) {
    if (members.length < 2) continue
    const ordered = [...members].sort((a, b) => b.milestone - a.milestone || a.name.localeCompare(b.name))
    ordered.forEach((tool, index) => standings.set(tool.name, { base, rank: index + 1, size: ordered.length }))
  }
  return standings
}

/** Derive the renderable projects view: one scan plus each tool's spawn record. */
export async function projectsView(appsDir: string, origin?: string, signal?: AbortSignal, features?: FeatureOverrides): Promise<ProjectsViewModel> {
  const resolved = resolveFeatures(features)
  const report = await scanApps(appsDir, signal)
  const groups = new Map<string, MutableTool[]>()
  for (const entry of report.entries) {
    const record = await readSpawnRecord(entry.appPath, signal)
    const project = record?.project ?? entry.name
    const port = record?.port
    const href = port === undefined ? undefined : previewHref(origin, port)
    const tool: MutableTool = {
      name: entry.name,
      project,
      status: entry.status,
      milestone: entry.milestone,
      milestonesTotal: entry.milestonesTotal,
      lastGreenCommit: entry.lastGreenCommit,
    }
    if (entry.publish !== undefined) tool.publish = { ...entry.publish }
    if (port !== undefined) tool.previewPort = port
    if (href !== undefined) tool.previewHref = href
    const relay = await peekRelay(entry.appPath, signal)
    if (relay.inbox.length > 0) tool.pendingInbox = relay.inbox.length
    if (relay.outbox.length > 0) tool.pendingOutbox = relay.outbox.length
    if (port !== undefined && resolved.healthProbe) tool.health = await probeHealth(port)
    const skills = await readCloneSkills(entry.appPath)
    if (skills !== undefined) tool.skills = [...skills]
    const proposals = await listSkillProposals(entry.appPath, signal)
    if (proposals.length > 0) tool.pendingProposals = proposals.length
    const members = groups.get(project)
    if (members === undefined) groups.set(project, [tool])
    else members.push(tool)
  }
  const standings = new Map<string, LitterStanding>()
  for (const tools of groups.values()) {
    for (const [name, standing] of litterStandings(tools)) standings.set(name, standing)
  }
  for (const tools of groups.values()) {
    for (const tool of tools) {
      const standing = standings.get(tool.name)
      if (standing !== undefined) tool.litter = standing
    }
  }
  const projects = [...groups.entries()]
    .map(([name, tools]) => ({ name, tools: [...tools].sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { projects, skipped: report.skipped, generatedAt: new Date().toISOString() }
}

/** Absolute preview URL on the web server's own host; undefined when unparseable. */
export function previewHref(origin: string | undefined, port: number): string | undefined {
  if (origin === undefined) return undefined
  try {
    const url = new URL(origin)
    url.port = String(port)
    return url.origin
  } catch {
    return undefined
  }
}

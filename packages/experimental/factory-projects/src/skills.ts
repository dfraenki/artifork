/**
 * The skill backflow channel: clones propose skills from inside their own
 * mutation, and the mother distills the good ones into her rehearsal skills
 * directory, so every future spawn is born knowing what this clone learned.
 * Pure mechanics — the same file format and validation rules as the
 * rehearsal layer's own skill copies.
 * @module @artifork/experimental-factory-projects/skills
 */

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MUTATION_HOME_NAME } from '@artifork/experimental-factory'

/** Clone-relative directory holding one proposal file per topic. */
export const SKILL_PROPOSALS_DIR_NAME = join(MUTATION_HOME_NAME, 'skill-proposals')

/** One pending skill proposal read from a clone's home. */
export interface SkillProposal {
  /** Kebab-slug topic; the proposal file's name without its extension. */
  readonly topic: string
  /** The skill name declared in the proposal's frontmatter. */
  readonly name: string
}

/** The mother-side result of promoting one proposal. */
export type PromoteResult = 'promoted' | 'missing' | 'invalid' | 'exists'

/** A skill name mirrors the rehearsal layer's rules: kebab slug, at most 60 chars. */
export function skillNameFrom(raw: string): string | undefined {
  const match = /^name: (.+)$/m.exec(raw)
  const name = match?.[1]?.trim()
  return name === undefined || name.length > 60 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) ? undefined : name
}

/** List the clone's pending skill proposals, newest content first; [] when none. */
export async function listSkillProposals(appPath: string, signal?: AbortSignal): Promise<SkillProposal[]> {
  const dir = join(appPath, SKILL_PROPOSALS_DIR_NAME)
  const entries = await readdir(dir).catch((): string[] => [])
  const proposals: SkillProposal[] = []
  for (const entry of entries.filter(name => name.endsWith('.md')).sort()) {
    const raw = await readFile(join(dir, entry), { encoding: 'utf8', signal }).catch(() => null)
    const name = raw === null ? undefined : skillNameFrom(raw)
    if (name === undefined) continue
    proposals.push({ topic: entry.slice(0, -3), name })
  }
  return proposals
}

/**
 * Distill one proposal into the mother's rehearsal skills directory and
 * consume the proposal file. `missing` means no such proposal; `invalid`
 * means the file carries no well-formed skill name; `exists` means the
 * mother already distilled a skill under that name.
 */
export async function promoteSkillProposal(appPath: string, motherSkillsDir: string, topic: string, signal?: AbortSignal): Promise<PromoteResult> {
  const source = join(appPath, SKILL_PROPOSALS_DIR_NAME, `${topic}.md`)
  const raw = await readFile(source, { encoding: 'utf8', signal }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (raw === null) return 'missing'
  const name = skillNameFrom(raw)
  if (name === undefined) return 'invalid'
  const target = join(motherSkillsDir, `${name}.md`)
  const existing = await readFile(target, { encoding: 'utf8', signal }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  if (existing !== null) return 'exists'
  await mkdir(motherSkillsDir, { recursive: true })
  await writeFile(target, raw, { encoding: 'utf8', signal })
  await rm(source, { force: true })
  return 'promoted'
}

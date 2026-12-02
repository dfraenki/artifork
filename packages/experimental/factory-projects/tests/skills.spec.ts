import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MUTATION_HOME_NAME } from '@artifork/experimental-factory'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SKILL_PROPOSALS_DIR_NAME, listSkillProposals, promoteSkillProposal, skillNameFrom } from '../src/skills.ts'

let workspace: string
let clone: string
let mother: string

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'artifork-factory-projects-skills-'))
  clone = join(workspace, 'apps', 'apprentice')
  mother = join(workspace, 'mother-skills')
  await mkdir(join(clone, SKILL_PROPOSALS_DIR_NAME), { recursive: true })
})

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function propose(topic: string, body: string): Promise<void> {
  await writeFile(join(clone, SKILL_PROPOSALS_DIR_NAME, `${topic}.md`), body)
}

describe('skillNameFrom', () => {
  it('accepts a well-formed kebab-slug name', () => {
    expect(skillNameFrom('# proposal\n\nname: retry-with-backoff\n')).toBe('retry-with-backoff')
  })

  it('rejects missing, oversized, or malformed names', () => {
    expect(skillNameFrom('no frontmatter')).toBeUndefined()
    expect(skillNameFrom('name: Missing-Capitals')).toBeUndefined()
    expect(skillNameFrom(`name: ${'a'.repeat(61)}`)).toBeUndefined()
    expect(skillNameFrom('name: double--dash')).toBeUndefined()
  })
})

describe('listSkillProposals', () => {
  it('answers empty when the clone proposes nothing', async () => {
    const empty = join(workspace, 'apps', 'quiet')
    await mkdir(join(empty, MUTATION_HOME_NAME), { recursive: true })
    expect(await listSkillProposals(empty)).toEqual([])
  })

  it('lists parsed proposals in topic order and skips unparsable or non-markdown entries', async () => {
    await propose('zeta-topic', 'name: zeta-skill\n')
    await propose('alpha-topic', 'name: alpha-skill\n')
    await writeFile(join(clone, SKILL_PROPOSALS_DIR_NAME, 'broken.md'), 'garbage without a name line')
    await writeFile(join(clone, SKILL_PROPOSALS_DIR_NAME, 'notes.txt'), 'name: not-markdown\n')
    await mkdir(join(clone, SKILL_PROPOSALS_DIR_NAME, 'unreadable.md'))
    expect(await listSkillProposals(clone)).toEqual([
      { topic: 'alpha-topic', name: 'alpha-skill' },
      { topic: 'zeta-topic', name: 'zeta-skill' },
    ])
  })
})

describe('promoteSkillProposal', () => {
  it('answers missing when the topic has no proposal file', async () => {
    expect(await promoteSkillProposal(clone, mother, 'ghost-topic')).toBe('missing')
  })

  it('answers invalid when the proposal carries no well-formed skill name', async () => {
    await propose('invalid-topic', 'garbage')
    expect(await promoteSkillProposal(clone, mother, 'invalid-topic')).toBe('invalid')
  })

  it('answers exists when the mother already distilled that skill', async () => {
    await propose('dupe-topic', 'name: dupe-skill\n')
    await mkdir(mother, { recursive: true })
    await writeFile(join(mother, 'dupe-skill.md'), 'original')
    expect(await promoteSkillProposal(clone, mother, 'dupe-topic')).toBe('exists')
    expect(await readFile(join(mother, 'dupe-skill.md'), 'utf8')).toBe('original')
  })

  it('distills the proposal into the mother and consumes the source', async () => {
    await propose('fresh-topic', '# Fresh skill\n\nname: fresh-skill\n')
    expect(await promoteSkillProposal(clone, mother, 'fresh-topic')).toBe('promoted')
    expect(await readFile(join(mother, 'fresh-skill.md'), 'utf8')).toContain('name: fresh-skill')
    await expect(readFile(join(clone, SKILL_PROPOSALS_DIR_NAME, 'fresh-topic.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rethrows non-ENOENT read failures', async () => {
    await mkdir(join(clone, SKILL_PROPOSALS_DIR_NAME, 'dir-topic.md'))
    await expect(promoteSkillProposal(clone, mother, 'dir-topic')).rejects.toMatchObject({ code: 'EISDIR' })
    await rm(join(clone, SKILL_PROPOSALS_DIR_NAME, 'dir-topic.md'), { recursive: true, force: true })
  })

  it('rethrows when the mother-side target cannot be read', async () => {
    await propose('clash-topic', 'name: clash-skill\n')
    await mkdir(join(mother, 'clash-skill.md'))
    await expect(promoteSkillProposal(clone, mother, 'clash-topic')).rejects.toMatchObject({ code: 'EISDIR' })
    await rm(join(mother, 'clash-skill.md'), { recursive: true, force: true })
  })
})

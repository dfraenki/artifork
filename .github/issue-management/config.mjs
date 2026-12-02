/** Effective policy config: declared project settings with the repository the workflow runs against. */

import process from 'node:process'

import declared from './config.json' with { type: 'json' }

const [owner, name] = (process.env.POLICY_REPOSITORY ?? '').split('/')
const running = owner && name ? { organization: owner, repository: name } : {}

/** The policy configuration, retargeted to the running repository when the workflow supplies one. */
export default { ...declared, ...running }

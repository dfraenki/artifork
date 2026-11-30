import { Context } from '@artifork/cordis'
import Sandbox from '@artifork/sandbox-local'
import SandboxPolicy from '@artifork/sandbox-policy'
import SessionProjections from '@artifork/session-projection'
import { onTestFinished } from 'vitest'
import type { SandboxMode } from '@artifork/sandbox'

/** Mount the Python runtime's policy and confinement providers with owned teardown. */
export async function createRuntimeContext(policy: { mode?: SandboxMode; workspaceRoot?: string } = {}): Promise<Context> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Sandbox, {})
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', ...policy })
  return ctx
}

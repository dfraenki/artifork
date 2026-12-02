/**
 * The preview health probe: every spawned clone reserves a port, so the
 * surface can watch whether the app behind it still answers. This is the
 * monitoring half of "monitoreo → reparación": when the probe goes down,
 * the workshop offers to wake the clone's maker through the relay.
 * @module @artifork/experimental-factory-projects/health
 */

/** How long one probe waits before declaring the app down. */
export const HEALTH_TIMEOUT_MS = 2000

/** Whether the clone's preview app answers on its reserved port. */
export type Health = 'up' | 'down'

/**
 * Probe the clone's preview port. Any HTTP response — even an error
 * status — means a server is listening; only a network failure or the
 * timeout means down.
 */
export async function probeHealth(port: number, timeoutMs = HEALTH_TIMEOUT_MS): Promise<Health> {
  try {
    await fetch(`http://127.0.0.1:${String(port)}/`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    return 'up'
  } catch {
    return 'down'
  }
}

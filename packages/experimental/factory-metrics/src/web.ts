/**
 * The factory-metrics web surface: when the composition runs the web GUI's
 * `webServer`, the plugin serves `GET /factory/metrics.json` straight from
 * the derived telemetry, with the aggregate beside every app's numbers.
 * @module @deepseek-ai/dsh-experimental-factory-metrics/web
 */

import type { IncomingMessage } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { aggregate, scanMetrics, type AppMetrics, type MetricsAggregate, type SkippedApp } from './metrics.ts'

/** The JSON metrics path. */
export const METRICS_JSON_PATH = '/factory/metrics.json'

/** Everything the metrics snapshot carries. */
export interface MetricsViewModel {
  /** Readable spawned applications, sorted by name. */
  readonly apps: readonly AppMetrics[]
  /** App directories that could not be read, with reasons. */
  readonly skipped: readonly SkippedApp[]
  /** The factory-wide aggregate. */
  readonly aggregate: MetricsAggregate
  /** ISO timestamp of the scan. */
  readonly generatedAt: string
}

/** Derive the metrics snapshot: one scan plus the aggregate. */
export async function metricsView(appsDir: string, signal?: AbortSignal): Promise<MetricsViewModel> {
  const report = await scanMetrics(appsDir, signal)
  return {
    apps: report.entries.map(entry => ({ ...entry })),
    skipped: report.skipped.map(item => ({ ...item })),
    aggregate: aggregate(report.entries),
    generatedAt: new Date().toISOString(),
  }
}

/** The trust surface consumed here; the browser-side connection package owns the full type. */
interface MetricsConnection {
  requestRejection(request: { readonly headers: IncomingMessage['headers'] }): 401 | 403 | undefined
}

/** The web server surface consumed here: route registration only. */
interface MetricsWebServer {
  register(route: { kind: 'exact'; path: string; resource: (request: Request) => Promise<Response> }): () => void
}

/** Register the metrics route with the composition's connection fence in front of it. */
export function registerMetricsWeb(ctx: Context, appsDir: string): () => void {
  const webServer = Reflect.get(ctx, 'webServer') as MetricsWebServer
  const connection = Reflect.get(ctx, 'connection') as MetricsConnection
  const dispose = webServer.register({
    kind: 'exact',
    path: METRICS_JSON_PATH,
    resource: async request => {
      const rejection = connection.requestRejection({ headers: Object.fromEntries(request.headers) })
      if (rejection !== undefined) return new Response(null, { status: rejection })
      const view = await metricsView(appsDir, request.signal)
      return new Response(JSON.stringify(view), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    },
  })
  return dispose
}

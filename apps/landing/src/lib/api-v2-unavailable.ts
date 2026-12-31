import { REASONS } from './api-v2-log'
import type { ApiV2MissReason } from './api-v2-page'
import { OPEN_MS } from './api-v2-reader'

/**
 * An api_v2 outage, shown as it is (ADR 0146): once landing reads its content
 * from api_v2, a failed read with no kept copy is the "temporarily
 * unavailable" page, HTTP 503, never the static markdown, which editors no
 * longer keep up to date. A loader throws `apiV2Unavailable`; the router's
 * error component shows the page for it (`RouteErrorPage`), the root route
 * sends `UNAVAILABLE_HEADERS` (`unavailableHeaders`), and the server entry (src/server.ts) turns the
 * router's 500 into a 503 (`withUnavailableStatus`).
 */

/**
 * Sent with the unavailable page. No store, so no cache keeps the outage
 * after api_v2 is back; Retry-After is the breaker's open window
 * (api-v2-reader.ts).
 */
export const UNAVAILABLE_HEADERS = {
  'Cache-Control': 'no-store',
  'Retry-After': String(OPEN_MS / 1000),
}

const UNAVAILABLE = 'api_v2 unavailable: '

/**
 * The error a loader throws for an outage: what failed, after a fixed prefix.
 * Marked in its message because the router sends a loader's error to the
 * browser as its message alone (router-core's ShallowErrorPlugin), and the
 * browser must show the same page the server rendered.
 */
export function apiV2Unavailable(what: string): Error {
  return new Error(UNAVAILABLE + what)
}

/** Whether `error` is an outage thrown by `apiV2Unavailable`. */
export function isApiV2Unavailable(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith(UNAVAILABLE)
}

/**
 * The root route's `headers`: `UNAVAILABLE_HEADERS` when any route failed
 * with an outage.
 */
export function unavailableHeaders({
  matches,
}: {
  matches: ReadonlyArray<{ error?: unknown }>
}): Record<string, string> | undefined {
  return matches.some((match) => isApiV2Unavailable(match.error))
    ? UNAVAILABLE_HEADERS
    : undefined
}

/**
 * Throws when a read the page can't be shown without missed for `reason`:
 * the unavailable page for an api_v2 failure, the error page (500) for an
 * answer landing can't use (`shows` in api-v2-log.ts). Any other miss is the
 * caller's to handle.
 */
export function throwIfApiV2Failed(reason: ApiV2MissReason, url: string) {
  switch (REASONS[reason].shows) {
    case 'unavailable':
      throw apiV2Unavailable(`${reason} for ${url}`)
    case 'error':
      throw new Error(`api_v2 ${reason} for ${url}`)
  }
}

/**
 * The response with 503 for the router's 500, when the root route marked it
 * an outage with `Retry-After`. The router has no status of its own for it.
 */
export function withUnavailableStatus(response: Response): Response {
  if (response.status !== 500 || !response.headers.has('retry-after'))
    return response
  return new Response(response.body, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: response.headers,
  })
}

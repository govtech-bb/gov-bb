import { REASONS } from './api-v2-log'
import type { ContentSource } from './api-v2-page'
import type { ApiV2Read } from './api-v2-reader'

/**
 * Where an interactive tool's page came from (#3211), sent as
 * `x-content-source` like a catch-all page (contract in api-v2-page.ts), so
 * the post-deploy smoke can tell a tool served from api_v2 from one that fell
 * back to its in-code data (ADR 0140). A tool reads its parent page through
 * its gate (`gateOnContentUrl`) and its data from collections; it is `api_v2`
 * only when every one of those reads is. The header reports the reads, not
 * the data: a collection that answers with some records or none, so the tool
 * fills the gaps with its in-code values, still counts as `api_v2`. The
 * StormReady checklist is the exception: with no items it shows its in-code
 * list and sends `static`.
 */

/** A tool's data and the source of the reads behind it. */
export interface Sourced<T> {
  data: T
  source: ContentSource
}

/** A collection read's source: `api_v2` when it answered, else its miss as the catch-all classifies it. */
export function readSource(result: ApiV2Read<unknown>): ContentSource {
  return result.kind === 'ok' ? 'api_v2' : REASONS[result.reason].source
}

const RANK: ContentSource[] = [
  'api_v2',
  'api_v2-stale',
  'static',
  'static-fallback',
]

/** The weakest of several sources: a failure outranks a kept copy, which outranks in-code data. */
export function weakestSource(...sources: ContentSource[]): ContentSource {
  return sources.reduce(
    (weakest, source) =>
      RANK.indexOf(source) > RANK.indexOf(weakest) ? source : weakest,
    'api_v2',
  )
}

/**
 * A tool route's `headers`, from its gate's source (in the route context) and
 * its loader's, where it has them. On the SSR document response, as `$.tsx`
 * sends its own.
 */
export function toolHeaders(
  ...sources: Array<ContentSource | undefined>
): Record<string, string> | undefined {
  const known = sources.filter(
    (source): source is ContentSource => source !== undefined,
  )
  return known.length > 0
    ? { 'x-content-source': weakestSource(...known) }
    : undefined
}

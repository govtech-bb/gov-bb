import { notFound } from '@tanstack/react-router'
import { isUrlVisible, urlLevel } from '../content/registry'
import { REASONS } from './api-v2-log'
import { getApiV2Page } from './api-v2-page'
import type { ContentSource } from './api-v2-page'
import type { ViewLevel } from './frontmatter'
import { deriveVisibilityOverlay } from './service-status'
import type { ServiceStatusEntry } from './service-status'

/**
 * Gate a static route on its owning content page at `url`, and return the
 * page's level so the route's `head` takes its `noindex` from the resolution
 * that decided the 404 (#3255), and where the page came from, for the tool's
 * `x-content-source` (#3211, tool-source.ts).
 *
 * With api_v2 configured, the page is api_v2's (#4045): read through
 * `getApiV2Page`, so api_v2 enforces the viewer's level and the preview grant,
 * and an editor_v2 visibility change reaches the tool. A miss with a
 * `static-fallback` reason throws, so the visitor gets the error page (500,
 * #4044; tools keep it until #4079, not the catch-all's 503, ADR 0146); any
 * other miss, or a redirect, is a 404.
 * That includes `compile`: without the page's level the tool can't set its
 * `noindex`, so a markdown error on the parent page takes the tool down until
 * it is fixed. Unset, it is the registry's level with the runtime
 * service_status overlay applied.
 */
export async function gateOnContentUrl(
  url: string,
  context: { level: ViewLevel; serviceStatuses: ServiceStatusEntry[] },
): Promise<{ serviceLevel: ViewLevel; contentSource: ContentSource }> {
  if (import.meta.env.VITE_API_V2_URL) {
    const result = await getApiV2Page({ data: `/${url}` })
    if (result.kind === 'page')
      return {
        serviceLevel: result.page.frontmatter.visibility,
        contentSource: result.stale ? 'api_v2-stale' : 'api_v2',
      }
    if (
      result.kind === 'miss' &&
      REASONS[result.reason].source === 'static-fallback'
    )
      throw new Error(`api_v2 ${result.reason} for /${url}`)
    throw notFound()
  }
  const overlay = deriveVisibilityOverlay(context.serviceStatuses)
  if (!isUrlVisible(url, context.level, overlay)) throw notFound()
  return { serviceLevel: urlLevel(url, overlay), contentSource: 'static' }
}

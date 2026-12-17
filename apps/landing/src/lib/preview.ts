import { createServerFn } from '@tanstack/react-start'
import {
  deleteCookie,
  getCookie,
  getRequest,
  setCookie,
} from '@tanstack/react-start/server'
import { useRuntimeConfig } from 'nitro/runtime-config'
import type { ViewLevel } from './frontmatter'

/**
 * View-level handling for the content rollout gate.
 *
 * There are two viewer levels (see `ViewLevel` in `frontmatter.ts`):
 * `public` < `preview`. A `preview` reviewer also sees `public` content.
 *
 * A reviewer unlocks content by visiting any URL with a matching token:
 *   - `?preview=<PREVIEW_SECRET>` grants `preview`.
 * On a match the server sets an httpOnly cookie holding only the granted
 * *level* (never a secret) and redirects to the same path with the token
 * stripped, so the secret never lingers in the URL or browser history.
 * `?preview=exit` clears the cookie and sends the visitor home (the page they
 * were on may be gated and would otherwise 404 under them).
 * `?preview=exit-page` clears it too but stays on the page: the review banner
 * links to it from a live page with an open change, which the public can see
 * (#4369).
 *
 * httpOnly means client JS cannot forge the grant — a level can only be granted
 * by presenting the matching token to the server.
 */
export const COOKIE_NAME = 'preview'

/** The `?preview=` value that ends a review on the same page (#4369). */
export const EXIT_TO_PAGE = 'exit-page'

/** Reviewer grant cookie lifetime: 4 hours, in seconds. */
export const COOKIE_MAX_AGE_SECONDS = 4 * 60 * 60

export interface ViewLevelResolution {
  /** The view level granted to the current request. */
  level: ViewLevel
  /** When set, the caller should redirect here (token consumed or cleared). */
  redirectTo?: string
}

/** What the adapter should do with the cookie: clear it, or set it to a level. */
type CookieAction = 'none' | 'clear' | 'preview'

interface ViewLevelDecision extends ViewLevelResolution {
  cookie: CookieAction
}

/**
 * Read the level a previously-set grant cookie carries. The cookie stores the
 * level name directly; a legacy `"1"` (the old boolean preview grant) is read
 * as `preview` so existing reviewer sessions keep working.
 */
export function levelFromCookie(value: string | undefined): ViewLevel {
  if (value === 'preview' || value === '1') return 'preview'
  return 'public'
}

/**
 * Pure decision core, decoupled from the request/cookie helpers so it can be
 * tested without the server runtime. Given the request path, its query, the
 * `?preview=` value, the level already granted by cookie, and the secret,
 * decide the resulting level, any redirect, and any cookie mutation.
 *
 * An empty/undefined secret never matches, so a misconfigured deploy fails
 * closed — it cannot accidentally unlock.
 */
export function decideViewLevel({
  pathname,
  search,
  previewParam,
  cookieLevel,
  previewSecret,
}: {
  pathname: string
  search: URLSearchParams
  previewParam: string | null
  cookieLevel: ViewLevel
  previewSecret: string | undefined
}): ViewLevelDecision {
  if (previewParam === 'exit') {
    return { level: 'public', redirectTo: '/', cookie: 'clear' }
  }

  if (previewParam !== null) {
    const next = new URLSearchParams(search)
    next.delete('preview')
    const qs = next.toString()
    // A path that starts `//` would send the browser to another host.
    const path = pathname.startsWith('//') ? '/' : pathname
    const cleanUrl = qs ? `${path}?${qs}` : path

    if (previewParam === EXIT_TO_PAGE) {
      return { level: 'public', redirectTo: cleanUrl, cookie: 'clear' }
    }
    if (previewSecret && previewParam === previewSecret) {
      return { level: 'preview', redirectTo: cleanUrl, cookie: 'preview' }
    }
    // Wrong token: strip it from the URL but leave any existing grant intact.
    return { level: cookieLevel, redirectTo: cleanUrl, cookie: 'none' }
  }

  return { level: cookieLevel, cookie: 'none' }
}

/**
 * The parent-domain the grant cookie is scoped to, so landing, forms and the
 * API share ONE cookie across `*.sandbox.alpha.gov.bb` / `*.alpha.gov.bb`
 * (#1646 Phase 3, ADR 0099). Build-baked via vite `runtimeConfig` in prod;
 * `process.env` in local dev (the same dual-source as the secret above).
 * Empty/unset → undefined → host-only cookie, so local and per-PR Amplify
 * previews degrade gracefully to per-app URL tokens. The value MUST byte-match
 * the API's `PREVIEW_COOKIE_DOMAIN`, or the browser stores two separate cookies.
 */
export function previewCookieDomain(
  configValue: string | undefined,
  envValue: string | undefined,
): string | undefined {
  return configValue || envValue || undefined
}

export const resolveViewLevel = createServerFn().handler(
  async (): Promise<ViewLevelResolution> => {
    const url = new URL(getRequest().url)
    // Two sources for the secret, because they reach the running server
    // differently per environment:
    //  - Production (Amplify): the SSR compute never sees Console env vars, so
    //    process.env is empty. We rely on the build-baked runtime config (see
    //    vite.config.ts), which inlines the value at build time.
    //  - Local dev: vite.config runs before .env is loaded, so the baked value
    //    is empty — but Nitro's dev server loads .env into process.env at
    //    runtime, so process.env carries it.
    const config = useRuntimeConfig()
    const decision = decideViewLevel({
      pathname: url.pathname,
      search: url.searchParams,
      previewParam: url.searchParams.get('preview'),
      cookieLevel: levelFromCookie(getCookie(COOKIE_NAME)),
      previewSecret:
        config.previewSecret || process.env.PREVIEW_SECRET || undefined,
    })

    // The cookie's Domain must match on both set and delete (#1646 Phase 3): the
    // browser keys deletion by name+domain+path, so a domain-scoped grant can't
    // be cleared by `?preview=exit` unless the delete carries the same Domain.
    // Localized cast: the nitro runtime-config type may not surface the
    // freshly-added key until types regenerate.
    const cookieDomain = previewCookieDomain(
      (config as { previewCookieDomain?: string }).previewCookieDomain,
      process.env.PREVIEW_COOKIE_DOMAIN,
    )

    if (decision.cookie === 'preview') {
      setCookie(COOKIE_NAME, decision.cookie, {
        domain: cookieDomain,
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: process.env.NODE_ENV === 'production',
        maxAge: COOKIE_MAX_AGE_SECONDS,
      })
    } else if (decision.cookie === 'clear') {
      deleteCookie(COOKIE_NAME, { domain: cookieDomain, path: '/' })
    }

    return { level: decision.level, redirectTo: decision.redirectTo }
  },
)

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import {
  createRequestHandler,
  defaultStreamHandler,
} from '@tanstack/react-router/ssr/server'
import type { ApiV2Page, PageRevision } from '../lib/api-v2-page'
import type { ViewLevel } from '../lib/frontmatter'
import type { ServiceStatusEntry } from '../lib/service-status'
// Type-only, so it erases at runtime and the route loads after the mocks.
import type * as ContentRouteModule from './$'
import { processMarkdown } from '../utils/markdown/processor'

/**
 * A reviewer's view of a change to a live page (#4333): the `$` route,
 * rendered on the server as a document, with api_v2's page read stubbed.
 */

const v2Mocks = vi.hoisted(() => ({ getApiV2Page: vi.fn() }))
vi.mock('../lib/api-v2-page', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...v2Mocks,
}))
const formMocks = vi.hoisted(() => ({
  getAvailableForms: vi.fn<() => Promise<string[]>>(),
  getClosedForms: vi.fn<() => Promise<string[]>>(),
  checkFormAccessible: vi.fn<() => Promise<boolean>>(),
}))
vi.mock('../lib/available-forms', () => ({
  getAvailableForms: formMocks.getAvailableForms,
  getMaintenanceForms: async () => [],
  getClosedForms: formMocks.getClosedForms,
}))
vi.mock('../lib/preview-form-access', () => ({
  checkFormAccessible: formMocks.checkFormAccessible,
}))

const BANNER = 'This page has a change that is not published yet'

async function page(
  title: string,
  body: string,
  revision?: PageRevision,
): Promise<ApiV2Page> {
  return {
    slug: 'register-a-birth',
    url: 'family/register-a-birth',
    frontmatter: { title, categories: ['family'], visibility: 'public' },
    body,
    hast: (await processMarkdown(body)).hast,
    hideStartLinks: false,
    breadcrumbs: [],
    ...(revision && { revision }),
  }
}

let Route: typeof ContentRouteModule.Route
beforeAll(async () => {
  ;({ Route } = await import('./$'))
}, 60_000)

beforeEach(() => {
  vi.clearAllMocks()
  formMocks.getAvailableForms.mockResolvedValue([])
  formMocks.getClosedForms.mockResolvedValue([])
  formMocks.checkFormAccessible.mockResolvedValue(false)
  vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
})

/** The document for the page at `level`, as landing's server sends it. */
async function serve(
  level: ViewLevel,
  query = '',
  serviceStatuses: ServiceStatusEntry[] = [],
) {
  // The context `__root.tsx` gives every route.
  const context = {
    level,
    serviceStatuses,
    categoryTree: { kind: 'disabled' },
  }
  const loader = Route.options.loader as (a: unknown) => Promise<unknown>
  const headers = Route.options.headers as (
    a: unknown,
  ) => Record<string, string> | undefined
  // The real router's match, so the test sees where `headers` reads the
  // viewer's level from.
  const root = createRootRoute({ beforeLoad: () => context })
  const content = createRoute({
    getParentRoute: () => root,
    path: '$',
    loader: ({ params }) => loader({ params, context }),
    headers: (args) => headers(args),
    component: Route.options.component,
  })
  const response = await createRequestHandler({
    request: new Request(`http://localhost/family/register-a-birth${query}`),
    createRouter: () =>
      createRouter({ routeTree: root.addChildren([content]) }),
  })(defaultStreamHandler)
  return {
    status: response.status,
    cacheControl: response.headers.get('Cache-Control'),
    body: await response.text(),
  }
}

describe('a change to a live page (#4333)', () => {
  it.each([
    ['draft', 'The change is still being written.'],
    ['submitted', 'The change is waiting for approval.'],
  ] as const)(
    'shows a reviewer the changed page and a banner for a %s change',
    async (status, statusCopy) => {
      v2Mocks.getApiV2Page.mockResolvedValue({
        kind: 'page',
        page: await page('New title', 'The proposed text.', {
          status,
          changes: [{ field: 'title', live: 'Old title', proposed: 'New' }],
        }),
        cacheControl: 'no-store',
      })
      const response = await serve('preview')
      expect(response.status).toBe(200)
      expect(response.body).toContain('New title')
      expect(response.body).toContain('The proposed text.')
      expect(response.body).toContain(BANNER)
      expect(response.body).toContain(statusCopy)
      expect(response.body).toContain('The public still sees the current page.')
      expect(response.body).toContain('href="?preview=exit-page"')
      expect(response.cacheControl).toBe('private, no-store')
    },
  )

  // api_v2's visibility is the page's effective one: `preview` under a page
  // in Preview, whose public may get a 404, or for a change that moves the
  // page under one, whose public still gets the live page.
  it('shows one banner, claiming only that the public cannot see the change, on a page in Preview', async () => {
    const changed = await page('New title', 'The proposed text.', {
      status: 'submitted',
      changes: [],
    })
    v2Mocks.getApiV2Page.mockResolvedValue({
      kind: 'page',
      page: {
        ...changed,
        frontmatter: { ...changed.frontmatter, visibility: 'preview' },
      },
      cacheControl: 'no-store',
    })
    const response = await serve('preview')
    expect(response.body).toContain(BANNER)
    expect(response.body).toContain('The public cannot see this change.')
    expect(response.body).not.toContain('The public still sees')
    // Not the Preview page banner as well, which would disagree.
    expect(response.body).not.toContain('Under review')
    // The public may get a 404 here, so stopping goes home.
    expect(response.body).toContain('href="?preview=exit"')
  })

  it("stops previewing on the same page, keeping the page's query (#4369)", async () => {
    v2Mocks.getApiV2Page.mockResolvedValue({
      kind: 'page',
      page: await page('New title', 'The proposed text.', {
        status: 'submitted',
        changes: [],
      }),
      cacheControl: 'no-store',
    })
    const response = await serve('preview', '?tab=fees')
    expect(response.body).toContain('href="?tab=fees&amp;preview=exit-page"')
  })

  // The public page it moves from may sit under a page in Preview, which
  // the public gets a 404 for.
  it.each(['parent_id', 'visibility'])(
    'goes home when the change sets the page’s %s (#4369)',
    async (field) => {
      v2Mocks.getApiV2Page.mockResolvedValue({
        kind: 'page',
        page: await page('New title', 'The proposed text.', {
          status: 'submitted',
          changes: [{ field, live: 'before', proposed: 'after' }],
        }),
        cacheControl: 'no-store',
      })
      const response = await serve('preview')
      expect(response.body).toContain('href="?preview=exit"')
    },
  )

  describe('on a `/start` step (#4369)', () => {
    async function startStep(
      changes: PageRevision['changes'],
      serviceStatuses: ServiceStatusEntry[] = [],
    ) {
      const changed = await page('Apply', 'The proposed text.', {
        status: 'submitted',
        changes,
      })
      v2Mocks.getApiV2Page.mockResolvedValue({
        kind: 'page',
        page: {
          ...changed,
          slug: 'register-a-birth/start',
          frontmatter: { ...changed.frontmatter, form_id: 'birth-form' },
        },
        cacheControl: 'no-store',
      })
      return serve('preview', '', serviceStatuses)
    }

    it('stays on the step when the public can open its form', async () => {
      formMocks.getAvailableForms.mockResolvedValue(['birth-form'])
      const response = await startStep([])
      expect(response.body).toContain('href="?preview=exit-page"')
    })

    // The reviewer's token opens the form; the public gets a 404.
    it('goes home when its form is not public', async () => {
      formMocks.checkFormAccessible.mockResolvedValue(true)
      const response = await startStep([])
      expect(response.body).toContain(BANNER)
      expect(response.body).toContain('href="?preview=exit"')
    })

    it('goes home when the change swaps in a public form for one that is not', async () => {
      formMocks.getAvailableForms.mockResolvedValue(['birth-form'])
      const response = await startStep([
        { field: 'form_id', live: 'old-form', proposed: 'birth-form' },
      ])
      expect(response.body).toContain('href="?preview=exit"')
    })

    it('goes home when a service status disables its form', async () => {
      formMocks.getAvailableForms.mockResolvedValue(['birth-form'])
      const response = await startStep([], [['birth-form', 'form_disabled']])
      expect(response.body).toContain(BANNER)
      expect(response.body).toContain('href="?preview=exit"')
    })

    it('goes home when the change swaps a closed form for an open one', async () => {
      formMocks.getAvailableForms.mockResolvedValue(['old-form', 'birth-form'])
      formMocks.getClosedForms.mockResolvedValue(['old-form'])
      const response = await startStep([
        { field: 'form_id', live: 'old-form', proposed: 'birth-form' },
      ])
      expect(response.body).toContain(BANNER)
      expect(response.body).toContain('href="?preview=exit"')
    })
  })

  it('highlights the change and lists what the page does not show (#4334)', async () => {
    const changed = await page('New title', 'The proposed text.', {
      status: 'submitted',
      changes: [],
    })
    v2Mocks.getApiV2Page.mockResolvedValue({
      kind: 'page',
      page: {
        ...changed,
        review: {
          title: 'Old title',
          blocks: [{ index: 0, before: 'The live text.', after: 'x' }],
          removed: [{ index: 1, before: 'A removed line.' }],
          fields: [
            { label: 'Search description', before: 'Old', after: 'New' },
          ],
        },
      },
      cacheControl: 'no-store',
    })
    const { body } = await serve('preview')
    expect(body).toContain('The changes on the page are highlighted.')
    expect(body).toContain('Other changes')
    expect(body).toMatch(/Search description.*Before: Old.*After: New/s)
    expect(body.match(/aria-expanded="false"/g)).toHaveLength(3)
    expect(body).toContain('Text removed here')
    // Closed, but there for the panel to open without another request.
    expect(body).toContain('A removed line.')
  })

  it('shows the public the live page with no banner', async () => {
    v2Mocks.getApiV2Page.mockResolvedValue({
      kind: 'page',
      page: await page('Old title', 'The live text.'),
      cacheControl: 'public, max-age=60',
    })
    const response = await serve('public')
    expect(response.status).toBe(200)
    expect(response.body).toContain('The live text.')
    expect(response.body).not.toContain(BANNER)
    expect(response.body).not.toContain('preview=exit')
    expect(response.cacheControl).toBeNull()
    expect(response.body).not.toContain('review-highlight')
    expect(response.body).not.toContain('aria-expanded')
  })

  it('never lets a shared cache keep a reviewer page, change or not', async () => {
    v2Mocks.getApiV2Page.mockResolvedValue({
      kind: 'page',
      page: await page('Old title', 'The live text.'),
      cacheControl: 'no-store',
    })
    const response = await serve('preview')
    expect(response.body).not.toContain(BANNER)
    expect(response.cacheControl).toBe('private, no-store')
  })

  it("keeps a reviewer's unpublished change out of search and link previews", async () => {
    const head = Route.options.head as (a: unknown) => {
      meta?: Array<Record<string, string>>
      links?: unknown
      scripts?: unknown
    }
    const live = await page('Old title', 'The live text.')
    const loaderData = { kind: 'page', url: live.url, level: 'public' }
    const changed = head({
      loaderData: {
        ...loaderData,
        page: { ...live, revision: { status: 'draft', changes: [] } },
      },
    })
    expect(changed.meta).toContainEqual({ name: 'robots', content: 'noindex' })
    expect(changed.links).toBeUndefined()
    expect(changed.scripts).toBeUndefined()
    // The live page itself stays indexable.
    expect(
      head({ loaderData: { ...loaderData, page: live } }).links,
    ).toBeDefined()
  })
})

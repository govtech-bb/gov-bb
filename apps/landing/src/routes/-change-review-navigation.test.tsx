/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import type { ApiV2Page } from '../lib/api-v2-page'
// Type-only, so it erases at runtime and the route loads after the mocks.
import type * as ContentRouteModule from './$'
import { processMarkdown } from '../utils/markdown/processor'

/**
 * A reviewer moving from one changed page to another (#4334): the `$` route
 * in a browser, with api_v2's page read stubbed.
 */

const v2Mocks = vi.hoisted(() => ({ getApiV2Page: vi.fn() }))
vi.mock('../lib/api-v2-page', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...v2Mocks,
}))
vi.mock('../lib/available-forms', () => ({
  getAvailableForms: async () => [],
  getMaintenanceForms: async () => [],
  getClosedForms: async () => [],
}))
vi.mock('../lib/preview-form-access', () => ({
  checkFormAccessible: async () => false,
}))

/** A changed page at `url`, its one block edited. */
async function changedPage(url: string, text: string): Promise<ApiV2Page> {
  return {
    slug: url,
    url,
    frontmatter: { title: url, categories: [], visibility: 'public' },
    body: text,
    hast: (await processMarkdown(text)).hast,
    hideStartLinks: false,
    breadcrumbs: [],
    revision: { status: 'submitted', changes: [] },
    review: {
      blocks: [{ index: 0, before: 'Was.', after: text }],
      removed: [],
      fields: [],
    },
  }
}

let Route: typeof ContentRouteModule.Route
beforeAll(async () => {
  vi.stubEnv('VITE_API_V2_URL', 'http://api.example')
  ;({ Route } = await import('./$'))
}, 60_000)

afterEach(cleanup)

it('closes every panel when a reviewer moves to another changed page', async () => {
  v2Mocks.getApiV2Page.mockImplementation(
    async ({ data }: { data: string }) => ({
      kind: 'page',
      page: await changedPage(data.replace(/^\//, ''), `Text of ${data}.`),
      cacheControl: 'no-store',
    }),
  )
  const context = {
    level: 'preview',
    serviceStatuses: [],
    categoryTree: { kind: 'disabled' },
  }
  const loader = Route.options.loader as (a: unknown) => Promise<unknown>
  const root = createRootRoute({ beforeLoad: () => context })
  const content = createRoute({
    getParentRoute: () => root,
    path: '$',
    loader: ({ params }) => loader({ params, context }),
    component: Route.options.component,
  })
  const router = createRouter({
    routeTree: root.addChildren([content]),
    history: createMemoryHistory({ initialEntries: ['/first'] }),
  })
  // Loaded first: a loaded suite is slower than findBy's default wait.
  await router.load()
  render(<RouterProvider router={router} />)

  const first = await screen.findByRole('button', { name: /^Changed/ })
  fireEvent.click(first)
  expect(first.getAttribute('aria-expanded')).toBe('true')

  await act(() => router.navigate({ to: '/$', params: { _splat: 'second' } }))
  await screen.findByRole('heading', { name: 'second' }, { timeout: 10_000 })
  expect(
    screen
      .getByRole('button', { name: /^Changed/ })
      .getAttribute('aria-expanded'),
  ).toBe('false')
})

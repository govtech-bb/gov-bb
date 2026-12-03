/**
 * @vitest-environment jsdom
 */
import type { ComponentType } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type * as analytics from '../lib/analytics'
import type { CategoryTreeResult } from '../lib/api-v2-categories'
import type { Route as SearchResultsRoute } from './search-results'

vi.mock('../lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof analytics>()),
  trackEvent: vi.fn(),
}))
// The search box needs a router; these tests are about the results list.
vi.mock('../components/ServiceSearch', () => ({ ServiceSearch: () => null }))

let Page: ComponentType
let Route: typeof SearchResultsRoute

beforeAll(async () => {
  Route = (await import('./search-results')).Route
  // The route component is code-split; load it so it renders at once.
  const lazy = Route.options.component as ComponentType & {
    preload?: () => Promise<void>
  }
  await lazy.preload?.()
  Page = lazy
}, 60_000)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderResults(q: string, categoryTree: CategoryTreeResult) {
  vi.spyOn(Route, 'useSearch').mockReturnValue({ q } as never)
  vi.spyOn(Route, 'useRouteContext').mockReturnValue({
    level: 'public',
    serviceStatuses: [],
    categoryTree,
  } as never)
  vi.spyOn(Route, 'useLoaderData').mockReturnValue([] as never)
  render(<Page />)
}

describe('search results: categories (#3965)', () => {
  it('lists a category page, labelled as one, for its name', () => {
    renderResults('work and employment', { kind: 'disabled' })

    const link = screen.getByRole('link', { name: 'Work and employment' })
    expect(link.getAttribute('href')).toBe('/work-employment')
    const item = link.closest('li')
    expect(item?.textContent).toContain('Service category')
    expect(item?.textContent).not.toContain('Information service')
    expect(screen.getByText(/1 search result for/)).toBeTruthy()
  })

  it("links an api_v2 category at api_v2's address", () => {
    renderResults('jobs', {
      kind: 'found',
      categories: [
        {
          slug: 'jobs',
          url: '/jobs',
          title: 'Jobs',
          description: 'Find work.',
          subcategories: [],
        },
      ],
    })

    const link = screen.getByRole('link', { name: 'Jobs' })
    expect(link.getAttribute('href')).toBe('/jobs')
  })

  it("offers no category when api_v2 can't list them", () => {
    renderResults('work and employment', { kind: 'unavailable' })

    expect(screen.queryByRole('link', { name: 'Work and employment' })).toBe(
      null,
    )
    expect(screen.getByText(/We could not find any results/)).toBeTruthy()
  })
})

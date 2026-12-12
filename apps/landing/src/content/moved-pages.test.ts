import { describe, expect, it } from 'vitest'
import {
  categoryServices,
  findPage,
  MOVED_PAGES,
  resolveMovedPageRedirect,
} from './registry'
import { search } from '../lib/search'
import type { ViewLevel } from '../lib/frontmatter'

// Kelly, 3 Dec 2026: the conductor's licence sits with the other licences in
// Business and trade, and the bank holiday calendar needs no category (#4010).
const CONDUCTOR = 'business-trade/apply-for-conductor-licence'
const OLD_CONDUCTOR = 'work-employment/apply-for-conductor-licence'

const listed = (category: string) =>
  categoryServices(category, 'public').map((page) => page.url)

describe("the conductor's licence, moved to Business and trade (#4010)", () => {
  it('lives at its Business and trade address, and not at the old one', () => {
    expect(findPage(CONDUCTOR)).toBeDefined()
    expect(findPage(OLD_CONDUCTOR)).toBeUndefined()
  })

  it('is listed under Business and trade, not Work and employment', () => {
    expect(listed('business-trade')).toContain(CONDUCTOR)
    expect(listed('work-employment')).not.toContain(OLD_CONDUCTOR)
    expect(listed('work-employment')).not.toContain(CONDUCTOR)
  })

  it('is found by search at its new address', () => {
    const hrefs = search("conductor's licence").map(({ href }) => href)
    expect(hrefs[0]).toBe(`/${CONDUCTOR}`)
  })
})

describe('the bank holiday calendar, with no category (#4010)', () => {
  const page = () => findPage('bank-holiday-calendar')

  it('keeps its top-level address', () => {
    expect(page()?.url).toBe('bank-holiday-calendar')
  })

  it('is in no category, so no category lists it', () => {
    expect(page()?.frontmatter.categories).toEqual([])
    expect(listed('work-employment')).not.toContain('bank-holiday-calendar')
  })

  it('is still found by search', () => {
    const hrefs = search('bank holidays').map(({ href }) => href)
    expect(hrefs).toContain('/bank-holiday-calendar')
  })
})

describe('resolveMovedPageRedirect (#4010)', () => {
  const PUBLIC: ViewLevel = 'public'

  it('sends the old address to the new one', () => {
    expect(resolveMovedPageRedirect(OLD_CONDUCTOR, PUBLIC)).toBe(CONDUCTOR)
  })

  it('tolerates surrounding slashes', () => {
    expect(resolveMovedPageRedirect(`/${OLD_CONDUCTOR}/`, PUBLIC)).toBe(
      CONDUCTOR,
    )
  })

  // The step at the new address then goes to the page, which has no form
  // (#4011), so an old Start link still lands on the information page.
  it('sends an old /start step to the step at the new address', () => {
    expect(resolveMovedPageRedirect(`${OLD_CONDUCTOR}/start`, PUBLIC)).toBe(
      `${CONDUCTOR}/start`,
    )
  })

  it('leaves the new address alone, so it cannot loop', () => {
    expect(resolveMovedPageRedirect(CONDUCTOR, PUBLIC)).toBeUndefined()
    expect(
      resolveMovedPageRedirect(`${CONDUCTOR}/start`, PUBLIC),
    ).toBeUndefined()
  })

  it('leaves an address that never moved alone', () => {
    expect(
      resolveMovedPageRedirect('work-employment/not-a-page', PUBLIC),
    ).toBeUndefined()
    expect(resolveMovedPageRedirect('', PUBLIC)).toBeUndefined()
    expect(resolveMovedPageRedirect('start', PUBLIC)).toBeUndefined()
  })

  it('does not read an address as a property name', () => {
    expect(resolveMovedPageRedirect('constructor', PUBLIC)).toBeUndefined()
    expect(resolveMovedPageRedirect('__proto__', PUBLIC)).toBeUndefined()
  })

  it('does not point to a page the viewer cannot see', () => {
    const page = findPage(CONDUCTOR)!
    const overlay = new Map<string, ViewLevel>([[page.slug, 'preview']])
    expect(
      resolveMovedPageRedirect(OLD_CONDUCTOR, 'public', overlay),
    ).toBeUndefined()
    expect(resolveMovedPageRedirect(OLD_CONDUCTOR, 'preview', overlay)).toBe(
      CONDUCTOR,
    )
  })

  // A redirect to an address with no page is a 404 with extra steps, and one
  // from an address that has a page would hide that page.
  it.each([...MOVED_PAGES])(
    'moves %s to a page that exists, from an address that has none',
    (from, to) => {
      expect(findPage(to), `no page at ${to}`).toBeDefined()
      expect(findPage(from), `${from} is still a page`).toBeUndefined()
    },
  )
})

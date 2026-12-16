import { describe, expect, it } from 'vitest'
import { aboutBarbadosListed, listedCategories } from './listed-categories'
import { deriveVisibilityOverlay } from './service-status'
import type { CategoryNode } from './api-v2-categories'

describe('listedCategories', () => {
  it('lists the static taxonomy the viewer can browse when api_v2 is off', () => {
    const hrefs = listedCategories({ kind: 'disabled' }, 'public')?.map(
      (category) => category.href,
    )
    expect(hrefs).toContain('/work-employment')
    // Its only service is preview, so the public never sees it.
    expect(hrefs).not.toContain('/pensions-and-gratuities')
  })

  it("lists api_v2's categories at their own address when it serves them", () => {
    const categories = listedCategories(
      {
        kind: 'found',
        categories: [
          {
            slug: 'jobs',
            url: '/jobs',
            title: 'Jobs',
            description: null,
            subcategories: [],
          },
        ],
      },
      'public',
    )
    expect(categories).toEqual([
      { href: '/jobs', title: 'Jobs', description: null },
    ])
  })

  it("is null when api_v2 can't say, rather than the static list", () => {
    expect(listedCategories({ kind: 'unavailable' }, 'public')).toBeNull()
    expect(listedCategories({ kind: 'malformed' }, 'public')).toBeNull()
  })
})

describe('aboutBarbadosListed', () => {
  const category = (url: string): CategoryNode => ({
    slug: url.slice(1),
    url,
    title: url,
    description: null,
    subcategories: [],
  })

  it("follows api_v2's tree for the viewer when it is configured", () => {
    const listed = {
      kind: 'found' as const,
      categories: [category('/money'), category('/about-barbados')],
    }
    const unlisted = { kind: 'found' as const, categories: [category('/jobs')] }

    // The tree is already the viewer's: the level doesn't widen it.
    expect(aboutBarbadosListed(listed, 'public')).toBe(true)
    expect(aboutBarbadosListed(unlisted, 'preview')).toBe(false)
  })

  it("hides the link when api_v2 can't say, rather than using the static taxonomy", () => {
    // Statically visible to a reviewer, so a fallback would show it.
    expect(aboutBarbadosListed({ kind: 'disabled' }, 'preview')).toBe(true)
    expect(aboutBarbadosListed({ kind: 'unavailable' }, 'preview')).toBe(false)
    expect(aboutBarbadosListed({ kind: 'malformed' }, 'preview')).toBe(false)
  })

  describe('when api_v2 is off', () => {
    // Every About Barbados page is `preview` in the static content.
    it('hides it from the public and shows it to a reviewer', () => {
      expect(aboutBarbadosListed({ kind: 'disabled' }, 'public')).toBe(false)
      expect(aboutBarbadosListed({ kind: 'disabled' }, 'preview')).toBe(true)
    })

    it('applies the service-status overlay', () => {
      const enabled = deriveVisibilityOverlay([['national-flag', 'enabled']])
      expect(aboutBarbadosListed({ kind: 'disabled' }, 'public', enabled)).toBe(
        true,
      )
    })
  })
})

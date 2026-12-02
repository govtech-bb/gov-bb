import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

// #3145: as in forms-a11y.yml (apps/forms/e2e/helpers/a11y.ts), only serious
// and critical WCAG A/AA violations fail; the WCAG version is the one
// CLAUDE.md names.
const WCAG_TAGS = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22a',
  'wcag22aa',
]
const BLOCKING = new Set(['serious', 'critical'])

/**
 * Loads `url` on `landing` and returns one line per serious or critical axe
 * violation, or null when the page doesn't answer 200. A gated `/start` step
 * 404s on purpose (the visibility check asserts it), so a non-200 page is not
 * scanned, rather than scanning landing's error page in its place.
 */
export async function a11yProblems(
  page: Page,
  landing: string,
  url: string,
): Promise<string[] | null> {
  const response = await page.goto(`${landing}${url}`)
  if (response?.status() !== 200) return null
  const { violations } = await new AxeBuilder({ page })
    .withTags(WCAG_TAGS)
    .analyze()
  return violations
    .filter(({ impact }) => impact && BLOCKING.has(impact))
    .map(({ impact, id, help, helpUrl, nodes }) => {
      const targets = nodes.slice(0, 5).map((node) => node.target.join(' '))
      return `${url}: [${impact}] ${id}: ${help} (${targets.join(', ')}) ${helpUrl}`
    })
}

import { readdirSync, readFileSync } from 'node:fs'
import matter from 'gray-matter'
import { describe, expect, it } from 'vitest'
import estate from '@api-v2-seed/estate.json'
import { compileUnsanitizedLegacyMarkdown } from '@govtech-bb/govbbmarkd/testing'
import { processMarkdown } from '../utils/markdown/processor'

/**
 * Legacy HTML is sanitised (#4296). Every page landing renders must compile to
 * the same tree with and without the sanitiser, so a schema that is too tight
 * fails here, not on a live page. It lives in landing because landing renders
 * both sources and is affected by a change to either, or to govbbmarkd.
 *
 * Source positions are left out: the sanitiser drops the incomplete ones
 * rehype-raw leaves on text after a `<br>`, and nothing renders them.
 */
const directory = new URL('.', import.meta.url)
const files = readdirSync(directory, { recursive: true, encoding: 'utf8' })
  .filter((path) => path.endsWith('.md'))
  .sort()
  .map((path) => ({
    page: path,
    body: matter(readFileSync(new URL(path, directory), 'utf8')).content,
  }))
const seed = estate.pages
  .filter((page) => page.body_markdown)
  .map((page) => ({ page: page.url, body: page.body_markdown }))

const withoutPositions = (tree: unknown): unknown =>
  JSON.parse(
    JSON.stringify(tree, (key, value: unknown) =>
      key === 'position' ? undefined : value,
    ),
  )

describe.each([
  ['src/content', files],
  ['estate.json', seed],
])('the sanitiser changes no page in %s (#4296)', (_source, pages) => {
  it('finds the pages', () => {
    expect(pages.length).toBeGreaterThan(50)
  })

  it.each(pages)('$page', async ({ body }) => {
    const { hast } = await processMarkdown(body)
    expect(withoutPositions(hast)).toEqual(
      withoutPositions(
        compileUnsanitizedLegacyMarkdown(body, { frontmatter: false }),
      ),
    )
  })
})

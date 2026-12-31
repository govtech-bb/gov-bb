import { compileContentMarkdown } from '@govtech-bb/govbbmarkd'
import type {
  CompiledContentMarkdown,
  LegacyMarkdownHtml,
} from '@govtech-bb/govbbmarkd'

/** Only the static page build and its form-builder preview opt into legacy HTML. */
export async function processMarkdown(
  markdown: string,
  legacy?: LegacyMarkdownHtml,
): Promise<CompiledContentMarkdown> {
  const result = compileContentMarkdown(markdown, {
    ...legacy,
    frontmatter: false,
  })
  if (!result.ok) throw result.errors[0]
  return result.value
}

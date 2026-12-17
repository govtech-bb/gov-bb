import type { Element, ElementContent, Root, RootContent } from 'hast'
import { bakeStartLinkFormId } from '../utils/markdown/plugins'
import type { ApiV2Page, PageRevision } from './api-v2-page'

/**
 * What a reviewer sees highlighted on a page with a change not published yet
 * (#4334). Built on the server from the change's live values; the page itself
 * is already the changed one. The public never gets it.
 */
export type PageReview = {
  /** The live title, when the change renames the page. */
  title?: string
  /**
   * Each top-level block of the body the change adds or edits, by its index in
   * the changed body's `hast.children`, as text. No `before` means added.
   */
  blocks: { index: number; before?: string; after: string }[]
  /**
   * Each live block the change takes out, as text, shown where it was: just
   * before the changed body's child at `index`, or at the end.
   */
  removed: { index: number; before: string }[]
  /** The changed fields the page doesn't show, each as text. */
  fields: { label: string; before: string; after: string }[]
}

const LABELS: Record<string, string> = {
  url: 'Page address',
  category_id: 'Category',
  parent_id: 'Page it sits under',
  description: 'Search description',
  visibility: 'Who can see the page',
  form_id: 'Online form',
  body_markdown: 'Page content',
  lede: 'Introduction',
  keywords: 'Search keywords',
  stage: 'Stage',
  service_type: 'Service type',
  source_url: 'Original source',
}

const VISIBILITY: Record<string, string> = {
  public: 'Everyone',
  preview: 'Only people with the preview link',
  draft: 'Only editors',
}

const NONE = 'None'
const NOT_AVAILABLE = 'Not available'

/** A field's value as a reviewer reads it. */
function valueText(value: unknown): string {
  if (value === null || value === undefined || value === '') return NONE
  if (typeof value === 'string') return value
  if (Array.isArray(value))
    return value.length ? value.map(valueText).join(', ') : NONE
  return JSON.stringify(value)
}

/** A heading's `#` link: for sighted users only, and renumbered with it. */
const isHidden = (node: RootContent) =>
  node.type === 'element' && String(node.properties.ariaHidden) === 'true'

/** The title a component holds as a property, not as text. */
const titleOf = (element: Element) =>
  [
    element.properties.summary,
    element.properties.title,
    element.properties.dataSummaryKey,
    element.properties.dataCaption,
  ].find((value) => typeof value === 'string' && value !== '')

/**
 * A block's text, line breaks kept, with what the page shows that isn't text:
 * where a link goes, a component's title, an image's description and the
 * record a contact block shows.
 */
function textOf(node: RootContent): string {
  if (node.type === 'text') return node.value
  if (node.type !== 'element' || isHidden(node)) return ''
  const { tagName, properties } = node
  if (tagName === 'br') return '\n'
  if (tagName === 'img')
    return `Image: ${String(properties.alt || 'no description')} (${String(properties.src)})`
  // A legacy `<contact>` holds all it shows as properties.
  if (tagName === 'contact')
    return [
      properties.label,
      properties.number,
      properties.tel && `(${String(properties.tel)})`,
      properties.emergency !== undefined && properties.emergency !== false
        ? '(emergency number)'
        : undefined,
    ]
      .filter((part) => typeof part === 'string' && part !== '')
      .join(' ')
  if (tagName === 'contact-record')
    return `Contact details from ${String(properties.collection)}: ${String(properties.record)} (${String(properties.fields)})`
  const text = node.children.map(textOf).join('')
  if (tagName === 'a' || tagName === 'link-button') {
    const to =
      properties.href ??
      (properties.dataFormId && `online form ${String(properties.dataFormId)}`)
    return to ? `${text} (${String(to)})` : text
  }
  const title = titleOf(node)
  return title ? `${title}\n${text}` : text
}

/**
 * A block as it compares: without where it sat in the source, or the id and
 * `#` link a heading gets from its place among headings of the same name,
 * which another heading added above it renumbers.
 */
function comparable(node: RootContent): RootContent {
  if (node.type !== 'element') return node
  return {
    ...node,
    properties: /^h[1-6]$/.test(node.tagName)
      ? { ...node.properties, id: undefined }
      : node.properties,
    children: node.children
      .filter((child) => !isHidden(child))
      .map((child) => comparable(child) as ElementContent),
  }
}

const keyOf = (node: RootContent) =>
  JSON.stringify(comparable(node), (key, value: unknown) =>
    key === 'position' ? undefined : value,
  )

/** The body's top-level blocks, without the line breaks between them. */
const blocksOf = (root: Root) =>
  root.children.flatMap((node, index) =>
    node.type === 'text' && node.value.trim() === ''
      ? []
      : [{ index, node, key: keyOf(node) }],
  )

/**
 * Compares the live body with the changed one block by block, by their
 * longest common run of equal blocks (as editor_v2's `lineDiff` does lines).
 * Between two kept blocks, the live ones that go are paired in order with the
 * changed ones that come: a pair is an edited block, and what is left over is
 * added or removed.
 */
export function compareBodies(
  live: Root,
  changed: Root,
): Pick<PageReview, 'blocks' | 'removed'> {
  const a = blocksOf(live)
  const b = blocksOf(changed)
  // common[i][j]: the longest run a[i..] and b[j..] share
  const common = Array.from({ length: a.length + 1 }, () =>
    Array<number>(b.length + 1).fill(0),
  )
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i][j] =
        a[i].key === b[j].key
          ? common[i + 1][j + 1] + 1
          : Math.max(common[i + 1][j], common[i][j + 1])

  const review: Pick<PageReview, 'blocks' | 'removed'> = {
    blocks: [],
    removed: [],
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    // The blocks up to the next one both bodies keep.
    const gone: typeof a = []
    const come: typeof b = []
    while (
      (i < a.length || j < b.length) &&
      !(i < a.length && j < b.length && a[i].key === b[j].key)
    ) {
      if (
        i < a.length &&
        (j === b.length || common[i + 1][j] >= common[i][j + 1])
      )
        gone.push(a[i++])
      else come.push(b[j++])
    }
    come.forEach((block, k) =>
      review.blocks.push({
        index: block.index,
        ...(k < gone.length && { before: textOf(gone[k].node).trim() }),
        after: textOf(block.node).trim(),
      }),
    )
    // Where the kept block is, or the end of the body.
    const at = j < b.length ? b[j].index : changed.children.length
    for (const block of gone.slice(come.length))
      review.removed.push({ index: at, before: textOf(block.node).trim() })
    i++
    j++
  }
  return review
}

/** How many of a page's breadcrumbs name its category. */
const categoryCrumbs = (page: ApiV2Page) =>
  page.frontmatter.categories.length
    ? page.frontmatter.subcategory
      ? 2
      : 1
    : 0

/** A page's category, as names: `Family > Births`. */
function categoryText(page: ApiV2Page): string {
  const crumbs = page.breadcrumbs.slice(0, categoryCrumbs(page))
  return crumbs.length ? crumbs.map((crumb) => crumb.name).join(' > ') : NONE
}

/** The title of the page this one sits under, if any. */
function parentText(page: ApiV2Page): string {
  // The trail ends with the page itself.
  return page.breadcrumbs.slice(categoryCrumbs(page), -1).at(-1)?.name ?? NONE
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

/**
 * What a reviewer sees changed on `page`, which already carries the change.
 * `readLive` reads the live page; it's called only when the change moves the
 * page, to name where it was. Every other live value comes with the change.
 */
export async function reviewOf(
  page: ApiV2Page & { revision: PageRevision },
  readLive: () => Promise<ApiV2Page | undefined>,
): Promise<PageReview> {
  const review: PageReview = { blocks: [], removed: [], fields: [] }
  const { changes } = page.revision
  let live: Promise<ApiV2Page | undefined> | undefined
  for (const { field, live: before, proposed: after } of changes) {
    if (field === 'title') review.title = valueText(before)
    else if (field === 'body_markdown' && typeof before === 'string') {
      // Dynamic, as in fromApiV2: the parser stays out of the client entry.
      const { processMarkdown } = await import('../utils/markdown')
      const compiled = await processMarkdown(before).catch(() => undefined)
      if (!compiled) {
        // A live body that no longer compiles can't be compared block by block.
        review.fields.push({
          label: LABELS[field],
          before,
          after: valueText(after),
        })
        continue
      }
      // Bake the live form into Start links, as fromApiV2 does the changed
      // one, so an unchanged block compares equal.
      const form = changes.find((change) => change.field === 'form_id')
      const liveForm = form ? form.live : page.frontmatter.form_id
      bakeStartLinkFormId(
        compiled.hast,
        typeof liveForm === 'string' ? liveForm : undefined,
      )
      Object.assign(review, compareBodies(compiled.hast, page.hast))
    } else if (field === 'frontmatter') {
      const was = asRecord(before)
      const is = asRecord(after)
      for (const key of new Set([...Object.keys(was), ...Object.keys(is)]))
        if (JSON.stringify(was[key]) !== JSON.stringify(is[key]))
          review.fields.push({
            label: LABELS[key] ?? key,
            before: valueText(was[key]),
            after: valueText(is[key]),
          })
    } else if (field === 'category_id' || field === 'parent_id') {
      live ??= readLive()
      const livePage = await live
      const text = field === 'category_id' ? categoryText : parentText
      review.fields.push({
        label: LABELS[field],
        before: livePage ? text(livePage) : NOT_AVAILABLE,
        // api_v2 leaves a parent the reviewer can't see, such as a draft
        // page, out of the trail.
        after:
          field === 'parent_id' && after !== null && parentText(page) === NONE
            ? NOT_AVAILABLE
            : text(page),
      })
    } else {
      const text = (value: unknown) =>
        field === 'visibility'
          ? (VISIBILITY[String(value)] ?? valueText(value))
          : valueText(value)
      review.fields.push({
        label: LABELS[field] ?? field,
        before: text(before),
        after: text(after),
      })
    }
  }
  return review
}

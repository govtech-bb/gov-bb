import { Heading, Link, StatusBanner, Text } from '@govtech-bb/react'
import type { Element, Root } from 'hast'
import type { Frontmatter } from '../../lib/frontmatter'
import { hideStartLinks } from '../../utils/markdown/plugins'
import { renderMarkdownNodes } from '@govtech-bb/govbbmarkd/react'
import { markdownComponents } from './MdComponents'
import { formatPublishDate } from '../../lib/format-date'
import { AvailableFormsContext } from './StartLink'
import { ContactRecordsContext } from '../content/ContactRecord'
import type { ContactRecords } from '../../lib/api-v2-collections'
import type { PageReview } from '../../lib/page-review'
import { ChangeHighlight, RemovedMarker } from '../ReviewHighlight'

const reviewComponents = {
  ...markdownComponents,
  'review-change': ChangeHighlight,
  'review-removed': RemovedMarker,
}

/**
 * The body's blocks with a reviewer's highlights (#4334): each block the
 * change adds or edits inside a `review-change`, and a `review-removed`
 * where it takes one out.
 */
function withHighlights(
  children: Root['children'],
  { blocks, removed }: Pick<PageReview, 'blocks' | 'removed'>,
): Root['children'] {
  const markers = (index: number): Element[] =>
    removed
      .filter((block) => block.index === index)
      .map(({ before }) => ({
        type: 'element',
        tagName: 'review-removed',
        properties: { text: before },
        children: [],
      }))
  return [
    ...children.flatMap((node, index) => {
      const change = blocks.find((block) => block.index === index)
      return [
        ...markers(index),
        change
          ? ({
              type: 'element',
              tagName: 'review-change',
              properties: { before: change.before, after: change.after },
              children: [node],
            } as Element)
          : node,
      ]
    }),
    ...markers(children.length),
  ]
}

export function MarkdownBody({
  hast,
  availableForms = new Set(),
  hideStartLink = false,
  contactRecords = {},
  formId,
  review,
}: {
  hast: Root
  availableForms?: ReadonlySet<string>
  hideStartLink?: boolean
  /** The records the page's `::contact` blocks name; none shows nothing. */
  contactRecords?: ContactRecords
  formId?: string
  /** A reviewer's highlights (#4334); none for the public. */
  review?: Pick<PageReview, 'blocks' | 'removed'>
}) {
  // Clone: these passes mutate, and hast is shared across renders.
  // toJsxRuntime options below match react-markdown@9.
  const tree = structuredClone(hast)
  // Before hiding Start links, which can drop blocks the indexes count.
  if (review) tree.children = withHighlights(tree.children, review)
  hideStartLinks({ hideStartLink, linkedFormId: formId ?? null })(tree)

  return (
    <AvailableFormsContext.Provider value={availableForms}>
      <ContactRecordsContext.Provider value={contactRecords}>
        <div className="govbb-prose">
          {renderMarkdownNodes(
            tree.children,
            review ? reviewComponents : markdownComponents,
          )}
        </div>
      </ContactRecordsContext.Provider>
    </AvailableFormsContext.Provider>
  )
}

type MarkdownContentProps = {
  frontmatter: Frontmatter
  /** Compiled `.md` body. */
  hast?: Root
  availableForms?: ReadonlySet<string>
  hideStartLink?: boolean
  contactRecords?: ContactRecords
  /** What a reviewer sees highlighted (#4334); none for the public. */
  review?: PageReview
}

export function MarkdownContent({
  frontmatter,
  hast,
  availableForms,
  hideStartLink = false,
  contactRecords,
  review,
}: MarkdownContentProps) {
  const title = (
    <Heading as="h1" className="wrap-anywhere">
      {frontmatter.title}
    </Heading>
  )
  return (
    <div className="mb-xm lg:grid lg:grid-cols-3 lg:gap-16">
      <div className="space-y-6 lg:col-span-2 lg:space-y-8">
        <div className="space-y-4 lg:space-y-6">
          {review?.title === undefined ? (
            title
          ) : (
            <ChangeHighlight before={review.title} after={frontmatter.title}>
              {title}
            </ChangeHighlight>
          )}

          {frontmatter.source_url ? (
            <StatusBanner variant="migrated" rounded>
              <p>
                This page was originally published on{' '}
                <Link href="https://www.gov.bb" external>
                  gov.bb
                </Link>
                . It may be out of date or shown differently here.
              </p>
              <p>
                <Link href={frontmatter.source_url} external>
                  View the original source
                </Link>
              </p>
            </StatusBanner>
          ) : null}

          {frontmatter.publish_date || frontmatter.lede ? (
            <div className="flex flex-col gap-xs">
              {frontmatter.publish_date ? (
                <div className="border-blue-10 border-b-4 pb-4 text-grey-70">
                  <Text as="p" size="body-sm">
                    Last updated on{' '}
                    {formatPublishDate(frontmatter.publish_date)}
                  </Text>
                </div>
              ) : null}

              {frontmatter.lede ? (
                <Text as="p" className="text-grey-70">
                  {frontmatter.lede}
                </Text>
              ) : null}
            </div>
          ) : null}
        </div>
        {hast ? (
          <MarkdownBody
            hast={hast}
            availableForms={availableForms}
            hideStartLink={hideStartLink}
            contactRecords={contactRecords}
            formId={frontmatter.form_id}
            review={review}
          />
        ) : null}
      </div>
    </div>
  )
}

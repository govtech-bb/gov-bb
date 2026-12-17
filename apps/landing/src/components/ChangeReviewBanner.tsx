import { Link, StatusBanner } from '@govtech-bb/react'
import { useLocation } from '@tanstack/react-router'
import type { PageRevision } from '../lib/api-v2-page'
import type { ViewLevel } from '../lib/frontmatter'
import type { PageReview } from '../lib/page-review'
import { EXIT_TO_PAGE } from '../lib/preview'

const STATUS: Record<PageRevision['status'], string> = {
  draft: 'The change is still being written.',
  submitted: 'The change is waiting for approval.',
}

/**
 * Shown above a page to a reviewer who sees a change that isn't published
 * yet (#4333). The page under it is already the changed page. `level` is the
 * page's visibility: under a page in Preview, or moved under one by the
 * change, the public may see the page or not, so the banner claims only that
 * the public can't see the change.
 */
export function ChangeReviewBanner({
  revision,
  level,
  startFormHidden,
  review,
}: {
  revision: PageRevision
  level: ViewLevel
  /** The public gets a 404 here: a `/start` step whose live form isn't
   * public (#4369). */
  startFormHidden: boolean
  /** What the change highlights, and the other changes it makes (#4334). */
  review?: PageReview
}) {
  // `level` is the page's visibility after the change. A change that keeps
  // the page's place and visibility leaves it as the public sees it now: stop
  // previewing on the page, keeping its query (#4369). Otherwise, or when the
  // page's live form gates it, the public may get a 404 here, so go home.
  const { searchStr } = useLocation()
  const exit = new URLSearchParams(searchStr)
  const stays =
    level === 'public' &&
    !startFormHidden &&
    !revision.changes.some(
      ({ field }) => field === 'parent_id' || field === 'visibility',
    )
  exit.set('preview', stays ? EXIT_TO_PAGE : 'exit')
  const highlights =
    review &&
    (review.title !== undefined ||
      review.blocks.length > 0 ||
      review.removed.length > 0)
  return (
    <StatusBanner
      variant="beta"
      rounded
      className="mb-6"
      role="region"
      aria-labelledby="change-review-banner-heading"
    >
      <p id="change-review-banner-heading" className="font-bold">
        This page has a change that is not published yet
      </p>
      <p>
        You are seeing the page with the change.{' '}
        {level === 'public'
          ? 'The public still sees the current page.'
          : 'The public cannot see this change.'}
      </p>
      <p>{STATUS[revision.status]}</p>
      {highlights ? (
        <p>
          The changes on the page are highlighted. Select a highlight to see the
          text before and after.
        </p>
      ) : null}
      {review?.fields.length ? (
        <>
          <p className="font-bold">Other changes</p>
          <dl className="space-y-xs">
            {review.fields.map(({ label, before, after }, index) => (
              <div key={index}>
                <dt className="font-bold">{label}</dt>
                <dd className="wrap-anywhere">{`Before: ${before}`}</dd>
                <dd className="wrap-anywhere">{`After: ${after}`}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
      <p>
        <Link href={`?${exit}`}>Stop previewing</Link> to see the site as the
        public sees it.
      </p>
    </StatusBanner>
  )
}

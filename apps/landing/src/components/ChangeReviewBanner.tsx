import { Link, StatusBanner } from '@govtech-bb/react'
import type { PageRevision } from '../lib/api-v2-page'
import type { PageReview } from '../lib/page-review'

const STATUS: Record<PageRevision['status'], string> = {
  draft: 'The change is still being written.',
  submitted: 'The change is waiting for approval.',
}

/**
 * Shown above a live page to a reviewer who sees a change that isn't
 * published yet (#4333). The page under it is already the changed page.
 */
export function ChangeReviewBanner({
  revision,
  review,
}: {
  revision: PageRevision
  /** What the change highlights, and the changes the page doesn't show (#4334). */
  review?: PageReview
}) {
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
        You are seeing the page with the change. The public still sees the
        current page.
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
          <p className="font-bold">Changes not shown on the page</p>
          <dl className="space-y-xs">
            {review.fields.map(({ label, before, after }) => (
              <div key={label}>
                <dt className="font-bold">{label}</dt>
                <dd className="wrap-anywhere">{`Before: ${before}`}</dd>
                <dd className="wrap-anywhere">{`After: ${after}`}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
      <p>
        <Link href="?preview=exit">Stop previewing</Link> to see the site as the
        public sees it.
      </p>
    </StatusBanner>
  )
}

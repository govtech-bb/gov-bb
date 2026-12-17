import { Link, StatusBanner } from '@govtech-bb/react'
import type { PageRevision } from '../lib/api-v2-page'
import type { ViewLevel } from '../lib/frontmatter'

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
}: {
  revision: PageRevision
  level: ViewLevel
}) {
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
      <p>
        <Link href="?preview=exit">Stop previewing</Link> to see the site as the
        public sees it.
      </p>
    </StatusBanner>
  )
}

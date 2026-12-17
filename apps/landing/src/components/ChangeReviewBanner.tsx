import { Link, StatusBanner } from '@govtech-bb/react'
import type { PageRevision } from '../lib/api-v2-page'

const STATUS: Record<PageRevision['status'], string> = {
  draft: 'The change is still being written.',
  submitted: 'The change is waiting for approval.',
}

/**
 * Shown above a live page to a reviewer who sees a change that isn't
 * published yet (#4333). The page under it is already the changed page.
 */
export function ChangeReviewBanner({ revision }: { revision: PageRevision }) {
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
      <p>
        <Link href="?preview=exit">Stop previewing</Link> to see the site as the
        public sees it.
      </p>
    </StatusBanner>
  )
}

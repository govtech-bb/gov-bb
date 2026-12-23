import { Fragment, forwardRef } from 'react'
import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Header as GovHeader,
  Link as GovLink,
  LinkButton,
  OfficialBanner,
  StatusBanner,
} from '@govtech-bb/react'
import { PRIMARY_NAV } from '@govtech-bb/content/primary-nav'
import type { PrimaryNavTarget } from '@govtech-bb/content/primary-nav'
import { assetUrl } from '../lib/asset-url'
import { CHAT_URL } from '../lib/chat-url'
import { TRACKER_URL } from '../lib/tracker-url'

// The DS Header renders links via `href`; map it to TanStack Router's `to` for
// client-side navigation, and forward the ref so focus management keeps working.
type RouterLinkProps = ComponentPropsWithoutRef<'a'> & { href: string }
const RouterLink = forwardRef<HTMLAnchorElement, RouterLinkProps>(
  ({ href, ...props }, ref) => <Link ref={ref} to={href} {...props} />,
)
RouterLink.displayName = 'RouterLink'

/**
 * How landing links each primary nav item. The forms header renders the same
 * list from `@govtech-bb/content/primary-nav` (#3626).
 */
const NAV_LINKS: Record<PrimaryNavTarget, (label: string) => ReactNode> = {
  'about-barbados': (label) => (
    <GovLink href="/about-barbados" linkComponent={RouterLink}>
      {label}
    </GovLink>
  ),
  services: (label) => (
    <GovLink href="/services" linkComponent={RouterLink}>
      {label}
    </GovLink>
  ),
  /*
    A plain anchor, deliberately: the tracker is a separate app on its
    own origin, so RouterLink would hand an external URL to TanStack's
    client-side router.

    Not `external` either — that adds target="_blank", and the estate's
    convention is that its own apps stay in the same tab: StartLink
    sends people to the forms app that way, and the Ask Assistant
    button below does the same. `external` is for links off the
    platform (gov.bb, WhatsApp, Maps).

    MarkdownLink.tsx does NOT make the same call, and the note that
    said it did was wrong: it treats every href that is not `/`, `#` or
    `tel:` as external and adds target="_blank". It only sees a URL
    string, so it cannot tell an estate host from a third party. That
    means this URL written in page markdown would open a new tab while
    this nav link does not — a real inconsistency, left alone here
    because teaching MarkdownLink about estate hosts would change
    behaviour for every other link it renders.
  */
  tracker: (label) => <GovLink href={TRACKER_URL}>{label}</GovLink>,
  chat: (label) => <LinkButton href={CHAT_URL}>{label}</LinkButton>,
}

/**
 * The site chrome. The caller decides whether About Barbados is listed: the
 * root, from its route context (`aboutBarbadosListed`).
 */
export default function Header({
  assetBase,
  showAboutBarbados,
}: {
  assetBase?: string
  showAboutBarbados: boolean
}) {
  return (
    <>
      <OfficialBanner
        imageSrc={assetUrl('/images/govbb-crest.svg', assetBase)}
        imageAlt=""
        showLearnMore={false}
      />
      <GovHeader
        homeHref="/"
        logoAlt="Go to the alpha.gov.bb homepage"
        logoSrc={assetUrl('/images/govbb-logo.svg', assetBase)}
        linkComponent={RouterLink}
        nav={PRIMARY_NAV.filter(
          ({ target }) => target !== 'about-barbados' || showAboutBarbados,
        ).map(({ target, label }) => (
          <Fragment key={target}>{NAV_LINKS[target](label)}</Fragment>
        ))}
        navAriaLabel="Primary navigation"
      />
      <StatusBanner variant="alpha" fullWidth>
        <p>
          This page is in{' '}
          <GovLink href="/what-we-mean-by-alpha" linkComponent={RouterLink}>
            Alpha
          </GovLink>
          .
        </p>
      </StatusBanner>
    </>
  )
}

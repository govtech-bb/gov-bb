import { Footer, FooterLink } from '@govtech-bb/react'
import { assetUrl } from '../lib/asset-url'

const links = [
  { label: 'Home', href: '/', event: 'footer-home' },
  {
    label: 'Terms & Conditions',
    href: '/terms-conditions',
    event: 'footer-terms',
  },
  // Careers link removed: its Greenhouse board (govtechbarbados) was taken down
  // and returns 404 (#3362). Re-add with a working URL when one exists.
]

/** Public site footer; the CMS preview supplies an asset origin and no analytics callback. */
export function SiteFooter({
  assetBase,
  onNavigate,
}: {
  assetBase?: string
  onNavigate?: (event: string) => void
}) {
  return (
    <Footer
      className="print:hidden"
      coatSrc={assetUrl('/images/govbb-crest.svg', assetBase)}
      copy={`© ${new Date().getFullYear()} Government of Barbados`}
    >
      {links.map(({ label, href, event }) => (
        <FooterLink
          key={label}
          href={href}
          onClick={onNavigate ? () => onNavigate(event) : undefined}
        >
          {label}
        </FooterLink>
      ))}
    </Footer>
  )
}

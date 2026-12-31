import { createFileRoute } from '@tanstack/react-router'
import { Heading, Link, Text } from '@govtech-bb/react'
import { HelpfulBox } from '../components/HelpfulBox'
import { ServiceSearch } from '../components/ServiceSearch'
import { isDigitalService, isVisible, PAGES } from '../content/registry'
import { getApiV2CatalogEntries } from '../lib/api-v2-site'
import { apiV2Unavailable } from '../lib/api-v2-unavailable'
import { sitePath } from '../lib/breadcrumb-trail'
import { pageHead } from '../lib/page-head'
import { deriveVisibilityOverlay } from '../lib/service-status'

export const Route = createFileRoute('/services')({
  head: () =>
    pageHead(
      'Government services',
      'Browse all digital government services available on alpha.gov.bb.',
      { path: '/services' },
    ),
  // api_v2 mode replaces the static list (ADR 0132); the catalog is A to Z.
  // With no catalog to show, the unavailable page, never the static list
  // (ADR 0146).
  loader: async ({ context }) => {
    if (context.categoryTree.kind === 'disabled') return null
    // A failed call from the browser is an outage too, as for search.
    const catalog = await getApiV2CatalogEntries().catch(() => null)
    if (!catalog) throw apiV2Unavailable('catalog for /services')
    return catalog
      .filter((p) => p.stage === 'alpha')
      .map((p) => {
        const href = sitePath(p.url)
        return {
          title: p.title,
          href,
          slug: href.slice(1),
          digital: p.digital,
        }
      })
  },
  component: ServicesPage,
})

function ServicesPage() {
  const { level, serviceStatuses } = Route.useRouteContext()
  const overlay = deriveVisibilityOverlay(serviceStatuses)
  const items =
    Route.useLoaderData() ??
    PAGES.filter(
      (p) =>
        p.frontmatter.stage === 'alpha' &&
        !p.slug.endsWith('/start') &&
        isVisible(p, level, overlay),
    )
      .map((p) => ({
        title: p.frontmatter.title,
        href: `/${p.url}`,
        slug: p.url,
        digital: isDigitalService(p),
      }))
      .sort((a, b) => a.title.localeCompare(b.title))

  return (
    <>
      <section className="border-teal-20 border-b-4 bg-teal-10 py-8">
        <div className="govbb-width-container">
          <div className="flex flex-col gap-2">
            <Text as="p" className="font-bold">
              Search for a service
            </Text>
            <ServiceSearch source="services" viewer={level} overlay={overlay} />
          </div>
        </div>
      </section>

      <section className="pt-4 pb-8">
        <div className="govbb-width-container">
          <Heading as="h1" className="mb-s">
            Government services
          </Heading>
          <Text as="p" className="mb-s">
            These services are in alpha.
          </Text>
          {items.length > 0 ? (
            <ul className="flex flex-col gap-s">
              {items.map((item) => (
                <li
                  key={item.slug}
                  className="flex flex-col items-start gap-xs border-grey-20 border-b-2 py-s first:pt-0"
                >
                  <Link
                    href={item.href}
                    className="text-body leading-normal"
                    data-umami-event="service-click"
                    data-umami-event-slug={item.slug}
                    data-umami-event-title={item.title}
                  >
                    {item.title}
                  </Link>
                  <Text as="p" className="text-grey-70">
                    {item.digital ? 'Digital service' : 'Information service'}
                  </Text>
                </li>
              ))}
            </ul>
          ) : (
            <Text as="p">No government services yet.</Text>
          )}
        </div>
      </section>

      <div className="govbb-width-container">
        <HelpfulBox className="mb-4 lg:mb-16" />
      </div>
    </>
  )
}

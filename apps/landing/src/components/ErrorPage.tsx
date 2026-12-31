import { Heading, LinkButton, Text } from '@govtech-bb/react'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { isApiV2Unavailable } from '../lib/api-v2-unavailable'

interface ErrorPageAction {
  label: string
  href: string
}

interface ErrorPageProps {
  title: string
  intro: React.ReactNode
  suggestions: React.ReactNode[]
  secondary?: ErrorPageAction
  primary?: ErrorPageAction
}

export function ErrorPage({
  title,
  intro,
  suggestions,
  secondary,
  primary,
}: ErrorPageProps) {
  return (
    <div className="govbb-width-container govbb-main-wrapper">
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2 lg:space-y-8">
          <Heading as="h1">{title}</Heading>
          <Text as="p">{intro}</Text>
          <div className="space-y-4">
            <Heading as="h3">Suggestions:</Heading>
            <ul className="list-disc space-y-2 ps-8">
              {suggestions.map((s, i) => (
                <li key={i}>
                  <Text as="span">{s}</Text>
                </li>
              ))}
            </ul>
          </div>
          {(secondary || primary) && (
            <div className="flex flex-wrap gap-4 pt-2">
              {secondary && (
                <LinkButton href={secondary.href} variant="secondary">
                  {secondary.label}
                </LinkButton>
              )}
              {primary && (
                <LinkButton href={primary.href} variant="primary">
                  {primary.label}
                </LinkButton>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** The site's error page: a loader or render failed, so the response is a 500. */
export function ServerErrorPage() {
  return (
    <ErrorPage
      title="Something went wrong on our end"
      intro={
        <>
          We're experiencing a technical problem. This isn't your fault. Our
          team has been notified and is working to fix it.
        </>
      }
      suggestions={[
        'Refresh the page and try again',
        'Return to the homepage',
        'Try again in a few minutes',
        'Contact us if the problem continues',
      ]}
      secondary={{ label: 'Contact us', href: '/feedback' }}
      primary={{ label: 'Return to homepage', href: '/' }}
    />
  )
}

/**
 * api_v2 is down and landing has no kept copy of the page, so the response is
 * a 503 (ADR 0146). Never the static markdown, which may be out of date.
 */
export function UnavailablePage() {
  return (
    <ErrorPage
      title="Sorry, this page is not available right now"
      intro="Try again later."
      suggestions={[
        'Refresh the page in a few minutes',
        'Return to the homepage',
      ]}
      primary={{ label: 'Return to homepage', href: '/' }}
    />
  )
}

/** A failed route: the unavailable page for an api_v2 outage, else the error page. */
export function RouteErrorPage({ error }: ErrorComponentProps) {
  return isApiV2Unavailable(error) ? <UnavailablePage /> : <ServerErrorPage />
}

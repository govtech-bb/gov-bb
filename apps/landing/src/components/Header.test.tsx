/**
 * @vitest-environment jsdom
 */
import { forwardRef } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHAT_URL } from '../lib/chat-url'
import { TRACKER_URL } from '../lib/tracker-url'
import Header from './Header'

vi.mock('@tanstack/react-router', () => ({
  Link: forwardRef<HTMLAnchorElement, { to: string }>(
    ({ to, ...props }, ref) => <a ref={ref} href={to} {...props} />,
  ),
}))

afterEach(cleanup)

describe('Header', () => {
  it('lists About Barbados when the caller says it is visible', () => {
    render(<Header showAboutBarbados />)

    expect(
      screen.getAllByRole('link', { name: 'About Barbados' })[0],
    ).toHaveProperty('pathname', '/about-barbados')
  })

  it('omits About Barbados when the caller says it is hidden', () => {
    render(<Header showAboutBarbados={false} />)

    expect(screen.queryByRole('link', { name: 'About Barbados' })).toBeNull()
    expect(screen.getAllByRole('link', { name: 'Services' })).not.toHaveLength(
      0,
    )
  })

  it('lists the primary nav in order, each with its own link', () => {
    render(<Header showAboutBarbados />)

    const links = within(
      screen.getByRole('navigation', { name: 'Primary navigation' }),
    ).getAllByRole('link')
    expect(
      links.map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['About Barbados', '/about-barbados'],
      ['Services', '/services'],
      ['Track my application', TRACKER_URL],
      ['Ask Assistant', CHAT_URL],
    ])
  })

  it('resolves brand images against the asset origin when one is given', () => {
    const { container } = render(
      <Header assetBase="https://alpha.gov.bb" showAboutBarbados={false} />,
    )

    expect(
      container.querySelector(
        'img[src="https://alpha.gov.bb/images/govbb-crest.svg"]',
      ),
    ).not.toBeNull()
    expect(
      container.querySelector(
        'img[src="https://alpha.gov.bb/images/govbb-logo.svg"]',
      ),
    ).not.toBeNull()
  })
})

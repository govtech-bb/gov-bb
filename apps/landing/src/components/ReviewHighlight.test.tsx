/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ReactRouter from '@tanstack/react-router'
import { processMarkdown } from '../utils/markdown/processor'
import { compareBodies } from '../lib/page-review'
import type { PageReview } from '../lib/page-review'
import { bakeStartLinkFormId } from '../utils/markdown/plugins'
import { MarkdownContent } from './markdown/MarkdownContent'
import { ChangeHighlight } from './ReviewHighlight'

// StartLink reads useLocation for analytics.
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof ReactRouter>()),
  useLocation: () => ({ pathname: '/test' }),
}))

afterEach(cleanup)

const LIVE = 'Keep this.\n\nOld fee.\n\nGone soon.\n\nThe end.'
const CHANGED =
  'Keep this.\n\nNew fee, see [fees](/fees).\n\nThe end.\n\nBrand new.'

/** The changed page, with a reviewer's highlights when `reviewed`. */
async function renderPage(reviewed: boolean, title?: string) {
  const hast = (await processMarkdown(CHANGED)).hast
  const review: PageReview = {
    ...compareBodies((await processMarkdown(LIVE)).hast, hast),
    ...(title !== undefined && { title }),
    fields: [],
  }
  return render(
    <MarkdownContent
      frontmatter={{
        title: 'Register a birth',
        categories: ['family'],
        visibility: 'public',
      }}
      hast={hast}
      review={reviewed ? review : undefined}
    />,
  )
}

/** The panel a highlight's button opens. */
const panelOf = (button: HTMLElement) =>
  document.getElementById(button.getAttribute('aria-controls') ?? '')!

describe('a reviewer’s highlights (#4334)', () => {
  it('opens the text before and after under an edited block, and closes it again', async () => {
    await renderPage(true)
    const button = screen.getByRole('button', {
      name: 'Changed: show the text before and after',
    })
    const panel = panelOf(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hidden).toBe(true)

    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(panel.hidden).toBe(false)
    expect(panel.textContent).toBe(
      'BeforeOld fee.AfterNew fee, see fees (/fees).',
    )

    fireEvent.click(button)
    expect(panel.hidden).toBe(true)
  })

  it('opens from a click on the highlighted text, but not on a link in it', async () => {
    await renderPage(true)
    const button = screen.getByRole('button', { name: /^Changed/ })
    fireEvent.click(screen.getByRole('link', { name: 'fees' }))
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByText(/New fee/, { selector: 'p' }))
    expect(button.getAttribute('aria-expanded')).toBe('true')
  })

  it('marks an added block, with nothing before it', async () => {
    await renderPage(true)
    const button = screen.getByRole('button', {
      name: 'Added: show the new text',
    })
    fireEvent.click(button)
    expect(panelOf(button).textContent).toBe(
      'BeforeNot on the live page.AfterBrand new.',
    )
  })

  it('shows a marker where text was removed, which opens the removed text', async () => {
    await renderPage(true)
    const button = screen.getByRole('button', {
      name: 'Text removed here: show the removed text',
    })
    // Where the block was: after the edited block, before the kept one.
    const marker = button.closest('.review-highlight')!
    expect(marker.previousElementSibling?.textContent).toContain('New fee')
    expect(marker.nextElementSibling?.textContent).toBe('The end.')
    fireEvent.click(button)
    expect(panelOf(button).textContent).toBe('Removed textGone soon.')
  })

  it('highlights a changed title in place', async () => {
    await renderPage(true, 'Register your baby')
    const heading = screen.getByRole('heading', { level: 1 })
    const button = screen.getAllByRole('button', { name: /^Changed/ })[0]
    expect(heading.closest('.review-highlight')).toBe(
      button.closest('.review-highlight'),
    )
    fireEvent.click(button)
    expect(panelOf(button).textContent).toBe(
      'BeforeRegister your babyAfterRegister a birth',
    )
  })

  it('shows the public no highlight at all', async () => {
    const { container } = await renderPage(false)
    expect(container.querySelector('.review-highlight')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(container.textContent).not.toContain('Gone soon.')
  })

  it('keeps each highlight on its block when a Start link above it is hidden', async () => {
    // A top-level Start link the visitor may not see, above an edited block.
    const body = (text: string) =>
      `:::action{form="birth"}\nStart now\n:::\n\n${text}\n\nThe end.`
    const compile = async (text: string) => {
      const { hast } = await processMarkdown(body(text))
      bakeStartLinkFormId(hast, 'birth')
      return hast
    }
    const hast = await compile('New fee.')
    render(
      <MarkdownContent
        frontmatter={{
          title: 'Register a birth',
          categories: ['family'],
          visibility: 'public',
          form_id: 'birth',
        }}
        hast={hast}
        hideStartLink
        review={{
          ...compareBodies(await compile('Old fee.'), hast),
          fields: [],
        }}
      />,
    )
    expect(screen.queryByText('Start now')).toBeNull()
    const button = screen.getByRole('button', { name: /^Changed/ })
    // The block itself, not only its text in the closed panel.
    expect(
      screen
        .getByText('New fee.', { selector: 'p' })
        .closest('.review-highlight'),
    ).toBe(button.closest('.review-highlight'))
  })

  it('says when the text is the same but something else changed', async () => {
    render(<ChangeHighlight before="Fee" after="Fee" />)
    fireEvent.click(screen.getByRole('button'))
    expect(
      screen.getByText(
        'The text is the same. Something else in this block changed.',
      ),
    ).toBeTruthy()
  })

  it('stays closed after a click on a summary or label, or at the end of a text selection', () => {
    render(
      <ChangeHighlight before="a" after="b">
        <details>
          <summary>More</summary>
        </details>
        <label>
          Pick <input type="checkbox" />
        </label>
        <p>Some text.</p>
      </ChangeHighlight>,
    )
    const button = screen.getByRole('button', { name: /^Changed/ })
    fireEvent.click(screen.getByText('More'))
    fireEvent.click(screen.getByText(/Pick/))
    const selection = vi
      .spyOn(window, 'getSelection')
      .mockReturnValue({ toString: () => 'Some' } as Selection)
    fireEvent.click(screen.getByText('Some text.'))
    expect(button.getAttribute('aria-expanded')).toBe('false')
    selection.mockRestore()
    fireEvent.click(screen.getByText('Some text.'))
    expect(button.getAttribute('aria-expanded')).toBe('true')
  })
})

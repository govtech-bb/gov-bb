import { describe, expect, it, vi } from 'vitest'
import { processMarkdown } from '../utils/markdown/processor'
import type { ApiV2Page, PageRevision } from './api-v2-page'
import { compareBodies, reviewOf } from './page-review'

const hast = async (markdown: string) => (await processMarkdown(markdown)).hast

/** The changed blocks' text and the removed blocks' text, as a reviewer sees them. */
async function compare(live: string, changed: string) {
  const changedHast = await hast(changed)
  const { blocks, removed } = compareBodies(await hast(live), changedHast)
  // Where each removed block shows: the text of the block it comes before.
  const textAt = (index: number) => {
    const node = changedHast.children[index]
    return node && 'children' in node && node.children[0]?.type === 'text'
      ? node.children[0].value
      : 'the end'
  }
  return {
    blocks: blocks.map(({ before, after }) => ({ before, after })),
    removed: removed.map(({ index, before }) => ({
      before,
      at: textAt(index),
    })),
  }
}

describe('compareBodies (#4334)', () => {
  it('finds nothing when the bodies match', async () => {
    expect(await compare('One.\n\nTwo.', 'One.\n\nTwo.')).toEqual({
      blocks: [],
      removed: [],
    })
  })

  it('pairs an edited block with the block it replaces', async () => {
    expect(
      await compare('One.\n\nTwo.\n\nThree.', 'One.\n\nSecond.\n\nThree.'),
    ).toEqual({ blocks: [{ before: 'Two.', after: 'Second.' }], removed: [] })
  })

  it('marks a new block as added, with nothing before', async () => {
    expect(await compare('One.\n\nThree.', 'One.\n\nTwo.\n\nThree.')).toEqual({
      blocks: [{ before: undefined, after: 'Two.' }],
      removed: [],
    })
  })

  it('puts a removed block where it was, before the next kept block', async () => {
    expect(await compare('One.\n\nTwo.\n\nThree.', 'One.\n\nThree.')).toEqual({
      blocks: [],
      removed: [{ before: 'Two.', at: 'Three.' }],
    })
  })

  it('puts a block removed from the end at the end', async () => {
    expect(await compare('One.\n\nTwo.', 'One.')).toEqual({
      blocks: [],
      removed: [{ before: 'Two.', at: 'the end' }],
    })
  })

  it('pairs blocks in order and shows what is left over as removed', async () => {
    expect(
      await compare(
        'One.\n\nTwo.\n\nThree.\n\nFour.',
        'One.\n\nSecond.\n\nFour.',
      ),
    ).toEqual({
      blocks: [{ before: 'Two.', after: 'Second.' }],
      removed: [{ before: 'Three.', at: 'Four.' }],
    })
  })

  it('sees a change of formatting, and keeps a list on separate lines', async () => {
    expect(await compare('- a\n- b', '- a\n- **b**')).toEqual({
      blocks: [{ before: 'a\nb', after: 'a\nb' }],
      removed: [],
    })
  })

  it('keeps a heading another of the same name renumbers', async () => {
    expect(
      await compare(
        'Intro.\n\n## Fees\n\nFree.',
        '## Fees\n\nNew.\n\nIntro.\n\n## Fees\n\nFree.',
      ),
    ).toEqual({
      blocks: [
        { before: undefined, after: 'Fees' },
        { before: undefined, after: 'New.' },
      ],
      removed: [],
    })
  })

  it('compares a heading as a block of its own', async () => {
    expect(
      await compare('## Fees\n\nFree.', '## What it costs\n\nFree.'),
    ).toEqual({
      blocks: [{ before: 'Fees', after: 'What it costs' }],
      removed: [],
    })
  })

  it('highlights a changed in-page link', async () => {
    expect(
      await compare('[See the fees](#fees)', '[See the fees](#costs)'),
    ).toEqual({
      blocks: [
        { before: 'See the fees (#fees)', after: 'See the fees (#costs)' },
      ],
      removed: [],
    })
  })

  it('shows where a link goes, so a changed address is seen', async () => {
    expect(await compare('[Apply](/old)', '[Apply](/new)')).toEqual({
      blocks: [{ before: 'Apply (/old)', after: 'Apply (/new)' }],
      removed: [],
    })
  })

  it('shows where a button goes, so a changed button address is seen', async () => {
    expect(
      await compare(
        ':::action{href="/old"}\nApply\n:::',
        ':::action{href="/new"}\nApply\n:::',
      ),
    ).toEqual({
      blocks: [{ before: 'Apply (/old)', after: 'Apply (/new)' }],
      removed: [],
    })
  })

  it('shows the number a legacy contact holds, so a changed number is seen', async () => {
    const contact = async (number: string) => {
      const compiled = await processMarkdown(
        `<contacts>\n<contact label="DEM Emergency Line" number="${number}" tel="tel:+1${number.replaceAll('-', '')}" emergency></contact>\n</contacts>`,
        { html: 'legacy' },
      )
      return compiled.hast
    }
    expect(
      compareBodies(
        await contact('246-438-7575'),
        await contact('246-438-7576'),
      ),
    ).toEqual({
      blocks: [
        {
          index: 0,
          before:
            'DEM Emergency Line 246-438-7575 (tel:+12464387575) (emergency number)',
          after:
            'DEM Emergency Line 246-438-7576 (tel:+12464387576) (emergency number)',
        },
      ],
      removed: [],
    })
  })

  it('names the record a contact block shows', async () => {
    expect(
      await compare(
        '::contact{collection="offices" record="bridgetown" fields="phone"}',
        '::contact{collection="offices" record="oistins" fields="phone,email"}',
      ),
    ).toEqual({
      blocks: [
        {
          before: 'Contact details from offices: bridgetown (phone)',
          after: 'Contact details from offices: oistins (phone,email)',
        },
      ],
      removed: [],
    })
  })

  it("shows a component's title and an image's description", async () => {
    expect(
      await compare(
        ':::details{summary="More"}\nText.\n:::\n\n![A map](/a.png)',
        ':::details{summary="Fees"}\nText.\n:::\n\n![A new map](/a.png)',
      ),
    ).toMatchObject({
      blocks: [
        { before: 'More\nText.', after: 'Fees\nText.' },
        { before: 'Image: A map (/a.png)', after: 'Image: A new map (/a.png)' },
      ],
    })
  })
})

async function page(
  revision: PageRevision,
  overrides: Partial<ApiV2Page> = {},
): Promise<ApiV2Page & { revision: PageRevision }> {
  return {
    slug: 'register-a-birth',
    url: 'family/register-a-birth',
    frontmatter: {
      title: 'Register a birth',
      categories: ['family'],
      visibility: 'public',
    },
    body: 'Text.',
    hast: await hast('Text.'),
    hideStartLinks: false,
    breadcrumbs: [
      { name: 'Family', url: '/family' },
      { name: 'Register a birth', url: '/family/register-a-birth' },
    ],
    revision,
    ...overrides,
  }
}

const change = (...changes: PageRevision['changes']): PageRevision => ({
  status: 'submitted',
  changes,
})

describe('reviewOf (#4334)', () => {
  const noLiveRead = () => {
    throw new Error('the live page was read')
  }

  it('keeps the live title of a renamed page', async () => {
    const review = await reviewOf(
      await page(change({ field: 'title', live: 'Old', proposed: 'New' })),
      noLiveRead,
    )
    expect(review).toEqual({
      title: 'Old',
      blocks: [],
      removed: [],
      fields: [],
    })
  })

  it('compares the live body with the changed page body', async () => {
    const review = await reviewOf(
      await page(
        change({ field: 'body_markdown', live: 'Was.', proposed: 'Text.' }),
      ),
      noLiveRead,
    )
    expect(review.blocks).toEqual([
      { index: 0, before: 'Was.', after: 'Text.' },
    ])
  })

  it('shows HTML in the live body as text, as the page does (#3609)', async () => {
    const live = 'Bring <strong>ID</strong>.'
    const review = await reviewOf(
      await page(change({ field: 'body_markdown', live, proposed: 'Text.' })),
      noLiveRead,
    )
    expect(review.blocks).toEqual([{ index: 0, before: live, after: 'Text.' }])
  })

  it("doesn't flag a Start link when only its text around it changes", async () => {
    const body = ':::action{target="form"}\nStart now\n:::'
    const changed = await page(
      change({
        field: 'body_markdown',
        live: `Intro.\n\n${body}`,
        proposed: `New intro.\n\n${body}`,
      }),
      {
        frontmatter: {
          title: 't',
          categories: [],
          form_id: 'register-birth',
          visibility: 'public',
        },
      },
    )
    const { hast: changedHast } = await processMarkdown(`New intro.\n\n${body}`)
    const { bakeStartLinkFormId } = await import('../utils/markdown/plugins')
    bakeStartLinkFormId(changedHast, 'register-birth')
    const review = await reviewOf({ ...changed, hast: changedHast }, noLiveRead)
    expect(review.blocks.map((block) => block.after)).toEqual(['New intro.'])
  })

  it('lists each changed setting the page does not show', async () => {
    const review = await reviewOf(
      await page(
        change(
          { field: 'url', live: '/family/a', proposed: '/family/b' },
          { field: 'description', live: null, proposed: 'How to register' },
          { field: 'visibility', live: 'public', proposed: 'preview' },
          { field: 'form_id', live: 'birth', proposed: null },
          {
            field: 'frontmatter',
            live: { lede: 'Old intro', keywords: ['birth'] },
            proposed: {
              lede: 'New intro',
              keywords: ['birth'],
              stage: 'alpha',
            },
          },
        ),
      ),
      noLiveRead,
    )
    expect(review.fields).toEqual([
      { label: 'Page address', before: '/family/a', after: '/family/b' },
      { label: 'Search description', before: 'None', after: 'How to register' },
      {
        label: 'Who can see the page',
        before: 'Everyone',
        after: 'Only people with the preview link',
      },
      { label: 'Online form', before: 'birth', after: 'None' },
      { label: 'Introduction', before: 'Old intro', after: 'New intro' },
      { label: 'Stage', before: 'None', after: 'alpha' },
    ])
  })

  it('names the categories and parent pages a move goes between, not their ids', async () => {
    const readLive = vi.fn(async () =>
      page(change(), {
        frontmatter: {
          title: 't',
          categories: ['work'],
          subcategory: 'jobs',
          visibility: 'public',
        },
        breadcrumbs: [
          { name: 'Work', url: '/work' },
          { name: 'Jobs', url: '/work/jobs' },
          { name: 'Find a job', url: '/work/jobs/find' },
          { name: 'Register a birth', url: '/work/jobs/find/x' },
        ],
      }),
    )
    const review = await reviewOf(
      await page(
        change(
          { field: 'category_id', live: 'id-1', proposed: 'id-2' },
          { field: 'parent_id', live: 'id-3', proposed: null },
        ),
      ),
      readLive,
    )
    expect(review.fields).toEqual([
      { label: 'Category', before: 'Work > Jobs', after: 'Family' },
      { label: 'Page it sits under', before: 'Find a job', after: 'None' },
    ])
    expect(readLive).toHaveBeenCalledTimes(1)
  })

  it('says the new parent is not available when the reviewer cannot see it', async () => {
    // api_v2 leaves a draft parent out of the reviewer's trail.
    const review = await reviewOf(
      await page(change({ field: 'parent_id', live: null, proposed: 'id-9' })),
      async () => page(change()),
    )
    expect(review.fields).toEqual([
      { label: 'Page it sits under', before: 'None', after: 'Not available' },
    ])
  })

  it('lists the content in the banner when the live body no longer compiles', async () => {
    const review = await reviewOf(
      await page(
        change({ field: 'body_markdown', live: '::nope', proposed: 'Text.' }),
      ),
      noLiveRead,
    )
    expect(review).toMatchObject({
      blocks: [],
      fields: [{ label: 'Page content', before: '::nope', after: 'Text.' }],
    })
  })

  it('says a live value is not available when the live page cannot be read', async () => {
    const review = await reviewOf(
      await page(
        change({ field: 'category_id', live: 'id-1', proposed: null }),
        {
          frontmatter: { title: 't', categories: [], visibility: 'public' },
          breadcrumbs: [{ name: 't', url: '/t' }],
        },
      ),
      async () => undefined,
    )
    expect(review.fields).toEqual([
      { label: 'Category', before: 'Not available', after: 'None' },
    ])
  })
})

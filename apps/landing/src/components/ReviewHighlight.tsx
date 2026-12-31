import { useId, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'

/**
 * What a reviewer sees of a change not published yet (#4334): a highlight
 * around what the change adds or edits, and a marker where it takes text out.
 * The label says what happened, so colour isn't the only sign. The label is a
 * button that opens a panel under the highlight with the text before and
 * after; a click anywhere else on the highlight does the same.
 */

const KINDS = {
  changed: { label: 'Changed', tone: 'border-yellow-60 bg-yellow-10' },
  added: { label: 'Added', tone: 'border-green-60 bg-green-10' },
  removed: { label: 'Text removed here', tone: 'border-red-60 bg-red-10' },
} as const

type Kind = keyof typeof KINDS

/** Text as a reviewer reads it in a panel, or a note that there is none. */
function Text({ value, empty }: { value?: string; empty: string }) {
  return value ? (
    <dd className="whitespace-pre-line wrap-anywhere">{value}</dd>
  ) : (
    <dd className="text-grey-70 italic">{empty}</dd>
  )
}

function Highlight({
  kind,
  action,
  children,
  panel,
}: {
  kind: Kind
  /** What the button does, read out after its label. */
  action: string
  children?: ReactNode
  panel: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const toggle = () => setOpen((was) => !was)
  // A click on a link, a button or the open panel does its own thing.
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    // Nor does the end of selecting text to copy it.
    if (
      !target.closest(
        `a, button, input, select, textarea, summary, label, [id="${id}"]`,
      ) &&
      !window.getSelection()?.toString()
    )
      toggle()
  }
  return (
    // The button is the keyboard's way in; this click is a larger target.
    <div
      className={`review-highlight cursor-pointer rounded-sm border-l-4 px-s py-xs ${KINDS[kind].tone}`}
      onClick={onClick}
    >
      <button
        type="button"
        className="cursor-pointer rounded-sm border border-grey-80 bg-white-00 px-xs text-body-sm font-bold text-black-00 underline-offset-2 hover:underline"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
      >
        {KINDS[kind].label}
        <span className="sr-only">: {action}</span>
      </button>
      {children ? <div className="mt-xs">{children}</div> : null}
      <div
        id={id}
        hidden={!open}
        className="mt-xs cursor-auto rounded-sm border border-grey-40 bg-white-00 p-s"
      >
        {panel}
      </div>
    </div>
  )
}

/** Something the change adds (no `before`) or edits, with its text before and after. */
export function ChangeHighlight({
  before,
  after,
  children,
}: {
  before?: string
  after?: string
  children?: ReactNode
}) {
  const added = before === undefined
  return (
    <Highlight
      kind={added ? 'added' : 'changed'}
      action={added ? 'show the new text' : 'show the text before and after'}
      panel={
        <>
          {before === after ? (
            <p className="mb-xs">
              The text is the same. Something else in this block changed.
            </p>
          ) : null}
          <dl className="space-y-xs">
            <dt className="font-bold">Before</dt>
            <Text
              value={before}
              empty={added ? 'Not on the live page.' : 'No text.'}
            />
            <dt className="font-bold">After</dt>
            <Text value={after} empty="No text." />
          </dl>
        </>
      }
    >
      {children}
    </Highlight>
  )
}

/** Where the change takes text out, with that text. */
export function RemovedMarker({ text }: { text?: string }) {
  return (
    <Highlight
      kind="removed"
      action="show the removed text"
      panel={
        <dl className="space-y-xs">
          <dt className="font-bold">Removed text</dt>
          <Text value={text} empty="No text." />
        </dl>
      }
    />
  )
}

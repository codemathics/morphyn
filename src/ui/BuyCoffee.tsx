/**
 * A tip-jar that belongs to this studio, not a pasted badge.
 *
 * The line is the ask. A pair of 8px squares next to it never read as frames,
 * so the mark is gone. Destination is buy me a coffee; the control is ours.
 */

const BMC_HREF = 'https://buymeacoffee.com/codemathics'

export function BuyCoffee() {
  return (
    <a
      className="coffee"
      href={BMC_HREF}
      target="_blank"
      rel="noreferrer"
    >
      buy the next frame a coffee
    </a>
  )
}

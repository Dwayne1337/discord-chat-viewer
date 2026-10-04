/** Paint only changed rows, using absolute coordinates to avoid wrapping and scrolling. */
export function frameUpdate(previous: string | undefined, frame: string): string {
  const before = previous?.split('\n') ?? [], after = frame.split('\n')
  const updates: string[] = []
  for (let row = 0; row < after.length; row++) {
    if (after[row] !== before[row]) updates.push(`\x1b[${row+1};1H${after[row]}\x1b[0m`)
  }
  return updates.length ? '\x1b[?2026h'+updates.join('')+'\x1b[?2026l' : ''
}

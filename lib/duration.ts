/**
 * Compute time, written the way someone reads it out loud.
 *
 * Deliberately coarse: nobody cares that an extraction took 2m 14.238s, and
 * trailing precision on a number that varies with GPU load reads as false
 * accuracy.
 */
export function formatDuration(ms: number): string {
  if (!ms || ms < 0) return "—"
  if (ms < 1000) return "<1s"

  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`

  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    const rest = seconds % 60
    return rest ? `${minutes}m ${rest}s` : `${minutes}m`
  }

  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours}h ${rest}m` : `${hours}h`
}

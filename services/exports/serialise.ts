/**
 * `sizeBytes` is a bigint in the database, and `JSON.stringify` throws on one.
 * Widen at the boundary instead: a zip size is far below 2^53, so Number is
 * lossless here and every client keeps seeing a plain number.
 */
export function serialiseExport<T extends { sizeBytes: bigint | null }>(
  row: T,
): Omit<T, "sizeBytes"> & { sizeBytes: number | null } {
  return { ...row, sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes) }
}

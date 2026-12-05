const ISO_TIMESTAMP = /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?(?:Z|[+-]\\d{2}:\\d{2})$/;
const SQLITE_UTC_TIMESTAMP = /^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?$/;

export function parseStoredProposalTimestamp(value) {
  if (typeof value !== "string") return null;
  let normalized;
  if (ISO_TIMESTAMP.test(value)) {
    normalized = value;
  } else if (SQLITE_UTC_TIMESTAMP.test(value)) {
    normalized = value.replace(" ", "T") + "Z";
  } else {
    return null;
  }
  const parsed = new Date(normalized);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const SQLITE_UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/;

function hasValidCalendarFields(match, offsetStart) {
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (offsetStart !== undefined) {
    const offsetHour = Number(match[offsetStart]);
    const offsetMinute = Number(match[offsetStart + 1]);
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  return true;
}

export function parseStoredProposalTimestamp(value) {
  if (typeof value !== "string") return null;
  let normalized;
  const isoMatch = ISO_TIMESTAMP.exec(value);
  if (isoMatch) {
    if (!hasValidCalendarFields(isoMatch, 10)) return null;
    normalized = value;
  } else {
    const sqliteMatch = SQLITE_UTC_TIMESTAMP.exec(value);
    if (!sqliteMatch || !hasValidCalendarFields(sqliteMatch)) return null;
    normalized = value.replace(" ", "T") + "Z";
  }
  const parsed = new Date(normalized);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

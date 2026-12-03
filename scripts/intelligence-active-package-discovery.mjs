const ACTIVE_STATUSES = new Set(["queued", "in_progress", "waiting_retry"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function getActiveIntelligencePackageIds(diagnostics = {}) {
  const blockers = Array.isArray(diagnostics?.packages?.blockers)
    ? diagnostics.packages.blockers.slice(0, 10) : [];
  const ids = [];
  const seen = new Set();
  for (const item of blockers) {
    const id = typeof item?.id === "string" ? item.id : "";
    if (!UUID_PATTERN.test(id) || !ACTIVE_STATUSES.has(item?.status) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

const REPORTS_REPOSITORY = "Mehranmsh/mehran-intelligence-reports";
const API_ROOT = "https://api.github.com/repos/" + REPORTS_REPOSITORY + "/contents/";
const DAILY_LEDGER_ROOT = "intelligence-ai-budget/daily";
const MAX_CONFLICT_RETRIES = 5;
const MAX_DIAGNOSTICS = 30;
const MAX_LEDGER_BYTES = 65536;
const PRODUCT_CAPS = Object.freeze({
  music: 6000,
  social: 3000,
  intelligence: 7000
});
const CUSTOMER_DAILY_CAP = 2000;
const INTELLIGENCE_GLOBAL_DAILY_CAP = 9000;
const INTELLIGENCE_DEFAULT_DAILY_CAP = 4500;

function safeText(value, max = 240) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function validDayKey(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(value + "T00:00:00.000Z").toISOString().slice(0, 10) === value;
}

function emptyLedger(dayKey) {
  return {
    schema_version: 1,
    day_key: dayKey,
    music_reserved: 0,
    social_reserved: 0,
    intelligence_reserved: 0,
    total_reserved: 0,
    request_count: 0,
    reservations: {},
    diagnostics: [],
    updated_at: new Date().toISOString()
  };
}

function normalizeLedger(value, dayKey) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.schema_version !== 1 || value.day_key !== dayKey) {
    throw new Error("GitHub AI budget ledger schema or day key is invalid.");
  }
  const result = emptyLedger(dayKey);
  for (const key of ["music_reserved", "social_reserved", "intelligence_reserved", "total_reserved", "request_count"]) {
    const count = value[key] === undefined ? 0 : value[key];
    if (!Number.isSafeInteger(count) || count < 0 || count > 1000000000) {
      throw new Error("GitHub AI budget ledger contains an invalid counter.");
    }
    result[key] = count;
  }
  if (value.reservations !== undefined && (!value.reservations || typeof value.reservations !== "object" || Array.isArray(value.reservations))) {
    throw new Error("GitHub AI budget ledger reservations are invalid.");
  }
  result.reservations = {};
  for (const [reservationId, reservation] of Object.entries(value.reservations || {})) {
    if (!/^[0-9a-f-]{36}$/i.test(reservationId) || !reservation || typeof reservation !== "object" ||
        !PRODUCT_CAPS[reservation.product] || !Number.isSafeInteger(reservation.reservedCredits) ||
        reservation.reservedCredits < 1) {
      throw new Error("GitHub AI budget ledger contains an invalid reservation.");
    }
    result.reservations[reservationId] = {
      product: reservation.product,
      reservedCredits: reservation.reservedCredits
    };
  }
  if (value.diagnostics !== undefined && !Array.isArray(value.diagnostics)) {
    throw new Error("GitHub AI budget ledger diagnostics are invalid.");
  }
  result.diagnostics = (Array.isArray(value.diagnostics) ? value.diagnostics : [])
    .filter(row => row && typeof row === "object" && !Array.isArray(row))
    .slice(-MAX_DIAGNOSTICS)
    .map(row => ({
      traceId: safeText(row.traceId, 100),
      attemptedAt: safeText(row.attemptedAt, 40),
      provider: safeText(row.provider, 40),
      reason: safeText(row.reason, 80),
      model: safeText(row.model, 120),
      errorName: safeText(row.errorName, 60),
      errorCode: safeText(row.errorCode, 60),
      httpStatus: Number.isInteger(row.httpStatus) ? row.httpStatus : null,
      errorMessage: safeText(row.errorMessage, 240),
      causeName: safeText(row.causeName, 60),
      causeMessage: safeText(row.causeMessage, 240),
      errorStack: safeText(row.errorStack, 600)
    }));
  result.updated_at = typeof value.updated_at === "string" ? value.updated_at.slice(0, 40) : result.updated_at;
  return result;
}

function getToken(env) {
  const token = typeof env?.MEHRAN_REPORTS_GITHUB_TOKEN === "string"
    ? env.MEHRAN_REPORTS_GITHUB_TOKEN.trim() : "";
  if (token.length < 40 || token.length > 500) {
    throw new Error("GitHub-backed AI budget ledger is not configured.");
  }
  return token;
}

function headers(token) {
  return {
    "Accept": "application/vnd.github+json",
    "Authorization": "Bearer " + token,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "MEHRAN-INTELLIGENCE-AI-Budget-Ledger"
  };
}

function encodeBase64Utf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64Utf8(value) {
  if (typeof value !== "string") throw new Error("GitHub AI budget ledger content is missing.");
  const binary = atob(value.replace(/\s+/g, ""));
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodedPath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

function ledgerPath(dayKey) {
  if (!validDayKey(dayKey)) throw new Error("Invalid UTC AI budget day key.");
  return DAILY_LEDGER_ROOT + "/" + dayKey + ".json";
}

async function readContentsFile(env, path) {
  const token = getToken(env);
  const response = await fetch(API_ROOT + encodedPath(path), {
    method: "GET",
    headers: headers(token),
    signal: AbortSignal.timeout(12000)
  });
  if (response.status === 404) return { exists: false, sha: null, text: null };
  if (!response.ok) throw new Error("GitHub AI budget ledger read failed (HTTP " + response.status + ").");
  const body = await response.json();
  if (body?.encoding !== "base64" || typeof body.content !== "string") {
    throw new Error("GitHub AI budget ledger response encoding is invalid.");
  }
  const text = decodeBase64Utf8(body.content);
  if (new TextEncoder().encode(text).byteLength > MAX_LEDGER_BYTES) {
    throw new Error("GitHub AI budget ledger exceeded its size limit.");
  }
  return { exists: true, sha: safeText(body.sha, 80), text };
}

async function writeContentsFile(env, path, text, sha, message) {
  const token = getToken(env);
  const payload = {
    message: safeText(message, 120),
    content: encodeBase64Utf8(text),
    ...(sha ? { sha } : {})
  };
  const expectedText = text;
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const response = await fetch(API_ROOT + encodedPath(path), {
      method: "PUT",
      headers: { ...headers(token), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000)
    });
    if (response.ok) return true;
    if (response.status === 409 || response.status === 422) return false;
    if (response.status !== 429 && response.status < 500) {
      throw new Error("GitHub AI budget ledger write failed (HTTP " + response.status + ").");
    }

    // GitHub may commit a Contents API write and still return a transient 5xx.
    // Read back before retrying so a successful reservation is never duplicated.
    let current;
    try {
      current = await readContentsFile(env, path);
    } catch {
      throw new Error("GitHub AI budget ledger write outcome is unknown after HTTP " + response.status + ".");
    }
    if (current.exists && current.text === expectedText) return true;

    // Retry only while the original base is still current. If another writer
    // moved the file, return a conflict so mutateLedger reloads and re-evaluates
    // the budget decision against the latest ledger.
    const baseStillCurrent = sha
      ? current.exists && current.sha === sha
      : !current.exists;
    if (!baseStillCurrent) return false;
    if (attempt === maxAttempts - 1) {
      throw new Error("GitHub AI budget ledger write failed after bounded transient retries (HTTP " + response.status + ").");
    }
  }
  return false;
}

async function loadLedger(env, dayKey) {
  const file = await readContentsFile(env, ledgerPath(dayKey));
  if (!file.exists) return { ledger: emptyLedger(dayKey), sha: null, exists: false };
  let parsed;
  try { parsed = JSON.parse(file.text); }
  catch { throw new Error("GitHub AI budget ledger JSON is corrupt."); }
  return { ledger: normalizeLedger(parsed, dayKey), sha: file.sha, exists: true };
}

async function mutateLedger(env, dayKey, update, message) {
  const path = ledgerPath(dayKey);
  for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
    const current = await loadLedger(env, dayKey);
    const decision = update(current.ledger);
    if (!decision || decision.write !== true) return decision?.result;
    current.ledger.updated_at = new Date().toISOString();
    const text = JSON.stringify(current.ledger, null, 2) + "\n";
    if (new TextEncoder().encode(text).byteLength > MAX_LEDGER_BYTES) {
      throw new Error("GitHub AI budget ledger update exceeded its size limit.");
    }
    const saved = await writeContentsFile(env, path, text, current.sha, message);
    if (saved) return decision.result;
  }
  throw new Error("GitHub AI budget ledger remained contended after bounded retries.");
}

export async function reserveWorkersAIBudget(env, reservedCredits, productKey = "social", budgetPolicy = {}) {
  const selectedCap = PRODUCT_CAPS[productKey];
  if (!selectedCap || !Number.isInteger(reservedCredits) || reservedCredits < 1 || reservedCredits > (productKey === "intelligence" ? INTELLIGENCE_GLOBAL_DAILY_CAP : CUSTOMER_DAILY_CAP)) {
    throw new Error("Workers AI budget reservation request is invalid.");
  }
  const dayKey = new Date().toISOString().slice(0, 10);
  const requestedProductCap = Number(budgetPolicy?.dailyCreditCap);
  const productCap = productKey === "intelligence"
    ? Math.min(selectedCap, Number.isInteger(requestedProductCap) && requestedProductCap > 0
      ? requestedProductCap : INTELLIGENCE_DEFAULT_DAILY_CAP)
    : selectedCap;
  return mutateLedger(env, dayKey, ledger => {
    const productColumn = productKey + "_reserved";
    const currentProductReserved = ledger[productColumn];
    const totalAllowed = productKey === "intelligence"
      ? ledger.total_reserved + reservedCredits <= INTELLIGENCE_GLOBAL_DAILY_CAP
      : ledger.music_reserved + ledger.social_reserved + reservedCredits <= CUSTOMER_DAILY_CAP;
    const productAllowed = currentProductReserved + reservedCredits <= productCap;
    if (!totalAllowed || !productAllowed) {
      return {
        write: false,
        result: {
          allowed: false,
          product: productKey,
          reservedCredits: null,
          productReservedCredits: currentProductReserved,
          totalReservedCredits: ledger.total_reserved,
          requestCount: ledger.request_count,
          dayKey
        }
      };
    }
    const reservationId = crypto.randomUUID();
    ledger[productColumn] += reservedCredits;
    ledger.total_reserved += reservedCredits;
    ledger.request_count += 1;
    ledger.reservations[reservationId] = { product: productKey, reservedCredits };
    return {
      write: true,
      result: {
        allowed: true,
        product: productKey,
        reservationId,
        reservedCredits,
        productReservedCredits: ledger[productColumn],
        totalReservedCredits: ledger.total_reserved,
        requestCount: ledger.request_count,
        dayKey
      }
    };
  }, "Reserve Workers AI daily budget " + dayKey);
}

export async function releaseWorkersAIBudget(env, reservation) {
  const reservationId = reservation?.reservationId;
  const dayKey = reservation?.dayKey;
  if (typeof reservationId !== "string" || !/^[0-9a-f-]{36}$/i.test(reservationId) || !validDayKey(dayKey)) {
    return false;
  }
  return mutateLedger(env, dayKey, ledger => {
    const active = ledger.reservations[reservationId];
    if (!active) return { write: false, result: false };
    const productColumn = active.product + "_reserved";
    const released = Math.min(active.reservedCredits, ledger[productColumn]);
    ledger[productColumn] = Math.max(0, ledger[productColumn] - released);
    ledger.total_reserved = Math.max(0, ledger.total_reserved - released);
    delete ledger.reservations[reservationId];
    return { write: true, result: released > 0 };
  }, "Release Workers AI daily budget " + dayKey);
}

export async function recordWorkersAIProviderDiagnostics(env, traceId, attempts, model = "") {
  if (!Array.isArray(attempts) || !attempts.length) return false;
  const dayKey = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  const safeTraceId = safeText(traceId, 100);
  return mutateLedger(env, dayKey, ledger => {
    for (const item of attempts.slice(0, 8)) {
      if (!item || typeof item !== "object") continue;
      ledger.diagnostics.push({
        traceId: safeTraceId,
        attemptedAt: now,
        provider: safeText(item.provider, 40),
        reason: safeText(item.reason, 80),
        model: safeText(item.model || model, 120),
        errorName: safeText(item.errorName, 60),
        errorCode: safeText(item.errorCode, 60),
        httpStatus: Number.isInteger(item.status) ? item.status : null,
        errorMessage: safeText(item.errorMessage, 240),
        causeName: safeText(item.causeName, 60),
        causeMessage: safeText(item.causeMessage, 240),
        errorStack: safeText(item.errorStack, 600)
      });
    }
    ledger.diagnostics = ledger.diagnostics.slice(-MAX_DIAGNOSTICS);
    return { write: true, result: true };
  }, "Record Workers AI diagnostics " + dayKey);
}

export async function readWorkersAIProviderDiagnostics(env, dayKey = new Date().toISOString().slice(0, 10)) {
  if (!validDayKey(dayKey)) throw new Error("Invalid UTC AI diagnostics day key.");
  const { ledger } = await loadLedger(env, dayKey);
  return ledger.diagnostics.slice().sort((a, b) => Date.parse(b.attemptedAt) - Date.parse(a.attemptedAt));
}

export async function getLatestWorkersAIDailyQuotaAt(env, dayKey = new Date().toISOString().slice(0, 10)) {
  const diagnostics = await readWorkersAIProviderDiagnostics(env, dayKey);
  const latest = diagnostics.find(item => item.provider === "cloudflare" && item.reason === "daily_quota");
  return latest?.attemptedAt || null;
}

export async function archiveLatestWorkersAIProviderDiagnostics(env) {
  const diagnostics = await readWorkersAIProviderDiagnostics(env);
  if (!diagnostics.length) return { stored: false, reason: "no_ai_failure_diagnostics" };
  const latest = diagnostics[0];
  const traceId = latest.traceId;
  const attempts = diagnostics.filter(item => item.traceId === traceId).slice(-8).reverse();
  const record = { schema_version: 1, trace_id: traceId, attempts };
  const date = latest.attemptedAt || new Date().toISOString();
  const safeTrace = traceId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100);
  const path = "diagnostics/workers-ai/" + date.slice(0, 4) + "/" + date.slice(5, 7) + "/" + safeTrace + ".json";
  const existing = await readContentsFile(env, path);
  const contentText = JSON.stringify(record, null, 2) + "\n";
  const sameArchive = file => {
    if (!file.exists) return false;
    try { return JSON.stringify(JSON.parse(file.text)) === JSON.stringify(record); }
    catch { return false; }
  };
  if (existing.exists) {
    if (sameArchive(existing)) return { stored: true, alreadyExists: true, path };
    throw new Error("Private AI diagnostics archive conflicts with the stored trace.");
  }
  const saved = await writeContentsFile(env, path, contentText, null, "Archive private Workers AI diagnostic " + safeTrace);
  if (saved) return { stored: true, alreadyExists: false, path };
  const afterConflict = await readContentsFile(env, path);
  if (sameArchive(afterConflict)) return { stored: true, alreadyExists: true, path };
  throw new Error("Private AI diagnostics archive could not be committed.");
}

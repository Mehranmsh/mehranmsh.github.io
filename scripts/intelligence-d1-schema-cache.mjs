const initializationByDatabase = new WeakMap();

export function runIntelligenceD1SchemaOnce(db, schemaKey, initialize) {
  if (!db || (typeof db !== "object" && typeof db !== "function")) {
    throw new TypeError("A D1 database binding is required.");
  }
  if (typeof schemaKey !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(schemaKey)) {
    throw new TypeError("A bounded D1 schema key is required.");
  }
  if (typeof initialize !== "function") {
    throw new TypeError("A D1 schema initializer callback is required.");
  }

  let schemas = initializationByDatabase.get(db);
  if (!schemas) {
    schemas = new Map();
    initializationByDatabase.set(db, schemas);
  }
  const existing = schemas.get(schemaKey);
  if (existing) return existing;

  const pending = Promise.resolve().then(initialize);
  schemas.set(schemaKey, pending);
  pending.catch(() => {
    if (schemas.get(schemaKey) === pending) schemas.delete(schemaKey);
  });
  return pending;
}

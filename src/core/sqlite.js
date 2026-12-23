let cachedSqliteModule;

export function getSqliteSync() {
  if (cachedSqliteModule !== undefined) return cachedSqliteModule;
  try {
    cachedSqliteModule = process.getBuiltinModule("node:sqlite") ?? null;
  } catch {
    cachedSqliteModule = null;
  }
  return cachedSqliteModule;
}

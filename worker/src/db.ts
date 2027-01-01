// Thin D1 helpers. Every learner-data query is scoped by user_id at
// the call site; these helpers only remove prepare/bind boilerplate.

export async function all<T>(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T[]> {
  const { results } = await db
    .prepare(sql)
    .bind(...params)
    .all<T>();
  return results;
}

export async function first<T>(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T | null> {
  return db
    .prepare(sql)
    .bind(...params)
    .first<T>();
}

export async function run(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<D1Result> {
  return db
    .prepare(sql)
    .bind(...params)
    .run();
}

/** "?, ?, ?" for IN (...) lists. Callers guarantee a non-empty list. */
export function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

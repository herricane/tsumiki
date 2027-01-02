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

/** A bound statement ready for `batch`. */
export function stmt(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): D1PreparedStatement {
  return db.prepare(sql).bind(...params);
}

/**
 * Execute many writes in one D1 round trip (db.batch runs them
 * sequentially server-side inside a transaction). Settlement used to
 * await each write in turn — dozens of serial round trips at
 * 30-100ms each made "正在保存进度" take seconds. Chunked at 50
 * statements per batch to stay well inside D1 limits.
 */
export async function batch(
  db: D1Database,
  statements: D1PreparedStatement[],
): Promise<D1Result[]> {
  const out: D1Result[] = [];
  for (let i = 0; i < statements.length; i += 50) {
    out.push(...(await db.batch(statements.slice(i, i + 50))));
  }
  return out;
}

/** "?, ?, ?" for IN (...) lists. Callers guarantee a non-empty list. */
export function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/** D1 allows at most 100 bound parameters per query; chunk IN lists
 *  at 90 ids so fixed params (user_id etc.) always fit (audit B3).
 *  `sql` must contain the literal token {IN} where the placeholder
 *  list goes; fixed params bind before the chunk's ids. */
export const IN_CHUNK = 90;

export async function allByIds<T>(
  db: D1Database,
  sql: string,
  fixedParams: unknown[],
  ids: string[],
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    out.push(
      ...(await all<T>(
        db,
        sql.replace("{IN}", placeholders(chunk.length)),
        ...fixedParams,
        ...chunk,
      )),
    );
  }
  return out;
}

export async function runByIds(
  db: D1Database,
  sql: string,
  fixedParams: unknown[],
  ids: string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    await run(
      db,
      sql.replace("{IN}", placeholders(chunk.length)),
      ...fixedParams,
      ...chunk,
    );
  }
}

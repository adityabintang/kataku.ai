import postgres from "postgres";
import { config } from "./config";

export const sql = postgres(config.databaseUrl, { max: 10 });

export async function withTenant<T>(
  orgId: string,
  userId: string,
  fn: (tx: typeof sql) => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`SELECT set_config('app.organization_id', ${orgId}, true)`;
    await tx`SELECT set_config('app.user_id', ${userId}, true)`;
    return fn(tx as unknown as typeof sql);
  }) as Promise<T>;
}

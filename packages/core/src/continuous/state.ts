import type { Kysely } from "kysely";
import type { Database } from "../db/schema";

export async function isContinuousPaused(
  db: Kysely<Database>,
  projectId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("continuousState")
    .select("paused")
    .where("projectId", "=", projectId)
    .executeTakeFirst();
  return Boolean(row?.paused);
}

export async function setContinuousPaused(
  db: Kysely<Database>,
  projectId: string,
  paused: boolean,
  now: string,
): Promise<void> {
  await db
    .insertInto("continuousState")
    .values({ projectId, paused: paused ? 1 : 0, updatedAt: now })
    .onConflict((conflict) =>
      conflict.column("projectId").doUpdateSet({ paused: paused ? 1 : 0, updatedAt: now }),
    )
    .execute();
}

import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { ZodType } from "zod";
import type { Database } from "../schema";

export async function getSetting(db: Kysely<Database>, key: string): Promise<string | undefined> {
  const row = await db
    .selectFrom("settings")
    .select("value")
    .where("key", "=", key)
    .executeTakeFirst();
  return row?.value;
}

export async function setSetting(db: Kysely<Database>, key: string, value: string): Promise<void> {
  await db
    .insertInto("settings")
    .values({ key, value, updatedAt: new Date().toISOString() })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        value: sql<string>`excluded.value`,
        updatedAt: sql<string>`excluded.updated_at`,
      }),
    )
    .execute();
}

export async function deleteSetting(db: Kysely<Database>, key: string): Promise<number> {
  const result = await db.deleteFrom("settings").where("key", "=", key).executeTakeFirst();
  return Number(result.numDeletedRows);
}

export async function getJsonSetting<T>(
  db: Kysely<Database>,
  key: string,
  schema: ZodType<T>,
): Promise<T | undefined> {
  const raw = await getSetting(db, key);
  if (raw === undefined) return undefined;
  return schema.parse(JSON.parse(raw));
}

export async function setJsonSetting(
  db: Kysely<Database>,
  key: string,
  value: unknown,
): Promise<void> {
  await setSetting(db, key, JSON.stringify(value));
}

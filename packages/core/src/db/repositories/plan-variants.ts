import { newId, type PlanVariantDto, type PlanVariantStatus } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../schema";

interface PlanVariantRow {
  id: string;
  projectId: string;
  name: string;
  label: string | null;
  status: PlanVariantStatus;
  prd: string | null;
  stack: string | null;
  tasks: string | null;
  summary: string;
  createdAt: string;
  updatedAt: string;
  selectedAt: string | null;
}

function toDto(row: PlanVariantRow): PlanVariantDto {
  return { ...row };
}

export interface SavePlanVariantInput {
  projectId: string;
  name: string;
  label?: string | null;
  prd?: string | null;
  stack?: string | null;
  tasks?: string | null;
  summary?: string;
}

export async function listPlanVariants(
  db: Kysely<Database>,
  projectId: string,
): Promise<PlanVariantDto[]> {
  const rows = await db
    .selectFrom("planVariants")
    .selectAll()
    .where("projectId", "=", projectId)
    .orderBy(sql`rowid`, "asc")
    .execute();
  return rows.map((row) => toDto(row as PlanVariantRow));
}

export async function getPlanVariantByName(
  db: Kysely<Database>,
  projectId: string,
  name: string,
): Promise<PlanVariantDto | undefined> {
  const row = await db
    .selectFrom("planVariants")
    .selectAll()
    .where("projectId", "=", projectId)
    .where("name", "=", name)
    .executeTakeFirst();
  return row ? toDto(row as PlanVariantRow) : undefined;
}

export async function getPlanVariantById(
  db: Kysely<Database>,
  id: string,
): Promise<PlanVariantDto | undefined> {
  const row = await db
    .selectFrom("planVariants")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  return row ? toDto(row as PlanVariantRow) : undefined;
}

export async function upsertPlanVariant(
  db: Kysely<Database>,
  input: SavePlanVariantInput,
): Promise<PlanVariantDto> {
  const name = input.name.trim();
  if (name.length === 0) throw new Error("Plan variant name cannot be empty");
  const now = new Date().toISOString();
  const existing = await getPlanVariantByName(db, input.projectId, name);
  if (existing) {
    await db
      .updateTable("planVariants")
      .set({
        label: input.label !== undefined ? input.label : existing.label,
        prd: input.prd !== undefined ? input.prd : existing.prd,
        stack: input.stack !== undefined ? input.stack : existing.stack,
        tasks: input.tasks !== undefined ? input.tasks : existing.tasks,
        summary: input.summary !== undefined ? input.summary : existing.summary,
        status: existing.status === "selected" ? "selected" : "draft",
        updatedAt: now,
      })
      .where("id", "=", existing.id)
      .execute();
    const updated = await getPlanVariantById(db, existing.id);
    if (!updated) throw new Error("Failed to update plan variant");
    return updated;
  }
  const id = newId("pvar");
  await db
    .insertInto("planVariants")
    .values({
      id,
      projectId: input.projectId,
      name,
      label: input.label ?? null,
      status: "draft",
      prd: input.prd ?? null,
      stack: input.stack ?? null,
      tasks: input.tasks ?? null,
      summary: input.summary ?? "",
      createdAt: now,
      updatedAt: now,
      selectedAt: null,
    })
    .execute();
  const created = await getPlanVariantById(db, id);
  if (!created) throw new Error("Failed to create plan variant");
  return created;
}

export async function markPlanVariantSelected(
  db: Kysely<Database>,
  projectId: string,
  name: string,
): Promise<PlanVariantDto | undefined> {
  const variant = await getPlanVariantByName(db, projectId, name);
  if (!variant) return undefined;
  const now = new Date().toISOString();
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable("planVariants")
      .set({ status: "archived", updatedAt: now })
      .where("projectId", "=", projectId)
      .where("id", "!=", variant.id)
      .where("status", "=", "selected")
      .execute();
    await trx
      .updateTable("planVariants")
      .set({ status: "selected", selectedAt: now, updatedAt: now })
      .where("id", "=", variant.id)
      .execute();
  });
  return getPlanVariantById(db, variant.id);
}

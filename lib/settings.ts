import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { isStyle, MAX_INSTRUCTIONS_CHARS, type Style } from "@/lib/styles";

export type UserSettings = { instructions: string; style: Style };

export async function getSettings(userId: string): Promise<UserSettings> {
  const [row] = await db().select().from(schema.userSettings).where(eq(schema.userSettings.userId, userId)).limit(1);
  return { instructions: row?.instructions ?? "", style: isStyle(row?.style) ? row.style : "balanced" };
}

export async function saveSettings(userId: string, s: Partial<UserSettings>): Promise<UserSettings> {
  const cur = await getSettings(userId);
  const next: UserSettings = {
    instructions: s.instructions !== undefined ? s.instructions.slice(0, MAX_INSTRUCTIONS_CHARS) : cur.instructions,
    style: s.style !== undefined && isStyle(s.style) ? s.style : cur.style,
  };
  await db()
    .insert(schema.userSettings)
    .values({ userId, ...next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.userSettings.userId, set: { ...next, updatedAt: new Date() } });
  return next;
}

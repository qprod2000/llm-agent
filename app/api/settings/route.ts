import { z } from "zod";
import { getSettings, saveSettings } from "@/lib/settings";
import { uidFromRequest } from "@/lib/session";
import { MAX_INSTRUCTIONS_CHARS, STYLES } from "@/lib/styles";

// Instruksi pribadi dan gaya jawaban bawaan milik user yang login (cookie uid).
const bodySchema = z.object({
  instructions: z.string().max(MAX_INSTRUCTIONS_CHARS).optional(),
  style: z.enum(STYLES).optional(),
});

export async function GET(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  return Response.json(await getSettings(userId), { headers: { "cache-control": "no-store" } });
}

export async function PUT(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: `Instruksi maksimal ${MAX_INSTRUCTIONS_CHARS} karakter` }, { status: 400 });
  return Response.json(await saveSettings(userId, body.data));
}

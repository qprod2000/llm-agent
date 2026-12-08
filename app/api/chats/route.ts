import { listChats } from "@/lib/chats";
import { uidFromRequest } from "@/lib/session";

export async function GET(req: Request) {
  const userId = await uidFromRequest(req);
  if (!userId) return Response.json({ error: "Sesi tidak valid" }, { status: 401 });
  return Response.json({ chats: await listChats(userId) });
}

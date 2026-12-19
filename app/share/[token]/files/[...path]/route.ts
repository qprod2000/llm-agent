import { get } from "@vercel/blob";
import { getSharedChat } from "@/lib/share";

type Ctx = { params: Promise<{ token: string; path: string[] }> };

// Gambar di chat yang dibagikan. Hanya file yang memang muncul di salinan
// chat itu yang boleh dibuka; file lain milik user tetap privat.
export async function GET(_req: Request, { params }: Ctx) {
  const { token, path } = await params;
  if (path.some((seg) => seg === ".." || seg === "." || seg === "")) return new Response("Bad path", { status: 400 });
  const shared = await getSharedChat(token);
  if (!shared) return new Response("Not found", { status: 404 });
  const pathname = path.join("/");
  if (path[0] !== "u" || !JSON.stringify(shared.messages).includes(`"/api/files/${pathname}"`)) {
    return new Response("Not found", { status: 404 });
  }
  const file = await get(pathname, { access: "private" });
  if (!file || file.statusCode !== 200) return new Response("Not found", { status: 404 });
  return new Response(file.stream, {
    headers: {
      "Content-Type": file.blob.contentType ?? "application/octet-stream",
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

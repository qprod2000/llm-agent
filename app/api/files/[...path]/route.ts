import { get } from "@vercel/blob";
import { uidFromRequest } from "@/lib/session";

type Ctx = { params: Promise<{ path: string[] }> };

// Menyajikan file dari Blob PRIVAT. Kepemilikan dicek dari prefiks path
// (u/<uid>/...), jadi URL ini tidak bisa dibuka oleh user lain.
export async function GET(req: Request, { params }: Ctx) {
  const userId = await uidFromRequest(req);
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const { path } = await params;
  if (path.some((seg) => seg === ".." || seg === "." || seg === "")) {
    return new Response("Bad path", { status: 400 });
  }
  const pathname = path.join("/");
  if (path[0] !== "u" || path[1] !== userId) return new Response("Not found", { status: 404 });

  const file = await get(pathname, { access: "private" });
  if (!file || file.statusCode !== 200) return new Response("Not found", { status: 404 });

  return new Response(file.stream, {
    headers: {
      "Content-Type": file.blob.contentType ?? "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

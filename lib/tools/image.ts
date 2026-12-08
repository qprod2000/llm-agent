import { put } from "@vercel/blob";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

/**
 * Tool generate gambar lewat Venice (opsional, berbayar). Aktif hanya jika
 * VENICE_API_KEY, VENICE_IMAGE_MODEL, dan BLOB_READ_WRITE_TOKEN terisi.
 *
 * - ID model TIDAK di-hardcode. Ambil dari `GET https://api.venice.ai/api/v1/models?type=image`.
 * - Parameter ukuran berbeda per model (width/height, aspect_ratio, atau
 *   resolution), jadi diisi lewat VENICE_IMAGE_PARAMS, misalnya
 *   {"width":1024,"height":1024} atau {"aspect_ratio":"1:1"} atau {"resolution":"1K"}.
 * - Gambar disimpan ke Blob dengan access "private". Browser memintanya lewat
 *   /api/files/..., yang memeriksa pemilik dari path. Model hanya menerima
 *   path pendek, bukan base64.
 */
export function imageTools(userId: string): ToolSet {
  const apiKey = process.env.VENICE_API_KEY;
  const model = process.env.VENICE_IMAGE_MODEL;
  if (!apiKey || !model || !process.env.BLOB_READ_WRITE_TOKEN) return {};

  let extra: Record<string, unknown> = {};
  if (process.env.VENICE_IMAGE_PARAMS) {
    extra = z.record(z.string(), z.unknown()).parse(JSON.parse(process.env.VENICE_IMAGE_PARAMS));
  }

  return {
    generate_image: tool({
      description: "Buat satu gambar dari deskripsi teks. Kembalikan URL gambar untuk ditampilkan ke user.",
      inputSchema: z.object({
        prompt: z.string().min(3).max(1500).describe("Deskripsi gambar yang diinginkan"),
      }),
      execute: async ({ prompt }, { toolCallId, abortSignal }) => {
        const res = await fetch("https://api.venice.ai/api/v1/image/generate", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model, prompt, format: "webp", ...extra }),
          signal: abortSignal,
        });
        if (!res.ok) {
          throw new Error(`Venice ${res.status}: ${(await res.text()).slice(0, 300)}`);
        }
        const data = (await res.json()) as { images?: string[] };
        const b64 = data.images?.[0];
        if (!b64) throw new Error("Venice tidak mengembalikan gambar");

        // Path diawali uid: dipakai /api/files untuk cek kepemilikan.
        // UUID acak karena toolCallId bisa kembar antar-run ("call_0").
        const pathname = `u/${userId}/img/${crypto.randomUUID()}-${toolCallId.replace(/[^\w-]/g, "")}.webp`;
        await put(pathname, Buffer.from(b64, "base64"), {
          access: "private",
          contentType: "image/webp",
          addRandomSuffix: false,
        });
        return { url: `/api/files/${pathname}`, prompt };
      },
    }),
  };
}

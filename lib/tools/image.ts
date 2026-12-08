import { put } from "@vercel/blob";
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
export function imageToolEnabled(): boolean {
  return Boolean(process.env.VENICE_API_KEY && process.env.VENICE_IMAGE_MODEL && process.env.BLOB_READ_WRITE_TOKEN);
}

export async function generateImageFile(userId: string, input: unknown): Promise<{ url: string; prompt: string }> {
  const { prompt } = z.object({ prompt: z.string().min(3).max(1500) }).parse(input);
  const apiKey = process.env.VENICE_API_KEY;
  const model = process.env.VENICE_IMAGE_MODEL;
  if (!apiKey || !model) throw new Error("Tool gambar tidak dikonfigurasi");

  let extra: Record<string, unknown> = {};
  if (process.env.VENICE_IMAGE_PARAMS) {
    extra = z.record(z.string(), z.unknown()).parse(JSON.parse(process.env.VENICE_IMAGE_PARAMS));
  }

  const res = await fetch("https://api.venice.ai/api/v1/image/generate", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt, format: "webp", ...extra }),
  });
  if (!res.ok) throw new Error(`Venice ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as { images?: string[] };
  const b64 = data.images?.[0];
  if (!b64) throw new Error("Venice tidak mengembalikan gambar");

  // Path diawali uid: dipakai /api/files untuk cek kepemilikan.
  const pathname = `u/${userId}/img/${crypto.randomUUID()}.webp`;
  await put(pathname, Buffer.from(b64, "base64"), {
    access: "private",
    contentType: "image/webp",
    addRandomSuffix: false,
  });
  return { url: `/api/files/${pathname}`, prompt };
}

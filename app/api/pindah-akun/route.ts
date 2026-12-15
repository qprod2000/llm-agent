// SEMENTARA: memindahkan seluruh data AI Chat dari satu akun Access ke akun
// lain (proyek, chat, riwayat run, story, file gambar di Blob). Tetap di balik
// Cloudflare Access, dan hanya bisa dijalankan oleh akun asal itu sendiri.
// Tanpa ?go=1 hanya menampilkan hitungan. Hapus route ini setelah dipakai.
import { copy, del, list } from "@vercel/blob";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { uidFromRequest } from "@/lib/session";

const FROM = "cf:8c24ae51-5259-5a0a-bf7a-7b82ce0b9588";
const TO = "cf:903ea452-c3dd-502c-8161-97e00a21f4ba";

async function counts(uid: string) {
  const q = db();
  const one = async (t: string) =>
    Number(((await q.execute(sql.raw(`select count(*)::int as n from ${t} where user_id = '${uid}'`))) as unknown as { n: number }[])[0]?.n ?? 0);
  let blobs = 0;
  let cursor: string | undefined;
  do {
    const r = await list({ prefix: `u/${uid}/`, cursor, limit: 1000 });
    blobs += r.blobs.length;
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return { projects: await one("projects"), chats: await one("chats"), runs: await one("runs"), stories: await one("stories"), blobs };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  if ((await uidFromRequest(req)) !== FROM) return new Response("Not found", { status: 404 });

  const before = { from: await counts(FROM), to: await counts(TO) };
  if (url.searchParams.get("go") !== "1") return Response.json({ dryRun: true, before });

  // 1. File Blob: salin ke prefiks akun tujuan, lalu hapus yang lama.
  const fromPrefix = `u/${FROM}/`;
  const toPrefix = `u/${TO}/`;
  let moved = 0;
  let cursor: string | undefined;
  const old: string[] = [];
  do {
    const r = await list({ prefix: fromPrefix, cursor, limit: 1000 });
    for (const b of r.blobs) {
      await copy(b.url, toPrefix + b.pathname.slice(fromPrefix.length), { access: "private", addRandomSuffix: false, allowOverwrite: true });
      old.push(b.url);
      moved++;
    }
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);

  // 2. Database: pindahkan kepemilikan dan perbarui tautan file di isi pesan.
  const q = db();
  await q.transaction(async (tx) => {
    for (const t of ["projects", "chats", "runs", "stories"]) {
      await tx.execute(sql.raw(`update ${t} set user_id = '${TO}' where user_id = '${FROM}'`));
    }
    const a = `u/${FROM}/`;
    const b = `u/${TO}/`;
    await tx.execute(sql.raw(`update messages set parts = replace(parts::text, '${a}', '${b}')::jsonb where parts::text like '%${a}%'`));
    await tx.execute(sql.raw(`update tool_calls set output = replace(output::text, '${a}', '${b}')::jsonb where output::text like '%${a}%'`));
    await tx.execute(sql.raw(`update stories set data = replace(data::text, '${a}', '${b}')::jsonb where data::text like '%${a}%'`));
    await tx.execute(sql.raw(`update project_files set content = replace(content, '${a}', '${b}') where content like '%${a}%'`));
  });

  if (old.length) await del(old);
  return Response.json({ moved, before, after: { from: await counts(FROM), to: await counts(TO) } });
}

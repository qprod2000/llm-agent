// Dipanggil Next.js sekali saat server boot.
//
// World lokal (dev / self-host satu proses) dan World Postgres perlu
// `world.start()` saat boot: di situlah run yang masih aktif ketika proses
// sebelumnya mati dimasukkan kembali ke antrean, sehingga workflow lanjut
// dari step terakhir. Tanpa ini, run yang terputus baru pulih saat World
// kebetulan dipakai lagi.
//
// Di Vercel tidak perlu (World Vercel memulihkan run sendiri, dan mengimpor
// workflow/runtime di sini hanya menambah waktu cold start).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && !process.env.VERCEL) {
    const { getWorld } = await import("workflow/runtime");
    const world = await getWorld();
    await world.start?.();
  }
}

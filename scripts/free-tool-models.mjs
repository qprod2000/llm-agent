// Daftar model GRATIS di OpenRouter yang mendukung tool calling.
// Pakai: npm run models            (tidak perlu API key)
//        npm run models -- --env   (cetak baris LLM_MODELS siap tempel)
//
// Catatan: "mendukung tools" di katalog bukan jaminan tool calling-nya bagus.
// Uji dulu beberapa model dengan pertanyaan yang butuh tool.

const res = await fetch("https://openrouter.ai/api/v1/models?supported_parameters=tools");
if (!res.ok) {
  console.error(`Gagal mengambil katalog: HTTP ${res.status}`);
  process.exit(1);
}
const { data } = await res.json();

const isFree = (m) =>
  m.id.endsWith(":free") || (Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0);

const models = data
  .filter((m) => isFree(m) && m.supported_parameters?.includes("tools"))
  .sort((a, b) => (b.context_length ?? 0) - (a.context_length ?? 0));

if (process.argv.includes("--env")) {
  console.log(`LLM_MODELS=${models.slice(0, 3).map((m) => m.id).join(",")}`);
} else {
  console.log(`${models.length} model gratis dengan tool calling:\n`);
  for (const m of models) {
    console.log(`${m.id.padEnd(60)} ctx ${String(m.context_length ?? "?").padStart(8)}`);
  }
}

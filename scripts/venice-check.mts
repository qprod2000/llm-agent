// Tes cepat koneksi ke API Venice: satu panggilan /chat/completions.
// Pakai: npm run venice:check [model]   (default: zai-org-glm-5-2)
// Key dibaca dari env VENICE_API_KEY (.env / .env.local, tidak di-commit).
import { generateText } from "ai";
import { OpenRouterWorkflowModel, VENICE_PREFIX } from "../lib/workflow-model.ts";

process.loadEnvFile?.(".env");
try { process.loadEnvFile(".env.local"); } catch {}

if (!process.env.VENICE_API_KEY) {
  console.error("VENICE_API_KEY belum diisi (.env atau .env.local)");
  process.exit(1);
}

const model = process.argv[2] ?? "zai-org-glm-5-2";
const started = Date.now();
const res = await generateText({
  model: new OpenRouterWorkflowModel([`${VENICE_PREFIX}${model}`]),
  prompt: "Balas singkat: sebutkan nama modelmu dalam satu kalimat.",
  maxOutputTokens: 2000,
});
console.log(`model   : ${res.response.modelId}`);
console.log(`jawaban : ${res.text.trim()}`);
if (res.reasoningText) console.log(`reasoning: ${res.reasoningText.length} karakter`);
console.log(`token   : in ${res.usage.inputTokens} / out ${res.usage.outputTokens} | ${Date.now() - started} ms`);

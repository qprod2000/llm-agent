// Gaya jawaban. Dipakai client (label) dan server (instruksi di system prompt).

export const STYLES = ["balanced", "creative", "precise", "concise", "detailed"] as const;
export type Style = (typeof STYLES)[number];

export const STYLE_LABEL: Record<Style, string> = {
  balanced: "Seimbang",
  creative: "Kreatif",
  precise: "Tepat",
  concise: "Ringkas",
  detailed: "Rinci",
};

export const STYLE_HINT: Record<Style, string> = {
  balanced: "Jawaban biasa: jelas dan secukupnya.",
  creative: "Lebih imajinatif: ide, analogi, dan bahasa yang hidup.",
  precise: "Utamakan akurasi dan fakta, sebut bila tidak yakin.",
  concise: "Langsung ke inti, pendek.",
  detailed: "Penjelasan lengkap langkah demi langkah dengan contoh.",
};

const STYLE_PROMPT: Record<Style, string> = {
  balanced: "",
  creative:
    "Gaya jawaban: kreatif. Boleh memberi ide segar, analogi, contoh, dan variasi bahasa yang hidup. Untuk fakta tetap jujur dan jangan mengarang.",
  precise:
    "Gaya jawaban: tepat dan faktual. Utamakan akurasi, gunakan istilah yang pasti, pisahkan fakta dari dugaan, dan katakan terus terang bila tidak yakin.",
  concise: "Gaya jawaban: ringkas. Langsung ke inti dalam beberapa kalimat atau poin, kecuali pengguna meminta penjelasan panjang.",
  detailed: "Gaya jawaban: rinci. Jelaskan langkah demi langkah, beri contoh, dan tutup dengan ringkasan singkat.",
};

export function isStyle(v: unknown): v is Style {
  return typeof v === "string" && (STYLES as readonly string[]).includes(v);
}

export const MAX_INSTRUCTIONS_CHARS = 4000;

/** Tambahan system prompt dari instruksi pribadi dan gaya. Kosong bila tidak ada. */
export function personalPrompt(instructions: string, style: Style): string {
  const parts: string[] = [];
  const ins = instructions.trim().slice(0, MAX_INSTRUCTIONS_CHARS);
  if (ins) parts.push(`INSTRUKSI PRIBADI PENGGUNA (ikuti selama tidak bertentangan dengan aturan di atas):\n${ins}`);
  if (STYLE_PROMPT[style]) parts.push(STYLE_PROMPT[style]);
  return parts.join("\n\n");
}

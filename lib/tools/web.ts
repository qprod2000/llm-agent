import { callMcpTool } from "@/lib/tools/mcp";

/**
 * Pencarian web untuk mode jawaban terbaik. Memakai tool pencarian dari
 * MCP_SERVERS (default Exa), dipanggil langsung oleh server sebelum model calon
 * menjawab: model uncensored tanpa tool calling pun mendapat informasi terbaru.
 */
export type WebSource = { title: string; url: string; published?: string };
export type WebSearchResult = { text: string; sources: WebSource[]; errors: string[] };

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> })?.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => (p.type === "text" ? (p.text ?? "") : ""))
    .join("\n")
    .trim();
}

/** Hasil Exa: blok "Title: …\nURL: …\nPublished: …" dipisah "---". */
function parseBlocks(raw: string): Array<{ source: WebSource | null; text: string }> {
  return raw
    .split(/\n-{3,}\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const title = block.match(/^Title:\s*(.+)$/m)?.[1]?.trim();
      const url = block.match(/^URL:\s*(\S+)$/m)?.[1]?.trim();
      const rawDate = block.match(/^Published:\s*(\S+)$/m)?.[1]?.trim();
      const published = rawDate && /^\d{4}-\d{2}/.test(rawDate) ? rawDate : undefined;
      return { source: url ? { title: title || url, url, published } : null, text: block };
    });
}

export async function webSearch(
  tool: string,
  queries: string[],
  perQuery: number,
  maxChars: number,
): Promise<WebSearchResult> {
  const [server, name] = tool.split("/");
  if (!server || !name) return { text: "", sources: [], errors: [`WEB_SEARCH_TOOL tidak valid: ${tool}`] };
  const errors: string[] = [];
  const settled = await Promise.all(
    queries.map(async (query) => {
      try {
        return parseBlocks(textOf(await callMcpTool(server, name, { query, numResults: perQuery })));
      } catch (e) {
        errors.push((e instanceof Error ? e.message : String(e)).slice(0, 200));
        return [];
      }
    }),
  );

  // Gabungkan hasil semua kata kunci, buang URL ganda, bagi rata jatah karakter.
  const seen = new Set<string>();
  const blocks = settled.flat().filter((b) => {
    const key = b.source?.url ?? b.text.slice(0, 200);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (blocks.length === 0) return { text: "", sources: [], errors };
  const per = Math.max(600, Math.floor(maxChars / blocks.length));
  const parts = blocks.map((b, i) => `[${i + 1}] ${b.text.length > per ? `${b.text.slice(0, per)} […]` : b.text}`);
  return {
    text: parts.join("\n\n").slice(0, maxChars),
    sources: blocks.flatMap((b) => (b.source ? [b.source] : [])),
    errors,
  };
}

import { createMCPClient } from "@ai-sdk/mcp";
import { z } from "zod";

/**
 * App ini adalah MCP CLIENT: tool seperti web search atau scrape diambil dari
 * MCP server (Streamable HTTP/SSE), tidak ditulis manual.
 *
 * MCP_SERVERS berisi JSON array, contoh:
 *   [{"name":"search","url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer xxx"}}]
 *
 * Di versi durable, koneksi MCP tidak bisa dibawa melintasi step. Karena itu
 * ada dua fungsi terpisah yang masing-masing membuka koneksi sendiri:
 * listMcpTools (sekali per run) dan callMcpTool (sekali per tool call).
 * Header (token) tidak pernah masuk ke event log workflow: yang tersimpan
 * hanya nama server, nama tool, dan skema input.
 */
const serverSchema = z.object({
  name: z.string().regex(/^[a-z0-9_-]{1,24}$/i),
  url: z.string().url(),
  type: z.enum(["http", "sse"]).default("http"),
  headers: z.record(z.string(), z.string()).optional(),
  /** Opsional: hanya izinkan tool tertentu dari server ini. */
  allow: z.array(z.string()).optional(),
});
type ServerConfig = z.infer<typeof serverSchema>;

function servers(): ServerConfig[] {
  const raw = process.env.MCP_SERVERS;
  if (!raw) return [];
  const parsed = z.array(serverSchema).safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`MCP_SERVERS tidak valid: ${parsed.error.message}`);
  return parsed.data;
}

async function connect(s: ServerConfig) {
  return createMCPClient({
    transport: { type: s.type, url: s.url, headers: s.headers, redirect: "error" },
    name: "llm-agent",
  });
}

export type McpToolDef = {
  /** Nama tool untuk model: "<server>_<tool>". */
  key: string;
  server: string;
  tool: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export async function listMcpTools(): Promise<{ tools: McpToolDef[]; errors: string[] }> {
  const tools: McpToolDef[] = [];
  const errors: string[] = [];
  await Promise.all(
    servers().map(async (s) => {
      let client: Awaited<ReturnType<typeof connect>> | undefined;
      try {
        client = await connect(s);
        const { tools: listed } = await client.listTools();
        for (const t of listed) {
          if (s.allow && !s.allow.includes(t.name)) continue;
          tools.push({
            key: `${s.name}_${t.name}`.slice(0, 64),
            server: s.name,
            tool: t.name,
            description: (t.description ?? "").slice(0, 1024),
            inputSchema: (t.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
          });
        }
      } catch (e) {
        // Satu server MCP mati tidak boleh menggagalkan seluruh chat.
        errors.push(`${s.name}: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        await client?.close().catch(() => {});
      }
    }),
  );
  tools.sort((a, b) => a.key.localeCompare(b.key));
  return { tools, errors };
}

export async function callMcpTool(server: string, tool: string, input: unknown): Promise<unknown> {
  const s = servers().find((x) => x.name === server);
  if (!s) throw new Error(`MCP server ${server} tidak dikonfigurasi`);
  if (s.allow && !s.allow.includes(tool)) throw new Error(`Tool ${tool} tidak diizinkan`);
  const client = await connect(s);
  try {
    const result = await client.callTool({ name: tool, arguments: (input ?? {}) as Record<string, unknown> });
    if (result.isError) {
      const text = Array.isArray(result.content)
        ? result.content.map((p) => (p.type === "text" ? p.text : "")).join(" ")
        : "";
      throw new Error(`Tool ${tool} gagal: ${text.slice(0, 500)}`);
    }
    return result;
  } finally {
    await client.close().catch(() => {});
  }
}

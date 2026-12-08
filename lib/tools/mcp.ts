import { createMCPClient } from "@ai-sdk/mcp";
import type { ToolSet } from "ai";
import { z } from "zod";

/**
 * App ini adalah MCP CLIENT: tool seperti web search atau scrape diambil dari
 * MCP server (Streamable HTTP/SSE), tidak ditulis manual.
 *
 * MCP_SERVERS berisi JSON array, contoh:
 *   [{"name":"search","url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer xxx"}}]
 *
 * Nama tool diberi prefiks "<name>_" supaya tool dari server berbeda tidak bentrok.
 */
const serverSchema = z.object({
  name: z.string().regex(/^[a-z0-9_-]{1,24}$/i),
  url: z.string().url(),
  type: z.enum(["http", "sse"]).default("http"),
  headers: z.record(z.string(), z.string()).optional(),
  /** Opsional: hanya izinkan tool tertentu dari server ini. */
  allow: z.array(z.string()).optional(),
});

function servers() {
  const raw = process.env.MCP_SERVERS;
  if (!raw) return [];
  const parsed = z.array(serverSchema).safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`MCP_SERVERS tidak valid: ${parsed.error.message}`);
  return parsed.data;
}

export type McpBundle = { tools: ToolSet; close: () => Promise<void>; errors: string[] };

export async function loadMcpTools(): Promise<McpBundle> {
  const list = servers();
  const clients: Array<{ close: () => Promise<void> }> = [];
  const tools: ToolSet = {};
  const errors: string[] = [];

  await Promise.all(
    list.map(async (s) => {
      try {
        const client = await createMCPClient({
          transport: { type: s.type, url: s.url, headers: s.headers, redirect: "error" },
          name: "llm-agent",
        });
        clients.push(client);
        const serverTools = await client.tools();
        for (const [toolName, t] of Object.entries(serverTools)) {
          if (s.allow && !s.allow.includes(toolName)) continue;
          tools[`${s.name}_${toolName}`.slice(0, 64)] = t as ToolSet[string];
        }
      } catch (e) {
        // Satu server MCP mati tidak boleh menggagalkan seluruh chat.
        errors.push(`${s.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  );

  return {
    tools,
    errors,
    close: async () => {
      await Promise.allSettled(clients.map((c) => c.close()));
    },
  };
}

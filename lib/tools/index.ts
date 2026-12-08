import type { ToolSet } from "ai";
import { imageTools } from "./image";
import { loadMcpTools } from "./mcp";
import { withLedger } from "./wrap";

export async function buildTools(opts: { userId: string; runId: string }) {
  const mcp = await loadMcpTools();
  const all: ToolSet = { ...mcp.tools, ...imageTools(opts.userId) };
  return {
    tools: withLedger(all, opts.runId),
    close: mcp.close,
    errors: mcp.errors,
  };
}

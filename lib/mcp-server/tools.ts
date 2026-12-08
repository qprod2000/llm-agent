// Tool untuk server MCP /api/mcp (dipakai klien MCP luar, mis. Claude Desktop).
// Tool proyek bekerja atas nama satu user: MCP_USER_ID (uid aplikasi, mis.
// "cf:<sub>" saat memakai Cloudflare Access). Tanpa MCP_USER_ID tool proyek
// tidak ditampilkan.

import { env } from "@/lib/env";
import { addProjectFile, getProject, isUuid, knowledgeChars, listProjectFiles, listProjects } from "@/lib/projects";
import { db, schema } from "@/lib/db";
import { and, asc, eq } from "drizzle-orm";

export type McpServerTool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  run: (args: Record<string, unknown>) => Promise<string> | string;
};

class ToolError extends Error {}

const MAX_FILE_CHARS = 100_000;

const getCurrentTime: McpServerTool = {
  name: "get_current_time",
  description: "Mengembalikan tanggal dan waktu saat ini untuk zona waktu tertentu (nama IANA, misalnya Asia/Jakarta).",
  inputSchema: {
    type: "object",
    properties: { timezone: { type: "string", description: "Nama zona waktu IANA. Default: Asia/Jakarta." } },
  },
  run(args) {
    const timeZone = typeof args.timezone === "string" && args.timezone ? args.timezone : "Asia/Jakarta";
    const now = new Date();
    try {
      const readable = new Intl.DateTimeFormat("id-ID", { timeZone, dateStyle: "full", timeStyle: "long" }).format(now);
      return `${readable} (${timeZone}); UTC: ${now.toISOString()}`;
    } catch {
      throw new ToolError(`Zona waktu tidak valid: ${timeZone}`);
    }
  },
};

// Kalkulator aman (tanpa eval).
function evaluate(expr: string): number {
  let i = 0;
  const peek = () => expr[i];
  const skip = () => {
    while (expr[i] === " ") i++;
  };

  function parseNumber(): number {
    skip();
    const start = i;
    while (i < expr.length && /[0-9.]/.test(expr[i])) i++;
    if (start === i) throw new ToolError(`Ekspresi tidak valid di posisi ${i + 1}`);
    const n = Number(expr.slice(start, i));
    if (Number.isNaN(n)) throw new ToolError("Angka tidak valid");
    return n;
  }

  function parsePrimary(): number {
    skip();
    if (peek() === "(") {
      i++;
      const v = parseAddSub();
      skip();
      if (peek() !== ")") throw new ToolError("Kurung tutup tidak ditemukan");
      i++;
      return v;
    }
    return parseNumber();
  }

  function parseUnary(): number {
    skip();
    if (peek() === "-") {
      i++;
      return -parseUnary();
    }
    if (peek() === "+") {
      i++;
      return parseUnary();
    }
    return parsePower();
  }

  function parsePower(): number {
    const base = parsePrimary();
    skip();
    if (peek() === "^") {
      i++;
      return Math.pow(base, parseUnary()); // pangkat bersifat right-associative
    }
    return base;
  }

  function parseMulDiv(): number {
    let v = parseUnary();
    for (;;) {
      skip();
      const op = peek();
      if (op !== "*" && op !== "/" && op !== "%") return v;
      i++;
      const r = parseUnary();
      if (op === "*") v *= r;
      else if (r === 0) throw new ToolError("Pembagian dengan nol");
      else v = op === "/" ? v / r : v % r;
    }
  }

  function parseAddSub(): number {
    let v = parseMulDiv();
    for (;;) {
      skip();
      const op = peek();
      if (op !== "+" && op !== "-") return v;
      i++;
      const r = parseMulDiv();
      v = op === "+" ? v + r : v - r;
    }
  }

  const result = parseAddSub();
  skip();
  if (i < expr.length) throw new ToolError(`Karakter tidak dikenal di posisi ${i + 1}: "${expr[i]}"`);
  return result;
}

const calculate: McpServerTool = {
  name: "calculate",
  description: "Menghitung ekspresi aritmetika. Mendukung + - * / % ^ dan tanda kurung, misalnya (12.5 + 3) * 4 ^ 2.",
  inputSchema: {
    type: "object",
    properties: { expression: { type: "string", description: "Ekspresi yang dihitung, maksimal 200 karakter." } },
    required: ["expression"],
  },
  run(args) {
    const expression = args.expression;
    if (typeof expression !== "string" || !expression.trim()) throw new ToolError("Parameter 'expression' wajib berupa teks.");
    if (expression.length > 200) throw new ToolError("Ekspresi terlalu panjang.");
    const value = evaluate(expression);
    if (!Number.isFinite(value)) throw new ToolError("Hasil tidak terdefinisi atau terlalu besar.");
    return String(value);
  },
};

// ---------- Tool proyek (milik MCP_USER_ID) ----------

function owner(): string {
  const uid = process.env.MCP_USER_ID?.trim();
  if (!uid) throw new ToolError("MCP_USER_ID belum diatur.");
  return uid;
}

async function ownedProject(args: Record<string, unknown>) {
  const id = args.project_id;
  if (typeof id !== "string" || !isUuid(id)) throw new ToolError("Parameter 'project_id' tidak valid. Lihat list_projects.");
  const p = await getProject(id, owner());
  if (!p) throw new ToolError("Proyek tidak ditemukan.");
  return p;
}

const projectIdProp = { project_id: { type: "string", description: "ID proyek dari list_projects." } };

const listProjectsTool: McpServerTool = {
  name: "list_projects",
  description: "Menampilkan daftar proyek di AI Chat (id, nama, deskripsi, jumlah chat).",
  inputSchema: { type: "object", properties: {} },
  async run() {
    const rows = await listProjects(owner());
    if (rows.length === 0) return "Belum ada proyek.";
    return rows
      .map((p) => `[${p.id}] ${p.name} (${p.chatCount} chat)${p.description ? ` - ${p.description}` : ""}`)
      .join("\n");
  },
};

const getProjectTool: McpServerTool = {
  name: "get_project",
  description: "Menampilkan instruksi, memori, dan daftar file pengetahuan sebuah proyek.",
  inputSchema: { type: "object", properties: projectIdProp, required: ["project_id"] },
  async run(args) {
    const p = await ownedProject(args);
    const files = await listProjectFiles(p.id);
    return [
      `# ${p.name}`,
      p.description ? `Deskripsi: ${p.description}` : "",
      `## Instruksi\n${p.instructions.trim() || "(kosong)"}`,
      `## Memori\n${p.memory.trim() || "(kosong)"}`,
      `## File (${files.length})\n${files.map((f) => `[${f.id}] ${f.name} (${f.chars} karakter)`).join("\n") || "(tidak ada)"}`,
    ]
      .filter(Boolean)
      .join("\n\n");
  },
};

const readProjectFile: McpServerTool = {
  name: "read_project_file",
  description: "Membaca isi satu file pengetahuan proyek.",
  inputSchema: {
    type: "object",
    properties: { ...projectIdProp, file_id: { type: "string", description: "ID file dari get_project." } },
    required: ["project_id", "file_id"],
  },
  async run(args) {
    const p = await ownedProject(args);
    const fileId = args.file_id;
    if (typeof fileId !== "string" || !isUuid(fileId)) throw new ToolError("Parameter 'file_id' tidak valid.");
    const [f] = await db()
      .select({ name: schema.projectFiles.name, content: schema.projectFiles.content })
      .from(schema.projectFiles)
      .where(and(eq(schema.projectFiles.id, fileId), eq(schema.projectFiles.projectId, p.id)));
    if (!f) throw new ToolError("File tidak ditemukan.");
    const max = env.toolOutputMaxChars * 4;
    return `# ${f.name}\n${f.content.length > max ? `${f.content.slice(0, max)}\n[…dipotong]` : f.content}`;
  },
};

const searchProjectFiles: McpServerTool = {
  name: "search_project_files",
  description: "Mencari teks (tidak peka huruf besar/kecil) di semua file pengetahuan sebuah proyek.",
  inputSchema: {
    type: "object",
    properties: { ...projectIdProp, query: { type: "string", description: "Kata atau frasa yang dicari." } },
    required: ["project_id", "query"],
  },
  async run(args) {
    const p = await ownedProject(args);
    const q = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
    if (!q) throw new ToolError("Parameter 'query' wajib diisi.");
    const files = await db()
      .select({ id: schema.projectFiles.id, name: schema.projectFiles.name, content: schema.projectFiles.content })
      .from(schema.projectFiles)
      .where(eq(schema.projectFiles.projectId, p.id))
      .orderBy(asc(schema.projectFiles.createdAt));
    const hits: string[] = [];
    for (const f of files) {
      const lower = f.content.toLowerCase();
      let from = 0;
      let n = 0;
      for (let at = lower.indexOf(q, from); at >= 0 && n < 5; at = lower.indexOf(q, from)) {
        const start = Math.max(0, at - 150);
        hits.push(`[${f.id}] ${f.name}: …${f.content.slice(start, at + q.length + 150).replace(/\s+/g, " ")}…`);
        from = at + q.length;
        n++;
      }
      if (hits.length >= 30) break;
    }
    return hits.length ? hits.join("\n") : "Tidak ditemukan.";
  },
};

const addProjectFileTool: McpServerTool = {
  name: "add_project_file",
  description: `Menyimpan teks sebagai file pengetahuan baru di sebuah proyek (maksimal ${MAX_FILE_CHARS} karakter). File ini ikut dibaca model di setiap chat proyek.`,
  inputSchema: {
    type: "object",
    properties: {
      ...projectIdProp,
      name: { type: "string", description: "Nama file, misalnya catatan.md." },
      content: { type: "string", description: "Isi teks file." },
    },
    required: ["project_id", "name", "content"],
  },
  async run(args) {
    const p = await ownedProject(args);
    const name = typeof args.name === "string" ? args.name.trim().slice(0, 200) : "";
    const content = typeof args.content === "string" ? args.content : "";
    if (!name || !content.trim()) throw new ToolError("Parameter 'name' dan 'content' wajib berupa teks.");
    if (content.length > MAX_FILE_CHARS) throw new ToolError(`Isi terlalu panjang (maksimal ${MAX_FILE_CHARS} karakter).`);
    if ((await knowledgeChars(p.id)) + content.length > env.projectKnowledgeMaxChars) {
      throw new ToolError(`Total file pengetahuan proyek melebihi batas ${env.projectKnowledgeMaxChars} karakter.`);
    }
    const row = await addProjectFile(p.id, name, content);
    return `Tersimpan: [${row.id}] ${name}`;
  },
};

export function mcpServerTools(): McpServerTool[] {
  const base = [getCurrentTime, calculate];
  if (!process.env.MCP_USER_ID?.trim()) return base;
  return [...base, listProjectsTool, getProjectTool, readProjectFile, searchProjectFiles, addProjectFileTool];
}

export async function callMcpServerTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const tool = mcpServerTools().find((t) => t.name === name);
  if (!tool) return { text: `Tool tidak dikenal: ${name}`, isError: true };
  try {
    return { text: await tool.run(args ?? {}), isError: false };
  } catch (err) {
    if (!(err instanceof ToolError)) console.error(`[mcp_server] tool ${name} gagal:`, err);
    return { text: err instanceof ToolError ? err.message : "Terjadi kesalahan saat menjalankan tool.", isError: true };
  }
}

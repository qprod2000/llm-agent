// Identitas user anonim: cookie `uid` = "<uuid>.<hmac>".
// Cukup untuk memisahkan percakapan dan rate limit per browser. Ini BUKAN
// autentikasi: user yang menghapus cookie mendapat identitas baru, karena itu
// ada juga budget token global (lib/limits.ts).

export const SESSION_COOKIE = "uid";

const enc = new TextEncoder();

async function key(): Promise<CryptoKey> {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET wajib diisi (minimal 32 karakter)");
  }
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

function b64url(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function signUid(uid: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await key(), enc.encode(uid));
  return `${uid}.${b64url(sig)}`;
}

export async function verifyUid(cookie: string | undefined): Promise<string | null> {
  if (!cookie) return null;
  const dot = cookie.lastIndexOf(".");
  if (dot <= 0) return null;
  const uid = cookie.slice(0, dot);
  const expected = await signUid(uid);
  // Panjang sama + perbandingan konstan sederhana.
  if (expected.length !== cookie.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ cookie.charCodeAt(i);
  return diff === 0 ? uid : null;
}

/** Baca uid dari header Cookie sebuah Request (route handler). */
export async function uidFromRequest(req: Request): Promise<string | null> {
  const raw = req.headers.get("cookie") ?? "";
  const match = raw.split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return verifyUid(match ? decodeURIComponent(match.slice(SESSION_COOKIE.length + 1)) : undefined);
}

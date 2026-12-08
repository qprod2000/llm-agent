import { createRemoteJWKSet, jwtVerify } from "jose";

// Login lewat Cloudflare Access (Zero Trust). Cloudflare menaruh JWT di header
// `Cf-Access-Jwt-Assertion` (dan cookie `CF_Authorization`) untuk setiap request
// yang lolos policy Access. Aplikasi WAJIB memverifikasinya sendiri: tanpa itu,
// siapa pun bisa melewati Cloudflare dengan membuka URL *.vercel.app langsung.
//
// Aktif jika CF_ACCESS_TEAM_DOMAIN dan CF_ACCESS_AUD terisi.

const teamDomain = (process.env.CF_ACCESS_TEAM_DOMAIN ?? "")
  .trim()
  .replace(/^https?:\/\//, "")
  .replace(/\/+$/, "");
const audience = (process.env.CF_ACCESS_AUD ?? "").trim();
const allowedEmails = (process.env.ALLOWED_EMAILS ?? "")
  .split(/[\n,]/)
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export const accessEnabled = Boolean(teamDomain && audience);

const jwks = accessEnabled
  ? createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`))
  : null;

export type AccessIdentity = { sub: string; email: string };

function tokenFrom(headers: Headers): string | null {
  const header = headers.get("cf-access-jwt-assertion");
  if (header) return header;
  const cookie = (headers.get("cookie") ?? "")
    .split(/;\s*/)
    .find((c) => c.startsWith("CF_Authorization="));
  return cookie ? decodeURIComponent(cookie.slice("CF_Authorization=".length)) : null;
}

/** null = tidak ada token, token tidak valid, atau email tidak diizinkan. */
export async function verifyAccess(headers: Headers): Promise<AccessIdentity | null> {
  if (!jwks) return null;
  const token = tokenFrom(headers);
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: `https://${teamDomain}`,
      audience,
    });
    const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
    if (!payload.sub || !email) return null;
    // Lapisan kedua di samping policy Access (opsional).
    if (allowedEmails.length > 0 && !allowedEmails.includes(email)) return null;
    return { sub: payload.sub, email };
  } catch {
    return null;
  }
}

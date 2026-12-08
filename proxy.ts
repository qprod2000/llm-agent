import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, signUid, verifyUid } from "@/lib/session";

// Next.js 16: `proxy.ts` (dulu `middleware.ts`). Memberi setiap browser
// cookie uid bertanda tangan sebelum halaman atau API dipanggil.
export async function proxy(req: NextRequest) {
  const existing = await verifyUid(req.cookies.get(SESSION_COOKIE)?.value);
  if (existing) return NextResponse.next();

  const value = await signUid(crypto.randomUUID());
  // Teruskan ke request saat ini juga, supaya halaman pertama sudah punya uid.
  const headers = new Headers(req.headers);
  const others = (req.headers.get("cookie") ?? "")
    .split(/;\s*/)
    .filter((c) => c && !c.startsWith(`${SESSION_COOKIE}=`));
  headers.set("cookie", [...others, `${SESSION_COOKIE}=${encodeURIComponent(value)}`].join("; "));

  const res = NextResponse.next({ request: { headers } });
  res.cookies.set(SESSION_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return res;
}

export const config = {
  // .well-known/workflow/ WAJIB dikecualikan: itu endpoint internal Workflow
  // SDK (queue). Jika ikut diproses proxy, eksekusi workflow bisa rusak.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.well-known/workflow/).*)"],
};

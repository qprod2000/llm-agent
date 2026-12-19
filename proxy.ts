import { NextResponse, type NextRequest } from "next/server";
import { accessEnabled, verifyAccess } from "@/lib/access";
import { SESSION_COOKIE, signUid, verifyUid } from "@/lib/session";

// Next.js 16: `proxy.ts` (dulu `middleware.ts`).
// - Cloudflare Access aktif: setiap request wajib membawa JWT Access yang valid,
//   dan uid diturunkan dari identitas Access (sama di semua perangkat).
// - Tidak aktif: setiap browser mendapat uid anonim acak.
// Route handler tetap membaca cookie uid bertanda tangan; proxy menimpanya di
// request yang diteruskan, jadi cookie palsu/lama tidak bisa dipakai.
export async function proxy(req: NextRequest) {
  let uid: string;
  if (accessEnabled) {
    const who = await verifyAccess(req.headers);
    if (!who) {
      return new NextResponse("Akses ditolak. Buka aplikasi lewat domain yang dilindungi Cloudflare Access.", {
        status: 403,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
    uid = `cf:${who.sub}`;
    if ((await verifyUid(req.cookies.get(SESSION_COOKIE)?.value)) === uid) return NextResponse.next();
  } else {
    if (await verifyUid(req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
    uid = crypto.randomUUID();
  }

  const value = await signUid(uid);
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
  // api/mcp punya auth sendiri (token bearer MCP_AUTH_TOKEN), untuk klien MCP
  // yang tidak membawa JWT Access. share/ = chat yang dibagikan (dibuka lewat
  // token acak, tanpa login).
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.well-known/workflow/|api/mcp$|share/).*)"],
};

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DisplayControls } from "@/components/display-controls";
import { MessageView } from "@/components/message-view";
import { getSharedChat } from "@/lib/share";

export const dynamic = "force-dynamic";

// Halaman baca-saja untuk chat yang dibagikan. Tidak butuh login aplikasi
// (dikecualikan di proxy.ts); siapa pun yang memegang token bisa membukanya.
export const metadata: Metadata = { title: "Chat dibagikan · AI Chat", robots: { index: false, follow: false } };

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[\w-]{16,64}$/.test(token)) notFound();
  const shared = await getSharedChat(token);
  if (!shared) notFound();
  const when = shared.updatedAt.toLocaleString("id-ID", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Jakarta" });
  return (
    <main className="main share-page">
      <div className="chat-head">
        <strong className="share-title">{shared.title || "Chat"}</strong>
        <span className="muted">Dibagikan · {when} WIB</span>
        <div className="head-actions">
          <DisplayControls />
        </div>
      </div>
      <div className="messages">
        {shared.messages.map((m) => (
          <MessageView key={m.id} message={m} fileBase={`/share/${token}/files/`} />
        ))}
        <div className="share-foot muted">
          Ini salinan baca-saja. <Link href="/">Mulai chat sendiri</Link>
        </div>
      </div>
    </main>
  );
}

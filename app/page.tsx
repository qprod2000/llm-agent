import { redirect } from "next/navigation";

// Wajib dinamis: kalau di-prerender, semua orang mendapat UUID yang sama.
export const dynamic = "force-dynamic";

// Setiap kunjungan ke "/" membuka chat baru. ID dibuat di server; baris di DB
// baru dibuat saat pesan pertama dikirim.
export default function Home() {
  redirect(`/chat/${crypto.randomUUID()}`);
}

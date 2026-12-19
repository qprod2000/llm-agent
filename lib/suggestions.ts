// Contoh pertanyaan untuk layar chat kosong. Tombol "Acak" memilih ulang
// beberapa kartu dari daftar ini. Hanya teks (aman dipakai di client).

export type Suggestion = { icon: string; title: string; prompt: string };

export const SUGGESTIONS: Suggestion[] = [
  { icon: "📈", title: "Analisis investasi", prompt: "Jelaskan perbedaan reksa dana pasar uang, obligasi, dan saham untuk pemula, lengkap dengan risiko dan contoh alokasinya." },
  { icon: "🪙", title: "Harga emas", prompt: "Apa saja faktor yang memengaruhi harga emas dan kapan waktu yang biasanya baik untuk membeli?" },
  { icon: "🧾", title: "Rencana anggaran", prompt: "Buatkan rencana anggaran bulanan untuk gaji Rp10 juta dengan metode 50/30/20 dalam bentuk tabel." },
  { icon: "🕋", title: "Tabungan haji", prompt: "Bantu hitung berapa yang harus saya tabung per bulan agar bisa mendaftar haji dalam 5 tahun." },
  { icon: "💻", title: "Bantu kode", prompt: "Tulis fungsi TypeScript untuk memformat angka menjadi Rupiah (contoh: 1500000 → Rp1.500.000) beserta contoh pemakaiannya." },
  { icon: "🐍", title: "Skrip Python", prompt: "Buat skrip Python untuk membaca file CSV, menghitung rata-rata tiap kolom angka, lalu menyimpan hasilnya ke file baru." },
  { icon: "🗄️", title: "Query SQL", prompt: "Tuliskan query SQL PostgreSQL untuk menampilkan 10 pelanggan dengan total belanja terbesar per bulan." },
  { icon: "🐳", title: "Server rumahan", prompt: "Jelaskan cara menjalankan beberapa layanan di satu server rumahan dengan Docker Compose dan reverse proxy." },
  { icon: "🔐", title: "Keamanan", prompt: "Apa saja langkah dasar mengamankan server Linux yang terbuka ke internet? Buat dalam bentuk checklist." },
  { icon: "✍️", title: "Tulis email", prompt: "Tuliskan email formal yang sopan untuk meminta penjadwalan ulang rapat minggu depan." },
  { icon: "📝", title: "Ringkas artikel", prompt: "Saya akan menempelkan sebuah artikel. Ringkas menjadi 5 poin utama dan satu kalimat kesimpulan." },
  { icon: "🌐", title: "Terjemahkan", prompt: "Terjemahkan paragraf berikut ke bahasa Inggris yang natural dan jelaskan pilihan kata yang penting:" },
  { icon: "📰", title: "Berita terbaru", prompt: "Cari dan rangkum berita teknologi paling penting minggu ini beserta sumbernya." },
  { icon: "🔎", title: "Riset cepat", prompt: "Bandingkan tiga layanan penyimpanan cloud populer dari sisi harga, kapasitas gratis, dan privasi." },
  { icon: "🎨", title: "Buat gambar", prompt: "Buatkan gambar ilustrasi rumah minimalis tropis di sore hari dengan gaya cat air." },
  { icon: "🍳", title: "Resep masakan", prompt: "Berikan resep nasi goreng kampung untuk 4 orang lengkap dengan bahan dan langkah-langkahnya." },
  { icon: "🏃", title: "Rencana olahraga", prompt: "Susun jadwal olahraga 4 minggu untuk pemula yang ingin mulai lari 5 km." },
  { icon: "✈️", title: "Rencana liburan", prompt: "Buat itinerary 3 hari 2 malam ke Yogyakarta dengan anggaran hemat." },
  { icon: "📚", title: "Jelaskan konsep", prompt: "Jelaskan cara kerja model bahasa besar (LLM) dengan analogi sederhana untuk orang awam." },
  { icon: "🧠", title: "Belajar cepat", prompt: "Buatkan rencana belajar 30 hari untuk menguasai dasar-dasar analisis data dengan Excel." },
  { icon: "💡", title: "Ide usaha", prompt: "Berikan 5 ide usaha sampingan yang bisa dimulai dengan modal di bawah Rp5 juta, beserta kelebihan dan risikonya." },
  { icon: "📊", title: "Olah data", prompt: "Bagaimana cara membuat pivot table dan grafik tren penjualan bulanan di Excel? Jelaskan langkahnya." },
  { icon: "🗣️", title: "Latihan wawancara", prompt: "Berperanlah sebagai pewawancara kerja untuk posisi analis data. Ajukan pertanyaan satu per satu dan beri masukan atas jawaban saya." },
  { icon: "📄", title: "Perbaiki CV", prompt: "Apa saja kesalahan umum di CV dan bagaimana cara menulis ringkasan profil yang menarik?" },
];

/** Pilih `n` kartu acak (Fisher–Yates), berbeda dari pilihan sebelumnya bila bisa. */
export function pickSuggestions(n: number, previous: Suggestion[] = []): Suggestion[] {
  const prev = new Set(previous.map((s) => s.title));
  const pool = SUGGESTIONS.filter((s) => !prev.has(s.title));
  const src = pool.length >= n ? pool : SUGGESTIONS.slice();
  for (let i = src.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [src[i], src[j]] = [src[j], src[i]];
  }
  return src.slice(0, n);
}

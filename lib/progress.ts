// Progres mode "Jawaban terbaik" yang ditampilkan di chat selagi jawaban
// disiapkan. Dikirim lewat stream workflow terpisah (namespace "progress"),
// jadi tidak memengaruhi stream jawaban. Murni tipe: aman dipakai di client.

export const PROGRESS_NAMESPACE = "progress";

export type ProgressEvent =
  /** Satu langkah. Event dengan id yang sama memperbarui langkah itu. */
  | { kind: "step"; id: string; text: string; status: "run" | "ok" | "fail" }
  /** Label akhir jawaban (model · jumlah calon · web), dikirim saat selesai. */
  | { kind: "label"; text: string };

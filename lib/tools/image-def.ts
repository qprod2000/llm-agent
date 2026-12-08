// Definisi tool gambar tanpa dependensi (aman diimpor dari kode workflow,
// yang berjalan di sandbox dan tidak boleh memuat SDK berbasis Node).
export const IMAGE_TOOL = {
  name: "generate_image",
  description: "Buat satu gambar dari deskripsi teks. Kembalikan URL gambar untuk ditampilkan ke user.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string", minLength: 3, maxLength: 1500, description: "Deskripsi gambar yang diinginkan" },
    },
    required: ["prompt"],
    additionalProperties: false,
  } as Record<string, unknown>,
};

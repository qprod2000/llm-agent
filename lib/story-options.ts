// Pilihan yang tampil di halaman Storyboard (aman dipakai di client).
// Harus sesuai dengan STORY_PRESETS di lib/story-presets.ts.

export const STORY_PRESET_ID = "cerita";

export const STORY_MODES = [
  { id: "cerita", label: "Cerita Interaktif" },
  { id: "storyboard", label: "Penulis Storyboard" },
  { id: "ide", label: "Brainstorming Ide" },
  { id: "editor", label: "Editor Kritis" },
] as const;

export type StoryModeId = (typeof STORY_MODES)[number]["id"];

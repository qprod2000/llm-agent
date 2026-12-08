// Fungsi murni untuk mode cerita interaktif (tanpa React, mudah diuji).
// Dipindahkan dari aplikasi Storyboard AI.

export type StorySetup = { genre: string; nada: string; latar: string; premis: string };
export type StoryTurnLike = { role: 'user' | 'assistant'; content: string; label?: string; notes?: string };
export type StoryLike = {
  title: string;
  setup?: StorySetup;
  turns: StoryTurnLike[];
  storyboards?: { from: number; to: number; content: string }[];
};
type Section = 'cerita' | 'pilihan' | 'catatan';

export const END_ACTION = 'Akhiri cerita di bagian ini dengan penutup yang memuaskan.';

const MARKER_WORDS = ['cerita', 'pilihan', 'catatan'];

// Baris yang hanya berisi penanda: [CERITA], <<PILIHAN>>, **Catatan**, ### Pilihan aksi, dst.
const SECTION_RE =
  /^[\s#>*_\-[\]()<«»]*(cerita|pilihan|catatan)(?:\s+(?:aksi|lanjutan|cerita))?[\s:*_\-[\]()<>«»]*$/i;

// Awal butir daftar: "1.", "2)", "-", "*", "•"
const ITEM_RE = /^\s*(?:\d{1,2}\s*[.)]|[-*•–])\s+/;

const clean = (s: string) =>
  s
    .replace(/^\s*(?:\d{1,2}\s*[.)]|[-*•–])\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/^["“]|["”]$/g, '')
    .trim();

// Ubah baris-baris daftar menjadi array pilihan (maksimal 5).
export function parseChoices(lines: string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (ITEM_RE.test(raw)) {
      out.push(clean(raw));
    } else if (out.length) {
      out[out.length - 1] = `${out[out.length - 1]} ${clean(line)}`.trim();
    } else {
      out.push(clean(line));
    }
  }
  const seen = new Set();
  return out
    .map((c) => c.slice(0, 300))
    .filter((c) => {
      const k = c.toLowerCase();
      if (!c || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 5);
}

// Ambil pilihan dari balasan yang seharusnya hanya berisi daftar pilihan.
// Teks biasa (misalnya permintaan maaf) tidak boleh dianggap pilihan, jadi
// hasil di bawah dua butir dianggap gagal dan mengembalikan array kosong.
export function extractChoices(text: string): string[] {
  let choices = parseStoryReply(text).choices;
  if (choices.length < 2) {
    choices = parseChoices(String(text || '').split('\n').filter((l) => ITEM_RE.test(l)));
  }
  return choices.length >= 2 ? choices : [];
}

// Sembunyikan potongan penanda yang baru setengah ditulis saat streaming,
// misalnya "[PILI" di baris terakhir, agar tidak berkedip sebagai teks cerita.
function hideTrailingMarkerFragment(src: string): string {
  const idx = src.lastIndexOf('\n');
  const last = src.slice(idx + 1);
  if (!last) return src;
  const punctLead = /^\s*[#>*_[(<«-]/.test(last);
  const word = last
    .replace(/^[\s#>*_[(<«-]+/, '')
    .replace(/[\s:*_\])>»-]+$/, '')
    .toLowerCase();
  const isPrefix = word !== '' && MARKER_WORDS.some((w) => w.startsWith(word));
  if ((punctLead && word === '') || (isPrefix && (punctLead || word.length >= 3))) {
    return src.slice(0, idx + 1);
  }
  return src;
}

// Buang baris penanda dari teks (dipakai untuk hasil "rapikan bahasa").
export function stripMarkers(text: string): string {
  return String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => !SECTION_RE.test(l))
    .join('\n')
    .trim();
}

// Urai balasan model menjadi { story, choices, notes }.
// Toleran: penanda boleh bervariasi, dan jika tidak ada penanda sama sekali
// seluruh teks dianggap cerita (dengan daftar bernomor di akhir dibaca sebagai pilihan).
export function parseStoryReply(text: string, { streaming = false } = {}) {
  let src = String(text || '').replace(/\r/g, '');
  if (streaming) src = hideTrailingMarkerFragment(src);

  const sections: Record<Section, string[]> = { cerita: [], pilihan: [], catatan: [] };
  let current: Section = 'cerita';
  let sawMarker = false;
  for (const line of src.split('\n')) {
    const m = line.match(SECTION_RE);
    if (m) {
      current = m[1].toLowerCase() as Section;
      sawMarker = true;
      continue;
    }
    sections[current].push(line);
  }

  let storyLines = sections.cerita;
  let choices = parseChoices(sections.pilihan);

  // Cadangan: tanpa blok pilihan, coba baca daftar bernomor di ujung cerita.
  if (!streaming && choices.length === 0 && !sawMarker) {
    const lines = [...storyLines];
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    let i = lines.length;
    let items = 0;
    while (i > 0 && (ITEM_RE.test(lines[i - 1]) || !lines[i - 1].trim())) {
      if (ITEM_RE.test(lines[i - 1])) items += 1;
      i -= 1;
    }
    if (items >= 2 && i > 0) {
      choices = parseChoices(lines.slice(i));
      storyLines = lines.slice(0, i);
    }
  }

  return {
    story: storyLines.join('\n').trim(),
    choices,
    notes: sections.catatan.join('\n').trim().slice(0, 1500),
    sawMarker,
  };
}

// Pilih potongan percakapan yang dikirim ke server: pesan terbaru saja,
// dibatasi jumlah dan total karakter, selalu diawali pesan pengguna.
export function buildWindow(turns: StoryTurnLike[], { maxChars = 18000, maxMsgs = 16 } = {}) {
  const out: { role: StoryTurnLike['role']; content: string }[] = [];
  let total = 0;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const len = turns[i].content.length;
    if (out.length >= maxMsgs) break;
    if (out.length > 0 && total + len > maxChars) break;
    out.unshift({ role: turns[i].role, content: turns[i].content });
    total += len;
  }
  while (out.length > 1 && out[0].role !== 'user') out.shift();
  return out;
}

// Catatan cerita terbaru: diambil dari balasan terakhir yang memuat catatan.
export function latestNotes(turns: StoryTurnLike[]): string {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i].role === 'assistant' && turns[i].notes) return turns[i].notes ?? '';
  }
  return '';
}

export function lastIndexOfRole(turns: StoryTurnLike[], role: StoryTurnLike['role']): number {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i].role === role) return i;
  }
  return -1;
}

export function makeTitle(setup: StorySetup): string {
  const premis = (setup.premis || '').trim();
  if (premis) return premis.length > 40 ? `${premis.slice(0, 40).trim()}…` : premis;
  const alt = [setup.genre, setup.latar].map((s) => (s || '').trim()).filter(Boolean).join(' - ');
  return alt ? alt.slice(0, 40) : 'Cerita tanpa judul';
}

export function startMessage(setup: StorySetup): string {
  const cut = (s: string | undefined, n: number) => (s || '').trim().slice(0, n);
  const lines = ['Mulai cerita baru.'];
  if (cut(setup.genre, 80)) lines.push(`Genre: ${cut(setup.genre, 80)}`);
  if (cut(setup.nada, 80)) lines.push(`Nada: ${cut(setup.nada, 80)}`);
  if (cut(setup.latar, 200)) lines.push(`Latar: ${cut(setup.latar, 200)}`);
  if (cut(setup.premis, 1000)) lines.push(`Premis: ${cut(setup.premis, 1000)}`);
  if (lines.length === 1) lines.push('Pilih sendiri genre, latar, dan premis yang menarik.');
  return lines.join('\n');
}

// Ekspor seluruh cerita (dan storyboard bila ada) sebagai Markdown.
export function storyToMarkdown(story: StoryLike): string {
  const out = [`# ${story.title}`];
  const s: Partial<StorySetup> = story.setup || {};
  const meta = [
    s.genre && `Genre: ${s.genre}`,
    s.nada && `Nada: ${s.nada}`,
    s.latar && `Latar: ${s.latar}`,
  ].filter(Boolean);
  if (meta.length) out.push(meta.join(' | '));

  let part = 0;
  story.turns.forEach((t, i) => {
    if (t.role === 'user') {
      if (i > 0) out.push(`> Pilihanmu: ${t.label || t.content}`);
    } else {
      part += 1;
      out.push(`## Bagian ${part}\n\n${t.content}`);
    }
  });

  (story.storyboards || []).forEach((b) => {
    out.push(`---\n\n## Storyboard (bagian ${b.from}-${b.to})\n\n${b.content}`);
  });
  return `${out.join('\n\n')}\n`;
}
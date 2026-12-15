// Data sidebar CloudHub dari https://server.adua.my.id/api/hub: status layanan,
// penyimpanan, dan uptime 24 jam. Satu permintaan untuk semua komponen,
// diperbarui tiap 60 detik. (Salinan sama di tiap servis: folder hubkit/.)

import { useSyncExternalStore } from 'react';

export const HUB_URL = 'https://server.adua.my.id';
export const EXPLORER_URL = 'https://file-explorer.adua.my.id';

// Keluar dari CloudHub: akhiri sesi Cloudflare Access di domain servis ini,
// lalu ke halaman muka dengan ?keluar=1 yang mengakhiri sesi di semua layanan
// lain dan menampilkan halaman muka dalam keadaan belum masuk.
export async function logoutCloudHub(): Promise<void> {
  try {
    await Promise.race([
      fetch('/cdn-cgi/access/logout', { redirect: 'manual', cache: 'no-store', credentials: 'same-origin' }),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  } catch {
    // tetap lanjut ke halaman muka
  }
  location.href = `${HUB_URL}/?keluar=1`;
}

export type HubService = { id: string; up: boolean; status: number | null; ms: number };
export type HubStorage = { usedBytes: number; files: number; limitBytes: number };
export type HubUptime = {
  percent: number | null;
  checks: number;
  firstAt: string | null;
  lastAt: string | null;
  hours: ({ t: string; up: number; total: number } | null)[];
  services: { id: string; percent: number | null }[];
};
export type HubData = {
  checkedAt: string;
  services: HubService[];
  storage: HubStorage | { error: string };
  uptime: HubUptime | null;
};
type State = { data: HubData | null; error: boolean; loading: boolean };

const REFRESH_MS = 60_000;
let state: State = { data: null, error: false, loading: false };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export async function refreshHub() {
  if (state.loading) return;
  set({ loading: true });
  try {
    const res = await fetch(`${HUB_URL}/api/hub`, { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    set({ data: (await res.json()) as HubData, error: false, loading: false });
  } catch {
    set({ error: true, loading: false });
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    refreshHub();
    timer = setInterval(refreshHub, REFRESH_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const serverState = (): State => ({ data: null, error: false, loading: false });
let ssr: State | null = null;

export function useHub() {
  return useSyncExternalStore(subscribe, () => state, () => (ssr ??= serverState()));
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('id-ID', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${u[i]}`;
}

export function formatPercent(p: number | null) {
  if (p === null) return '—';
  if (p >= 99.995) return '100%';
  return `${p >= 99.9 ? p.toFixed(2) : p.toFixed(1)}%`;
}

// 'ok' | 'warn' | 'bad' | 'none' → kelas warna hk-tone-*
export function uptimeTone(p: number | null) {
  return p === null ? 'none' : p >= 99.9 ? 'ok' : p >= 95 ? 'warn' : 'bad';
}
export function storageTone(pct: number) {
  return pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'accent';
}

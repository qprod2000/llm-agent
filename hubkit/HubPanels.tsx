'use client';

// Bagian sidebar CloudHub yang sama di semua servis, mengikuti sidebar halaman
// muka server.adua.my.id: Layanan Aktif, Penyimpanan, Uptime 24 jam, plus
// versi rel ikon saat sidebar dilipat. Gaya di hubkit.css (awalan hk-).

import React, { useState } from 'react';
import { CandlestickChart, ChevronRight, FolderOpen, HardDrive, Loader2, LogOut, MessageSquare, Music, RefreshCw, TrendingUp } from 'lucide-react';
import {
  EXPLORER_URL,
  formatBytes,
  formatPercent,
  logoutCloudHub,
  refreshHub,
  storageTone,
  uptimeTone,
  useHub,
  type HubStorage,
} from './hubData';

export const SERVICES = [
  { id: 'ai-chat', name: 'AI Chat', url: 'https://aichat.adua.my.id', icon: MessageSquare, color: '#818cf8' },
  { id: 'nas-player', name: 'NAS Player', url: 'https://play.adua.my.id', icon: Music, color: '#22d3ee' },
  { id: 'emas-tracker', name: 'Emas Tracker', url: 'https://emas.adua.my.id', icon: TrendingUp, color: '#fbbf24' },
  { id: 'explorer', name: 'Explorer', url: EXPLORER_URL, icon: FolderOpen, color: '#38bdf8' },
  { id: 'quant-lab', name: 'Quant Lab', url: 'https://quant.adua.my.id', icon: CandlestickChart, color: '#34d399' },
] as const;
export type ServiceId = (typeof SERVICES)[number]['id'];

const host = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const time = (iso: string) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

function statusOf(id: string, data: ReturnType<typeof useHub>['data']) {
  const s = data?.services.find((x) => x.id === id);
  return s ? (s.up ? 'up' : 'down') : 'unknown';
}

// Daftar layanan dengan titik status (hijau = merespons, merah = tidak).
export function ActiveServices({ current, onNavigate }: { current?: ServiceId; onNavigate?: () => void }) {
  const { data, error, loading } = useHub();
  const running = data ? data.services.filter((s) => s.up).length : 0;
  return (
    <section className="hk-section">
      <div className="hk-head">
        <div>
          <div className="hk-label">Layanan Aktif</div>
          <div className="hk-sub">
            {!data && !error
              ? 'Memeriksa layanan…'
              : !data
                ? 'Gagal memeriksa status'
                : `${running} berjalan · cek ${time(data.checkedAt)}`}
          </div>
        </div>
        <button type="button" className="hk-iconbtn" onClick={refreshHub} disabled={loading} title="Periksa ulang" aria-label="Periksa ulang status layanan">
          <RefreshCw className={loading ? 'hk-spin' : undefined} size={14} />
        </button>
      </div>
      <nav className="hk-services" aria-label="Layanan CloudHub">
        {SERVICES.map((s) => {
          const Icon = s.icon;
          const st = statusOf(s.id, data);
          const ms = data?.services.find((x) => x.id === s.id)?.ms;
          return (
            <a
              key={s.id}
              href={s.url}
              onClick={onNavigate}
              aria-current={s.id === current ? 'page' : undefined}
              className={`hk-service${s.id === current ? ' is-current' : ''}`}
            >
              <span className="hk-tile">
                <Icon size={16} color={s.color} />
                <span className={`hk-dot is-${st}`} />
              </span>
              <span className="hk-service-text">
                <span className="hk-service-name">{s.name}</span>
                <span className="hk-service-host">
                  {host(s.url)}
                  {st === 'up' && ms !== undefined ? ` · ${ms} ms` : st === 'down' ? ' · tidak merespons' : ''}
                </span>
              </span>
            </a>
          );
        })}
      </nav>
    </section>
  );
}

// Kartu Penyimpanan (klik membuka Explorer). `override` dipakai Explorer
// untuk angka langsung dari bucket-nya sendiri.
export function StorageCard({ override, href = EXPLORER_URL, onClick }: { override?: HubStorage | null; href?: string; onClick?: (e: React.MouseEvent) => void }) {
  const { data, error } = useHub();
  const s: HubStorage | null | undefined =
    override !== undefined ? override : data ? ('error' in data.storage ? null : data.storage) : error ? null : undefined;
  const pct = s ? Math.min(100, (s.usedBytes / s.limitBytes) * 100) : 0;
  const offline = !s && data && 'error' in data.storage && data.storage.error === 'not_configured';
  return (
    <a href={href} onClick={onClick} className="hk-card hk-card-link" title="Buka Explorer untuk mengelola file">
      <div className="hk-card-head">
        <span className="hk-label hk-label-icon">
          <HardDrive size={14} /> Penyimpanan
        </span>
        <ChevronRight size={14} className="hk-chevron" />
      </div>
      {s === undefined && <div className="hk-skeleton" />}
      {s && (
        <>
          <div className="hk-storage-row">
            <span className="hk-storage-used">{formatBytes(s.usedBytes)}</span>
            <span className="hk-storage-limit">dari {formatBytes(s.limitBytes)}</span>
          </div>
          <div className="hk-bar">
            <div className={`hk-bar-fill hk-bg-${storageTone(pct)}`} style={{ width: `${Math.max(pct, 1)}%` }} />
          </div>
          <div className="hk-storage-foot">
            <span>{s.files.toLocaleString('id-ID')} file · Cloudflare R2</span>
            <span>{pct.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%</span>
          </div>
        </>
      )}
      {s === null && <div className="hk-muted">{offline ? 'Data kapasitas belum dikonfigurasi.' : 'Data kapasitas gagal dimuat.'}</div>}
    </a>
  );
}

const NAMES: Record<string, string> = Object.fromEntries(SERVICES.map((s) => [s.id, s.name]));

export function UptimeCard() {
  const { data, error } = useHub();
  const u = data?.uptime ?? null;
  const empty = u !== null && u.checks === 0;
  // Diukur terhadap waktu cek (bukan Date.now) agar render tetap murni.
  const coverageH = u?.firstAt && data ? (Date.parse(data.checkedAt) - Date.parse(u.firstAt)) / 3_600_000 : 0;
  return (
    <div className="hk-card">
      <div className="hk-card-head">
        <span className="hk-label">Uptime 24 jam</span>
        <span className={`hk-uptime-pct hk-text-${uptimeTone(u?.percent ?? null)}`}>{formatPercent(u?.percent ?? null)}</span>
      </div>
      <div className="hk-bars">
        {(u?.hours ?? Array.from({ length: 24 }, () => null)).map((h, i) => {
          const p = h && h.total ? (h.up / h.total) * 100 : null;
          return (
            <span
              key={i}
              title={h ? (p === null ? `${time(h.t)} · belum ada data` : `${time(h.t)} · ${p.toFixed(1)}% (${h.up}/${h.total} cek)`) : undefined}
              className={`hk-bg-${p === null ? 'none' : uptimeTone(p)}`}
              style={{ height: `${p === null ? 15 : Math.max(15, p)}%` }}
            />
          );
        })}
      </div>
      <div className="hk-bars-axis">
        <span>24 jam lalu</span>
        <span>sekarang</span>
      </div>
      {u && !empty && (
        <div className="hk-uptime-list">
          {u.services
            .filter((s) => NAMES[s.id])
            .map((s) => (
              <div key={s.id}>
                <span>{NAMES[s.id]}</span>
                <span className={`hk-text-${uptimeTone(s.percent)}`}>{formatPercent(s.percent)}</span>
              </div>
            ))}
        </div>
      )}
      <div className="hk-muted hk-small">
        {error && !data
          ? 'Riwayat uptime gagal dimuat.'
          : !data
            ? 'Memuat riwayat…'
            : !u
              ? 'Riwayat uptime gagal dimuat.'
              : empty
                ? 'Belum ada data. Pencatatan berjalan tiap ~5 menit.'
                : `${u.checks} cek tiap ~5 menit${coverageH < 23 ? ` · data baru ${Math.max(1, Math.round(coverageH))} jam` : ''}${u.lastAt ? ` · terakhir ${time(u.lastAt)}` : ''}`}
      </div>
    </div>
  );
}

// Tombol Keluar (sesi CloudHub berlaku untuk semua layanan).
export function LogoutButton({ compact }: { compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const go = () => {
    setBusy(true);
    void logoutCloudHub();
  };
  const Icon = busy ? Loader2 : LogOut;
  return compact ? (
    <button type="button" onClick={go} disabled={busy} title="Keluar dari CloudHub" aria-label="Keluar dari CloudHub" className="hk-tile hk-tile-btn hk-logout-tile">
      <Icon size={15} className={busy ? 'hk-spin' : undefined} />
    </button>
  ) : (
    <button type="button" onClick={go} disabled={busy} className="hk-logout">
      <Icon size={14} className={busy ? 'hk-spin' : undefined} />
      {busy ? 'Keluar…' : 'Keluar'}
    </button>
  );
}

// Semua panel bersama, urutan sama dengan halaman muka.
export function HubPanels(props: { current?: ServiceId; storage?: HubStorage | null; onNavigate?: () => void; storageHref?: string; onStorageClick?: (e: React.MouseEvent) => void }) {
  return (
    <div className="hk-panels">
      <ActiveServices current={props.current} onNavigate={props.onNavigate} />
      <StorageCard override={props.storage} href={props.storageHref} onClick={props.onStorageClick} />
      <UptimeCard />
      <LogoutButton />
    </div>
  );
}

// Versi rel ikon (sidebar dilipat).
export function HubRail({ current, storage, onExpand }: { current?: ServiceId; storage?: HubStorage | null; onExpand?: () => void }) {
  const { data } = useHub();
  const s = storage !== undefined ? storage : data && !('error' in data.storage) ? data.storage : null;
  const pct = s ? Math.min(100, (s.usedBytes / s.limitBytes) * 100) : null;
  const u = data?.uptime?.percent ?? null;
  return (
    <div className="hk-rail">
      {SERVICES.map((sv) => {
        const Icon = sv.icon;
        const ms = data?.services.find((x) => x.id === sv.id)?.ms;
        return (
          <a
            key={sv.id}
            href={sv.url}
            title={`${sv.name}${ms !== undefined ? ` · ${ms} ms` : ''}`}
            aria-label={sv.name}
            className={`hk-tile hk-tile-btn${sv.id === current ? ' is-current' : ''}`}
          >
            <Icon size={16} color={sv.color} />
            <span className={`hk-dot is-${statusOf(sv.id, data)}`} />
          </a>
        );
      })}
      <a
        href={EXPLORER_URL}
        title={pct !== null ? `Penyimpanan ${pct.toFixed(1)}% terpakai · buka Explorer` : 'Penyimpanan · buka Explorer'}
        aria-label="Penyimpanan, buka Explorer"
        className="hk-tile hk-tile-btn hk-tile-storage"
      >
        <HardDrive size={14} color="#cbd5e1" />
        {pct !== null && (
          <span className="hk-minibar">
            <span className={`hk-bg-${storageTone(pct)}`} style={{ width: `${Math.max(pct, 5)}%` }} />
          </span>
        )}
      </a>
      {u !== null && (
        <button type="button" onClick={onExpand} title="Uptime 24 jam · buka sidebar untuk rincian" className={`hk-rail-uptime hk-text-${uptimeTone(u)}`}>
          {formatPercent(u)}
        </button>
      )}
      <LogoutButton compact />
    </div>
  );
}

// Jalur balas chat customer — siapa yang boleh membalas customer (keputusan Owner, Des 2026):
//  • Chat lewat PUSAT: divisi yang "langsung ke divisi" (default: jersey, konveksi, sablon, medali-pin, pin-fiber)
//    dibalas admin divisi; divisi lain (mis. papan-nama) dibalas CS pusat.
//  • Chat lewat CABANG milik pemilik divisi order itu → admin divisi.
//  • Chat lewat CABANG milik orang lain → CS/Kepala Cabang lokasi itu (cabang tetap dapat untung).
// Owner selalu boleh. Logika yang sama ada di Worker (api/create-order.js: jalurChatW / penjawabCocok).
// (sengaja tidak mengimpor auth.js: halaman memuatnya dengan ?v=… → modul bisa termuat dua kali)
const divisiSaya = p => p?.role !== 'divisi' ? [] : ((p.divisions || []).filter(Boolean).length ? p.divisions.filter(Boolean) : (p.divisi ? [p.divisi] : []))
const csRangkapDivisi = p => p?.role !== 'cs' || !(p.merangkapProduction || p.apps?.custom_order?.merangkapProduction === true) ? [] : (p.apps?.custom_order?.divisions || p.divisions || [])
import { DIVISION_META } from './utils.js'

export const CHAT_PUSAT_KE_DIVISI_DEFAULT = ['jersey', 'konveksi', 'sablon', 'medali-pin', 'pin-fiber']

// divDoc = dokumen divisions/{key}; field chatPusatKeDivisi (boolean) mengalahkan default
export function chatPusatKeDivisi(divDoc, key) {
  return divDoc && typeof divDoc.chatPusatKeDivisi === 'boolean' ? divDoc.chatPusatKeDivisi : CHAT_PUSAT_KE_DIVISI_DEFAULT.includes(key)
}

const norm = s => String(s || '').trim().toLowerCase()
// Cabang dianggap milik pemilik divisi bila divisiPemilik = divisi itu, atau pemilik (nama) kedua divisi sama
export function cabangMilikPemilikDivisi(lok, division, divMap) {
  const dp = lok?.divisiPemilik
  if (!dp || !division) return false
  if (dp === division) return true
  const a = norm(divMap?.[dp]?.pemilik), b = norm(divMap?.[division]?.pemilik)
  return !!a && a === b
}

const namaDiv = (k, divMap) => divMap?.[k]?.label || DIVISION_META[k]?.label || k

// { ke: 'divisi'|'lokasi'|'pusat', division, lokasiId, label, alasan }
export function jalurChat({ division, lokasiId }, lokMap, divMap) {
  const lok = lokasiId ? lokMap?.[lokasiId] : null
  const pusat = !lok || !lok.tipe || lok.tipe === 'pusat'
  if (!pusat) {
    if (cabangMilikPemilikDivisi(lok, division, divMap))
      return { ke: 'divisi', division, lokasiId, label: `Admin divisi ${namaDiv(division, divMap)}`, alasan: `${lok.nama || 'Cabang'} milik pemilik divisi ${namaDiv(division, divMap)}` }
    return { ke: 'lokasi', division, lokasiId, label: `CS / Kepala Cabang ${lok.nama || ''}`.trim(), alasan: `Customer masuk lewat ${lok.nama || 'cabang'} — cabang yang membalas` }
  }
  if (division && chatPusatKeDivisi(divMap?.[division], division))
    return { ke: 'divisi', division, lokasiId: lokasiId || '', label: `Admin divisi ${namaDiv(division, divMap)}`, alasan: `Order pusat divisi ${namaDiv(division, divMap)} langsung ke admin divisi` }
  return { ke: 'pusat', division, lokasiId: lokasiId || '', label: 'CS pusat', alasan: division ? `Order pusat divisi ${namaDiv(division, divMap)} dibalas CS pusat` : 'Dibalas CS pusat' }
}

export function bolehBalasCustomer(profile, jalur) {
  if (!profile || !jalur) return false
  if (profile.role === 'owner') return true
  if (jalur.ke === 'divisi') {
    return (profile.role === 'divisi' && divisiSaya(profile).includes(jalur.division))
      || (profile.role === 'cs' && csRangkapDivisi(profile).includes(jalur.division))
  }
  if (jalur.ke === 'lokasi') return ['cs', 'manager'].includes(profile.role) && !!profile.lokasiId && profile.lokasiId === jalur.lokasiId
  // pusat
  const diPusat = profile.lokasiTipe ? profile.lokasiTipe === 'pusat' : !profile.lokasiId
  return (profile.role === 'cs' && diPusat && !csRangkapDivisi(profile).length)
    || (profile.role === 'manager' && diPusat)
}

// Order "milik pemilik divisi" (keputusan Owner Des 2026): order yang jalurnya langsung ke admin divisi
// (lewat pusat untuk divisi "langsung ke divisi", atau lewat cabang milik pemilik divisi) — omzet & untung
// milik pemilik divisi, bukan lokasi pusat. Dicatat sebagai order.milikDivisi saat order dibuat.
export function orderMilikDivisi(o, lokMap, divMap) {
  return jalurChat(o, lokMap, divMap).ke === 'divisi'
}

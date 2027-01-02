// Identitas usaha di invoice & kwitansi: merek + badan usaha resmi (bukti merek Harmoni milik CV, mis. untuk Meta).
// Diatur Owner di Pengaturan → 🏢 Identitas usaha (settings/identitas_usaha).
import { db } from './config.js'
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js'
import { loadNoWaDivisi } from './notifwa.js'

// teleponDivisi: { [divisi]: nomor WA toko divisi itu }; lokasi: { [lokasiId]: { alamat, telepon } } untuk cabang/titik.
// Urutan: data cabang order itu → nomor divisi → alamat/nomor utama (pusat).
export const IDENTITAS_AWAL = { namaMerek: 'Harmoni Indonesia', namaBadan: 'CV Ghameera Harmonis Utama', alamat: '', telepon: '', teleponDivisi: {}, lokasi: {} }

const kontakUntuk = (i, o = {}) => {
  const l = (o.lokasiId && i.lokasi?.[o.lokasiId]) || {}
  return [l.alamat || i.alamat, l.telepon || (o.division && i.teleponDivisi?.[o.division]) || i.telepon]
}

let _id = null
export async function muatIdentitas() {
  if (_id) return _id
  try { const s = await getDoc(doc(db, 'settings', 'identitas_usaha')); _id = { ...IDENTITAS_AWAL, ...(s.exists() ? s.data() : {}) } }
  catch { _id = { ...IDENTITAS_AWAL } }
  return _id
}

const escI = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// o = order ({ division, lokasiId })
export function identitasHtml(o = {}, i = _id || IDENTITAS_AWAL) {
  const kontak = kontakUntuk(i, o).filter(Boolean).map(escI).join(' · ')
  return `<div style="font-size:10px;color:rgba(3,69,67,.55);line-height:1.5"><b>${escI(i.namaMerek)}</b> — dikelola oleh <b>${escI(i.namaBadan)}</b>${kontak ? '<br>' + kontak : ''}</div>`
}

export function identitasTeks(o = {}, i = _id || IDENTITAS_AWAL) {
  return [`_${i.namaMerek} — dikelola oleh ${i.namaBadan}_`, kontakUntuk(i, o).filter(Boolean).join(' · ')].filter(Boolean).join('\n')
}

// Nomor resmi yang boleh dikirim di chat (pengecualian blokir kontak): telepon usaha/divisi/cabang (Identitas usaha),
// WA divisi (Kelola Divisi), nomor & rekening di Arsip WA (settings/wa_meta.putih), dan rekening toko (payment_info)
let _resmi = null
export async function nomorResmi() {
  if (_resmi) return _resmi
  const [i, waDiv, meta, bayar] = await Promise.all([
    muatIdentitas(),
    loadNoWaDivisi().catch(() => ({})),
    getDoc(doc(db, 'settings', 'wa_meta')).then(s => s.exists() ? s.data() : {}).catch(() => ({})),
    getDoc(doc(db, 'settings', 'payment_info')).then(s => s.exists() ? s.data() : {}).catch(() => ({})),
  ])
  const daftar = [i.telepon, ...Object.values(i.teleponDivisi || {}), ...Object.values(i.lokasi || {}).map(l => l?.telepon),
    ...Object.values(waDiv || {}), ...(meta.putih || []), ...(bayar.banks || []).map(b => b.accountNumber)]
  _resmi = daftar.flatMap(x => String(x || '').match(/\+?\d(?:[\s.-]?\d){7,}/g) || [])
  return _resmi
}

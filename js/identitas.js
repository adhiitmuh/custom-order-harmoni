// Identitas usaha di invoice & kwitansi: merek + badan usaha resmi (bukti merek Harmoni milik CV, mis. untuk Meta).
// Diatur Owner di Pengaturan → 🏢 Identitas usaha (settings/identitas_usaha).
import { db } from './config.js'
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js'

// teleponDivisi: { [divisi]: nomor WA toko divisi itu } — kosong = pakai `telepon` (nomor usaha/pusat)
export const IDENTITAS_AWAL = { namaMerek: 'Harmoni Indonesia', namaBadan: 'CV Ghameera Harmonis Utama', alamat: '', telepon: '', teleponDivisi: {} }

const teleponUntuk = (i, division) => (division && i.teleponDivisi?.[division]) || i.telepon

let _id = null
export async function muatIdentitas() {
  if (_id) return _id
  try { const s = await getDoc(doc(db, 'settings', 'identitas_usaha')); _id = { ...IDENTITAS_AWAL, ...(s.exists() ? s.data() : {}) } }
  catch { _id = { ...IDENTITAS_AWAL } }
  return _id
}

const escI = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function identitasHtml(division = '', i = _id || IDENTITAS_AWAL) {
  const kontak = [i.alamat, teleponUntuk(i, division)].filter(Boolean).map(escI).join(' · ')
  return `<div style="font-size:10px;color:rgba(3,69,67,.55);line-height:1.5"><b>${escI(i.namaMerek)}</b> — dikelola oleh <b>${escI(i.namaBadan)}</b>${kontak ? '<br>' + kontak : ''}</div>`
}

export function identitasTeks(division = '', i = _id || IDENTITAS_AWAL) {
  return [`_${i.namaMerek} — dikelola oleh ${i.namaBadan}_`, [i.alamat, teleponUntuk(i, division)].filter(Boolean).join(' · ')].filter(Boolean).join('\n')
}

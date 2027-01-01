// Nomor WA pelanggan hanya untuk Owner.
// Order menyimpan `pelangganId` + `kontakSamar` (0812••••890); nomor asli di `kontak_pelanggan/{pelangganId}`
// yang hanya bisa dibaca Owner (rules) dan hanya ditulis Worker (/pelanggan/*).
// Order lama (sebelum dipindah lewat Pengaturan → Pindahkan nomor pelanggan) masih punya `customerContact`.
import { auth, db } from './config.js'
import { collection, getDocs } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js'

const WORKER_URL = 'https://harmoni-order-api.adhiitmuh.workers.dev'

// Kunci pengelompokan pelanggan yang aman untuk semua role (tanpa nomor asli)
export function kunciPelanggan(o) {
  if (o.pelangganId) return o.pelangganId
  const d = String(o.customerContact || '').replace(/\D/g, '')
  const n = d.startsWith('0') ? '62' + d.slice(1) : d.startsWith('8') ? '62' + d : d
  return n.length >= 9 ? n : 'nama:' + String(o.customerName || '').toUpperCase().trim()
}

// Tampilan nomor untuk non-Owner
export const kontakTampil = o => o.kontakSamar || ''

let _peta = null
// Owner: isi o.customerContact (di memori) dari kontak_pelanggan.
// Role lain: buang customerContact order lama (belum dipindah) dari memori supaya tidak terpakai di tombol WA.
export async function isiKontakOwner(profile, orders) {
  if (!orders?.length) return orders
  if (profile?.role !== 'owner') { orders.forEach(o => { delete o.customerContact }); return orders }
  if (!_peta) {
    const snap = await getDocs(collection(db, 'kontak_pelanggan')).catch(() => ({ docs: [] }))
    _peta = new Map(snap.docs.map(d => [d.id, d.data().kontak || '']))
  }
  orders.forEach(o => { if (o.pelangganId && _peta.has(o.pelangganId)) o.customerContact = _peta.get(o.pelangganId) })
  return orders
}

async function panggil(path, body) {
  const idToken = await auth.currentUser?.getIdToken()
  const res = await fetch(`${WORKER_URL}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` }, body: JSON.stringify(body),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok || j.error) throw new Error(j.error || 'Gagal menghubungi server')
  return j
}
// Nomor yang diketik admin → { pelangganId (null bila customer baru & buat=false), samar }
export const daftarkanKontak = (kontak, nama, buat = true) => panggil('/pelanggan/kunci', { kontak, nama, buat })
// Owner: ganti nomor satu order
export const ubahKontakOrder = (orderId, kontak, nama) => { _peta = null; return panggil('/pelanggan/ubah', { orderId, kontak, nama }) }
// Owner: pindahkan nomor order lama (dipanggil ulang sampai selesai)
export const migrasiKontak = () => { _peta = null; return panggil('/pelanggan/migrasi', {}) }

// Produksi tidak perlu tahu siapa pembelinya: tampilkan nomor order sebagai ganti nama (hanya tampilan)
export const namaUntuk = (o, profile, pengganti) => profile?.role === 'production' ? (pengganti ?? (o.orderNumber || 'Pelanggan')) : (o.customerName || '')

// Nomor HP yang ditulis di isi chat (mis. customer mengetik nomornya) disamarkan untuk selain Owner — tampilan saja
const RE_HP = /(?:\+?62|\b0)[\s.-]?8(?:[\s.-]?\d){7,12}/g
export function samarkanTeks(teks, profile) {
  if (!teks || profile?.role === 'owner') return teks
  return String(teks).replace(RE_HP, m => {
    const d = m.replace(/\D/g, ''), lokal = d.startsWith('62') ? '0' + d.slice(2) : d
    return lokal.slice(0, 4) + '••••' + lokal.slice(-3)
  })
}

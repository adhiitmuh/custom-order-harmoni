// Kewajiban Antar Pemilik — satu rumus untuk halaman Owner (kewajiban-pemilik.html) dan Worker /hak-saya
// (halaman Hak Saya pemilik divisi). Hanya boleh meng-import file tanpa import (dibundel ke Worker).
import { labelRekening, banksPemilikDivisi } from './pembayaran-dasar.js'

export const normNama = s => String(s || '').replace(/\s*\(owner\)/i, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim()

// Nama pemilik per divisi: settings/pemilik_divisi → pemegang rekening pemilik divisi → 'Adi'
export function pemilikPerDivisi(divisions, info, simpanan = {}) {
  const pemilik = {}
  divisions.forEach(d => { pemilik[d] = String(simpanan[d] || '').replace(/\s*\(owner\)/i, '') || banksPemilikDivisi(info, d)[0]?.accountHolder || 'Adi' })
  return pemilik
}

// Siapa pemilik uang yang diterima pembayaran ini (dipakai juga Peta Pembayaran di Pengaturan)
export function penerima(p, { info, lokasi, pemilik }) {
  const semuaPemilik = [...new Set(Object.values(pemilik))]
  const cocokkan = nama => semuaPemilik.find(x => normNama(x) === normNama(nama)) || nama
  if (p.rekeningNo && String(p.metode || '').startsWith('transfer')) {
    const b = (info.banks || []).find(b => String(b.accountNumber || '').replace(/\s+/g, '') === p.rekeningNo)
    if (b?.accountHolder) return { nama: cocokkan(b.accountHolder), lewat: labelRekening(p) }
  }
  if (String(p.metode || '').startsWith('qris')) {
    const q = (info.qris || []).find(q => q.nama && q.nama === p.rekeningNo)
    if (q?.atasNama) return { nama: cocokkan(q.atasNama), lewat: labelRekening(p) }
  }
  // Tunai / tanpa nomor rekening: milik pemilik cabang; di pusat customer diarahkan ke divisinya → pemilik divisi order itu
  const l = lokasi[p.lokasiId]
  if (l?.divisiPemilik && l.tipe !== 'pusat') return { nama: pemilik[l.divisiPemilik], lewat: `${labelRekening(p)} · ${l.nama}` }
  return { nama: pemilik[p.division] || 'Adi', lewat: `${labelRekening(p)} · ${l?.nama || 'HQ'}` }
}

// orders: {id: order}; bayar: [pembayaran {id,...}]; setoran: [setoran_pemilik {id,...}]; bln 'YYYY-MM'.
// Saldo berjalan s.d. akhir bulan terpilih (tunggakan bulan sebelumnya ikut terbawa); transfer melunasi bulan terlama dulu.
export function hitungKewajiban({ info, lokasi, pemilik, orders, bayar, setoran, bln }) {
  const akhir = bln + '-31'
  const semuaTf = setoran.filter(t => (t.tgl || '') <= akhir)
  const transfer = semuaTf.filter(t => (t.tgl || '').startsWith(bln))
  const semuaBaris = []
  bayar.filter(p => (p.tgl || '') <= akhir).forEach(p => {
    const o = orders[p.orderId] || {}
    if (o.status === 'cancelled') return                      // order batal tidak menimbulkan kewajiban
    const ke = pemilik[o.division || p.division] || 'Adi'     // divisi terbaru (order bisa dipindah divisi)
    const dari = penerima(p, { info, lokasi, pemilik })
    if (normNama(dari.nama) === normNama(ke)) return
    const total = Number(o.totalPrice) || 0, modal = Number(o.hargaModal) || 0
    // Order milik pemilik divisi: seluruh pembayaran hak pemilik divisi (bukan hanya modal)
    const rasio = o.milikDivisi === true ? 1 : total > 0 && modal > 0 ? Math.min(1, modal / total) : null
    semuaBaris.push({ p, dari: dari.nama, lewat: dari.lewat, ke, rasio, modal: rasio == null ? 0 : Math.round((Number(p.jumlah) || 0) * rasio) })
  })
  const baris = semuaBaris.filter(b => (b.p.tgl || '').startsWith(bln))
  const pasangan = {}
  const P = (d, k) => (pasangan[d + ' → ' + k] = pasangan[d + ' → ' + k] || { dari: d, ke: k, wajib: 0, belumModal: 0, n: 0, sudah: 0, wajibTotal: 0, sudahTotal: 0, perBulan: {} })
  semuaBaris.forEach(b => {
    const x = P(b.dari, b.ke), m = b.p.tgl.slice(0, 7)
    x.wajibTotal += b.modal; x.perBulan[m] = (x.perBulan[m] || 0) + b.modal
    if (m === bln) { x.wajib += b.modal; x.n++; if (b.rasio == null) x.belumModal++ }
  })
  semuaTf.forEach(t => { const x = P(t.dari, t.ke); x.sudahTotal += Number(t.jumlah) || 0; if ((t.tgl || '').startsWith(bln)) x.sudah += Number(t.jumlah) || 0 })
  const [y, mm] = bln.split('-').map(Number)
  Object.values(pasangan).forEach(x => {
    let bayarSisa = x.sudahTotal; x.tunggakan = []
    Object.keys(x.perBulan).sort().forEach(m => { const pakai = Math.min(bayarSisa, x.perBulan[m]); bayarSisa -= pakai; const sisa = x.perBulan[m] - pakai; if (sisa > 0) x.tunggakan.push({ m, sisa }) })
    x.tunggakan.forEach(t => { const [ty, tm] = t.m.split('-').map(Number); t.umur = (y - ty) * 12 + (mm - tm) })
    x.saldo = x.wajibTotal - x.sudahTotal
  })
  return { semuaBaris, baris, pasangan, transfer, semuaTf }
}

// Penjahit per order (Jersey/Tailor): beberapa penjahit bisa berbagi satu order.
// order.tailors        = [{ id, nama, qty, upah, catatan }]  — diisi produksi/owner
// order.tailorPayments = { [id]: { jumlah, at, by } }         — HANYA Owner (dikunci di firestore.rules)
// Data lama (tailorName + tailorPaid) tetap dibaca sebagai satu penjahit.

export const DIVISI_PENJAHIT = ['jersey', 'tailor']

export function daftarPenjahit(o) {
  if (Array.isArray(o?.tailors) && o.tailors.length) return o.tailors
  if (o?.tailorName) return [{ id: 'lama', nama: o.tailorName, qty: null, upah: null, catatan: '' }]
  return []
}

export function pembayaranPenjahit(o, t) {
  const p = o?.tailorPayments?.[t.id]
  if (p) return p
  // Data lama: satu tanda "Upah Sudah Ditransfer" untuk seluruh order
  if (t.id === 'lama' && o?.tailorPaid) return { jumlah: null, at: o.tailorPaidAt || null, by: o.tailorPaidBy || '' }
  return null
}

// Ringkasan upah jahit satu order
export function statusUpahPenjahit(o) {
  const list = daftarPenjahit(o)
  if (!list.length) return { status: 'kosong', total: 0, dibayar: 0, sisa: 0, jumlah: 0, lunasCount: 0 }
  let total = 0, dibayar = 0, lunasCount = 0
  list.forEach(t => {
    const upah = Number(t.upah) || 0
    total += upah
    const p = pembayaranPenjahit(o, t)
    if (p) {
      const bayar = Number(p.jumlah ?? upah) || 0
      dibayar += bayar
      // Ditransfer kurang dari upah tercatat = belum lunas (sisanya tetap tampil)
      if (!upah || bayar >= upah) lunasCount++
    }
  })
  const status = lunasCount === list.length ? 'lunas' : lunasCount > 0 ? 'sebagian' : 'belum'
  return { status, total, dibayar, sisa: Math.max(0, total - dibayar), jumlah: list.length, lunasCount }
}

const rp = n => 'Rp' + Math.round(Number(n) || 0).toLocaleString('id-ID')

// Badge kecil untuk daftar order / laporan
export function badgeUpahPenjahit(o, { ringkas = false } = {}) {
  if (!DIVISI_PENJAHIT.includes(o?.division)) return ''
  const s = statusUpahPenjahit(o)
  const gaya = 'font-size:10px;font-weight:700;padding:2px 7px;border-radius:999px;white-space:nowrap;'
  if (s.status === 'kosong') return `<span style="${gaya}background:rgba(3,69,67,.06);color:rgba(3,69,67,.45)">🧵 penjahit belum diisi</span>`
  if (s.status === 'lunas') return `<span style="${gaya}background:#ecfdf5;color:#047857">🧵 upah ditransfer${ringkas ? '' : ' · ' + s.jumlah + ' penjahit'}</span>`
  const ket = s.status === 'sebagian' ? `${s.lunasCount}/${s.jumlah} ditransfer` : 'belum ditransfer'
  return `<span style="${gaya}background:#fef2f2;color:#b91c1c;border:1px solid #fecaca">🧵 upah ${ket}${s.sisa && !ringkas ? ' · sisa ' + rp(s.sisa) : ''}</span>`
}

// Divisi Jersey/Tailor yang boleh diajukan upahnya oleh user ini (sama dengan firestore.rules bolehAjukanUpah):
// Owner semua; production sesuai divisinya (kosong = semua); CS hanya bila merangkap production divisi itu.
export function divisiBolehAjukanUpah(profile) {
  if (!profile) return []
  if (profile.role === 'owner') return [...DIVISI_PENJAHIT]
  const divs = profile.apps?.custom_order?.divisions || []
  if (profile.role === 'production') return divs.length ? DIVISI_PENJAHIT.filter(d => divs.includes(d)) : [...DIVISI_PENJAHIT]
  if (profile.role === 'cs' && (profile.merangkapProduction || profile.apps?.custom_order?.merangkapProduction === true)) return DIVISI_PENJAHIT.filter(d => divs.includes(d))
  return []
}

// Total upah menurut keterangan harga: jumlah semua angka setelah "=" (mis. "8 pcs × 10.000 = 80.000"),
// kalau tidak ada "=", jumlah "N pcs × harga". null bila keterangan tidak berisi hitungan.
export function totalDariKet(ket) {
  const angka = t => +String(t).replace(/[^\d]/g, '') || 0
  const s = String(ket || '')
  const sama = [...s.matchAll(/=\s*(?:rp\.?\s*)?([\d.,]+)/gi)].map(m => angka(m[1].replace(/[.,]\d{1,2}$/, '')))
  if (sama.length) return sama.reduce((a, b) => a + b, 0) || null
  const kali = [...s.matchAll(/(\d+)\s*(?:pcs|pc|potong|stel|set)?\s*[x×*]\s*(?:rp\.?\s*)?([\d.]+)/gi)].map(m => angka(m[1]) * angka(m[2]))
  return kali.length ? kali.reduce((a, b) => a + b, 0) || null : null
}
// Cek upah vs keterangan → pesan peringatan atau '' bila cocok / tidak bisa dicek
export function cekUpahKet(upah, ket) {
  const t = totalDariKet(ket)
  if (!t || !upah || Math.abs(t - upah) < 1) return ''
  const rp = n => 'Rp' + Number(n).toLocaleString('id-ID')
  return `Upah diisi ${rp(upah)}, tetapi keterangan "${ket}" menghitung ${rp(t)}.`
}

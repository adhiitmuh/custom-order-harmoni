// Aturan metode & rekening pembayaran tanpa import apa pun — dipakai aplikasi (lewat js/pembayaran.js)
// dan Worker (dibundel ke api/create-order.js untuk /hak-saya). Jangan menambah import di file ini.

// 'cash' → Tunai, 'qris' → QRIS, 'transfer_bca' → Transfer BCA
export function labelMetode(m) {
  if (!m) return 'Belum dipilih'
  const [base, no] = String(m).split('@')
  const l = base === 'cash' ? 'Tunai' : base === 'qris' ? 'QRIS'
    : base.startsWith('transfer_') ? 'Transfer ' + base.slice(9).replace(/_/g, ' ').toUpperCase() : base
  return no ? `${l} · ${no}` : l
}
// Nilai pilihan "transfer_bri@1234567890" → metode 'transfer_bri' + nomor rekening tujuan
export function pisahMetode(v) {
  const [metode, rekeningNo = ''] = String(v || '').split('@')
  return { metode, rekeningNo }
}
// Label rekening tujuan sebuah pembayaran: "Transfer BRI · 1234567890" (atau per bank untuk data tanpa nomor)
export const labelRekening = p => labelMetode(p.metode) + (p.rekeningNo ? ' · ' + p.rekeningNo : '')
export const grupMetode = m0 => { const m = String(m0 || '').split('@')[0]; return m === 'cash' ? 'tunai' : m === 'qris' ? 'qris' : m.startsWith('transfer_') ? 'transfer' : 'lain' }

// ── Aturan rekening & QRIS ─────────────────────────────────────────────
// Pembayaran customer: rekening/QRIS dipilih per LOKASI (cabang). Pengaturan divisi
// pada rekening hanya untuk "Rekening Pemilik Divisi" (tujuan bayar modal/kewajiban).
// Data lama (belum disimpan ulang dgn form baru) tetap memakai filter divisi lamanya.
const _divs = b => Array.isArray(b?.divisions) ? b.divisions : (b?.division ? [b.division] : [])
const _locs = x => Array.isArray(x?.lokasiIds) ? x.lokasiIds : []
const _lama = b => b?.terimaCustomer === undefined && b?.rekeningDivisi === undefined
export const bankTerimaCustomer = b => b?.terimaCustomer !== false
export const bankRekeningDivisi = b => b?.rekeningDivisi === true || (_lama(b) && _divs(b).length > 0)
// Peta pembayaran (Pengaturan → 🗺️): payment_info.peta = { [lokasiId]: { _: [noRek…] (rekening lokasi), [divisi]: [noRek…] } },
// payment_info.modalKe = { [divisi]: [noRek…] pemilik divisi } (nilai lama berupa satu noRek tetap dibaca).
// Lokasi yang sudah diatur di peta memakai peta;
// yang belum tetap memakai pengaturan lama per rekening (centang lokasi/divisi).
const _daftar = v => (Array.isArray(v) ? v : [v]).filter(Boolean)
const _noRek = x => String(x || '').replace(/\s+/g, '')
const _rekAktif = (info, no) => no ? (info?.banks || []).find(b => b.isActive !== false && b.bankName && _noRek(b.accountNumber) === _noRek(no)) : null
export const lokasiPakaiPeta = (info, lokasiId) => !!(lokasiId && info?.peta?.[lokasiId] && Object.values(info.peta[lokasiId]).some(v => _daftar(v).length))
export function banksCustomer(info, { lokasiId = '', division = '' } = {}) {
  if (lokasiPakaiPeta(info, lokasiId)) {
    const p = info.peta[lokasiId]
    const unik = nos => [...new Map(nos.map(no => _rekAktif(info, no)).filter(Boolean).map(b => [_noRek(b.accountNumber), b])).values()]
    if (division) return unik(_daftar(p[division]).length ? _daftar(p[division]) : _daftar(p._))
    return unik(Object.values(p).flatMap(_daftar))
  }
  return (info?.banks || []).filter(b => {
    if (b.isActive === false || !b.bankName || !bankTerimaCustomer(b)) return false
    const locs = _locs(b)
    if (locs.length && lokasiId && !locs.includes(lokasiId)) return false
    // Khusus order divisi tertentu (HQ dibagi per divisi); data lama memakai pembagian divisi lamanya
    const d = _lama(b) ? _divs(b) : (Array.isArray(b.divisiCustomer) ? b.divisiCustomer : [])
    if (d.length && division && !d.includes(division)) return false
    return true
  })
}
export function qrisCustomer(info, { lokasiId = '', division = '' } = {}) {
  const list = Array.isArray(info?.qris) ? info.qris
    : (info?.qrisImageUrl ? [{ imageUrl: info.qrisImageUrl, isActive: info.qrisActive !== false }] : [])
  return list.filter(q => {
    if (q.isActive === false) return false
    if (Array.isArray(q.lokasiIds)) {
      const d = Array.isArray(q.divisiCustomer) ? q.divisiCustomer : []
      return (!q.lokasiIds.length || !lokasiId || q.lokasiIds.includes(lokasiId)) && (!d.length || !division || d.includes(division))
    }
    return !q.division || !division || q.division === division // data lama
  })
}
// Rekening tujuan pembayaran modal/kewajiban ke pemilik divisi
export const banksPemilikDivisi = (info, div) => {
  const dariPeta = _daftar(info?.modalKe?.[div]).map(no => _rekAktif(info, no)).filter(Boolean)
  if (dariPeta.length) return dariPeta
  return (info?.banks || []).filter(b => b.isActive !== false && bankRekeningDivisi(b) && _divs(b).includes(div))
}

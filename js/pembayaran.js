// Riwayat pembayaran order Custom Order — satu dokumen per uang masuk (koleksi `pembayaran`).
// Dipakai order.html / new-order.html saat DP, tambah bayar, lunas, atau koreksi; dibaca laporan-harian.html.
import { db } from './config.js'
import { doc, collection, Timestamp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js'

// Tanggal lokal (WITA), bukan UTC
export const tglLokal = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export * from './pembayaran-dasar.js?v=20270102b'
import { pisahMetode, grupMetode, banksCustomer, qrisCustomer } from './pembayaran-dasar.js?v=20270102b'
// Kunci QRIS untuk laporan per rekening: "qris@<nama>"
export const kunciQris = (q, i = 0) => String(q?.nama || `QRIS ${i + 1}`).replace(/@/g, '').trim()

// Pilihan metode dari Pengaturan: setiap rekening & QRIS aktif untuk lokasi itu, plus tunai.
// Nilai transfer membawa nomor rekening tujuan: "transfer_bri@1234567890"; QRIS: "qris@QRIS Cabang A".
export function opsiMetode(paymentInfo, terpilih = '', { lokasiId = '', division = '' } = {}) {
  const opts = []
  if (paymentInfo?.cashActive !== false) opts.push(['cash', '💵 Tunai'])
  const qr = qrisCustomer(paymentInfo, { lokasiId, division })
  if (qr.length === 1 && !qr[0].nama) opts.push(['qris', '📱 QRIS'])
  else qr.forEach((q, i) => opts.push(['qris@' + kunciQris(q, i), `📱 QRIS · ${kunciQris(q, i)}`]))
  banksCustomer(paymentInfo, { lokasiId, division }).forEach(b => {
    const val = 'transfer_' + b.bankName.toLowerCase().replace(/\s+/g, '_') + (b.accountNumber ? '@' + String(b.accountNumber).replace(/\s+/g, '') : '')
    opts.push([val, `🏦 Transfer ${b.bankName}${b.accountNumber ? ' · ' + b.accountNumber : ''}${b.accountHolder ? ' (' + b.accountHolder + ')' : ''}`])
  })
  if (!opts.some(o => o[0].startsWith('transfer_'))) opts.push(['transfer_bri', '🏦 Transfer BRI'], ['transfer_bni', '🏦 Transfer BNI'], ['transfer_bca', '🏦 Transfer BCA'], ['transfer_mandiri', '🏦 Transfer Mandiri'])
  // Metode lama tanpa nomor rekening ("transfer_bri") → pilih rekening pertama bank itu
  let pilih = terpilih
  if (pilih && !opts.some(o => o[0] === pilih)) pilih = opts.find(o => o[0].split('@')[0] === pilih)?.[0] || ''
  const uniq = [...new Map(opts).entries()]
  return '<option value="">— Pilih metode —</option>' + uniq.map(([v, l]) => `<option value="${v}" ${v === pilih ? 'selected' : ''}>${l}</option>`).join('')
}

// Lokasi uang diterima: lokasi staf yang mencatat; kalau staf belum punya lokasi, lokasi order
export function lokasiPembayaran(profile, order) {
  return {
    lokasiId: profile?.lokasiId || order?.lokasiId || '',
    lokasiNama: profile?.lokasiNama || (profile?.lokasiId ? '' : order?.lokasiNama) || '',
  }
}

// Dokumen pembayaran siap ditulis (batch.set(ref, data)). jumlah boleh minus untuk koreksi.
export function entriPembayaran(order, orderId, profile, { jumlah, metode: metodeRaw, jenis, catatan = '', pegang = 'laci' }) {
  const ref = doc(collection(db, 'pembayaran'))
  const { metode, rekeningNo } = pisahMetode(metodeRaw)
  const now = Timestamp.now()
  return { ref, data: {
    orderId, orderNumber: order?.orderNumber || '', customerName: order?.customerName || '', division: order?.division || '',
    orderLokasiId: order?.lokasiId || '', orderOleh: order?.createdByName || '',
    jumlah: Math.round(Number(jumlah) || 0), metode: metode || '', rekeningNo, jenis: jenis || 'dp', catatan,
    tgl: tglLokal(), at: now,
    olehUid: profile?.id || '', olehNama: profile?.name || '',
    ...lokasiPembayaran(profile, order),
    // Tunai: 'laci' = masuk laci kasir (dihitung di Tutup Kasir), 'staf' = dipegang pencatat dulu (wajib disetor, lihat setor_tunai)
    ...(metode === 'cash' && Number(jumlah) > 0 ? { pegang: pegang === 'staf' ? 'staf' : 'laci' } : {}),
  } }
}
// Jenis pembayaran dari perubahan DP
export const jenisDari = (lama, baru, total) => baru < lama ? 'koreksi' : (lama <= 0 ? (baru >= total && total > 0 ? 'lunas' : 'dp') : (baru >= total ? 'pelunasan' : 'cicilan'))

// ── Uang tunai dipegang di mana ─────────────────────────────────────────
// Pilihan saat mencatat pembayaran TUNAI. Ditampilkan hanya bila metode = Tunai.
export const htmlPegang = (id, lokasiNama = '') => `<div id="${id}Wrap" style="display:none;margin:0 0 10px">
  <label style="font-size:11px;color:rgba(3,69,67,.5)">Uang tunainya sekarang di mana? *</label>
  <select id="${id}" style="font-size:13px">
    <option value="laci">💰 Masuk laci kasir${lokasiNama ? ' ' + lokasiNama : ''}</option>
    <option value="staf">🤝 Saya pegang dulu (diterima di luar toko) — wajib disetor</option>
  </select>
  <div style="font-size:11px;color:#b45309;margin-top:3px" id="${id}Info"></div></div>`
// Tampilkan pilihan pegang bila metode tunai; panggil saat metode berubah
export function aturPegang(id, metodeRaw) {
  const w = document.getElementById(id + 'Wrap'); if (!w) return
  const tunai = grupMetode(pisahMetode(metodeRaw).metode) === 'tunai'
  w.style.display = tunai ? '' : 'none'
  const sel = document.getElementById(id), info = document.getElementById(id + 'Info')
  if (sel && info) { const f = () => { info.textContent = sel.value === 'staf' ? 'Tercatat sebagai uang di tangan Anda sampai disetor (Kas Cabang → 💵 Uang di Tangan).' : '' }; sel.onchange = f; f() }
}
export const nilaiPegang = id => document.getElementById(id + 'Wrap')?.style.display === 'none' ? 'laci' : (document.getElementById(id)?.value || 'laci')

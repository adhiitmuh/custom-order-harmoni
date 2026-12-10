// Perubahan order SETELAH produksi mulai (item/nama/qty/ukuran/varian/daftar nama papan/catatan/desain/deadline).
// Supaya anak produksi tidak terlanjur mengerjakan versi lama:
//  - order diberi tanda `perubahanBelumDicek` {at, oleh, teks[]} → banner merah di order, tanda di Papan Nama Sheet & daftar order,
//    sampai produksi menekan "✓ Sudah dicek produksi";
//  - riwayat lengkap di `perubahanProduksi` (arrayUnion);
//  - notifikasi lonceng `notifications` type 'perubahan_item' untuk divisi order itu.
import { db } from './config.js'
import { collection, addDoc, Timestamp, arrayUnion } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js'

// Produksi dianggap sudah mulai bila status sudah dikerjakan / QC, atau progres > 0
export const sudahProduksi = o => ['in-progress', 'quality-check'].includes(o?.status) || (Number(o?.progressPercentage) || 0) > 0 && !['done', 'delivered', 'cancelled'].includes(o?.status)

const nm = it => `${it?.name || 'Item'}${it?.varian ? ' – ' + it.varian : ''}`
const daftarNama = it => String(it?.namaCustom || '').split(/\n+/).map(x => x.trim()).filter(Boolean)

// Ringkasan perbedaan (teks singkat untuk produksi)
export function bedaOrder(lama, baru) {
  const t = []
  if (baru.orderItems) {
    const a = lama.orderItems || [], b = baru.orderItems || []
    const n = Math.max(a.length, b.length)
    for (let i = 0; i < n; i++) {
      const x = a[i], y = b[i]
      if (x && !y) { t.push(`Item dihapus: ${nm(x)} (${x.qty || 0} pcs)`); continue }
      if (!x && y) { t.push(`Item baru: ${nm(y)} (${y.qty || 0} pcs)`); continue }
      if (nm(x) !== nm(y)) t.push(`Item diganti: ${nm(x)} → ${nm(y)}`)
      if ((+x.qty || 0) !== (+y.qty || 0)) t.push(`Jumlah ${nm(y)}: ${x.qty || 0} → ${y.qty || 0} pcs`)
      const dx = daftarNama(x), dy = daftarNama(y)
      if (dx.join('\n') !== dy.join('\n')) {
        const hilang = dx.filter(v => !dy.includes(v)), tambah = dy.filter(v => !dx.includes(v))
        t.push(`Daftar nama ${nm(y)} diubah` + (hilang.length ? ` · dihapus/diganti: ${hilang.slice(0, 5).join(', ')}${hilang.length > 5 ? '…' : ''}` : '') + (tambah.length ? ` · baru: ${tambah.slice(0, 5).join(', ')}${tambah.length > 5 ? '…' : ''}` : ''))
      }
    }
  }
  if ('sizeBreakdown' in baru) {
    const f = s => Object.entries(s || {}).filter(([, v]) => +v > 0).map(([k, v]) => `${k}:${v}`).join(' ')
    if (f(lama.sizeBreakdown) !== f(baru.sizeBreakdown)) t.push(`Ukuran: ${f(lama.sizeBreakdown) || '-'} → ${f(baru.sizeBreakdown) || '-'}`)
  }
  if ('varian' in baru && (lama.varian || '') !== (baru.varian || '')) t.push(`Varian: ${lama.varian || '-'} → ${baru.varian || '-'}`)
  if ('notes' in baru && (lama.notes || '').trim() !== (baru.notes || '').trim()) t.push('Catatan order diubah')
  if ('dueDate' in baru && (lama.dueDate || '') !== (baru.dueDate || '')) t.push(`Deadline: ${lama.dueDate || '-'} → ${baru.dueDate || '-'}`)
  if ('customerName' in baru && (lama.customerName || '') !== (baru.customerName || '')) t.push(`Nama pemesan: ${lama.customerName || '-'} → ${baru.customerName || '-'}`)
  if (baru._desainBaru) t.push(`Desain ditambah (${baru._desainBaru} file)`)
  return t
}

// Kolom tambahan untuk updateDoc (digabung ke update yang sama) + kirim notifikasi. Kosong bila produksi belum mulai / tidak ada beda.
export function catatPerubahan(order, orderId, baru, profile) {
  if (!sudahProduksi(order) || profile?.role === 'production') return {}   // perubahan oleh tim produksi sendiri tidak perlu ditandai ke produksi
  const teks = bedaOrder(order, baru); if (!teks.length) return {}
  const now = Timestamp.now(), oleh = profile?.name || ''
  const sebelum = order.perubahanBelumDicek?.teks || []
  addDoc(collection(db, 'notifications'), {
    type: 'perubahan_item', orderId, orderNumber: order.orderNumber || '', division: order.division || '', lokasiId: order.lokasiId || null,
    fromUid: profile?.id || '', fromName: oleh, fromRole: profile?.role || '', preview: ('⚠️ Diubah saat produksi: ' + teks.join('; ')).slice(0, 160), createdAt: now,
  }).catch(() => {})
  return {
    perubahanBelumDicek: { at: now, oleh, teks: [...sebelum, ...teks].slice(-20) },
    perubahanProduksi: arrayUnion({ at: new Date().toISOString(), oleh, teks }),
  }
}

export const PESAN_KUNCI = 'Pesanan yang sudah masuk produksi tidak dapat diubah lagi (desain, nama, ukuran, jumlah, item) — sesuai kesepakatan awal.'
// Setelah produksi mulai, isi pesanan (item, nama, qty, ukuran, varian, catatan, desain) hanya boleh diubah Owner.
// Deadline & nama pemesan tidak dikunci.
export function dikunciProduksi(order, profile, baru) {
  if (!sudahProduksi(order) || profile?.role === 'owner' || profile?.role === 'production') return false
  if (!baru) return true
  return bedaOrder(order, baru).some(t => !/^(Deadline|Nama pemesan)/.test(t))
}
// Dipanggil sebelum menyimpan perubahan: CS diblokir; Owner diberi peringatan dulu
export function konfirmasiUbahSaatProduksi(order, profile, baru) {
  if (!sudahProduksi(order)) return true
  if (dikunciProduksi(order, profile, baru)) {
    alert('🔒 Order ini SUDAH DIKERJAKAN produksi.\n\n' + PESAN_KUNCI + '\n\nKalau memang harus diubah (kesalahan dari kita / sudah disetujui), minta Owner yang mengubah.')
    return false
  }
  if (profile?.role !== 'owner') return true
  return confirm('⚠️ Order ini SUDAH DIKERJAKAN produksi.\n\nPerubahan akan ditandai merah ke produksi sampai mereka menekan "Sudah dicek". Kabari juga produksi langsung.\n\nLanjutkan mengubah?')
}

// Notifikasi lonceng saat status berubah (mis. produksi menandai Selesai → CS langsung tahu)
export function notifStatus(order, orderId, statusBaru, profile, label) {
  // Hanya status penting supaya lonceng tidak penuh: QC, selesai (CS kabari customer), dikirim, dibatalkan
  if (!statusBaru || statusBaru === order.status || !['quality-check', 'done', 'delivered', 'cancelled'].includes(statusBaru)) return
  addDoc(collection(db, 'notifications'), {
    type: 'status', orderId, orderNumber: order.orderNumber || '', division: order.division || '', lokasiId: order.lokasiId || null,
    fromUid: profile?.id || '', fromName: profile?.name || '', fromRole: profile?.role || '', preview: `Status → ${label || statusBaru}`, createdAt: Timestamp.now(),
  }).catch(() => {})
}

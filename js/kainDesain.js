// Cek kain dari foto desain: ambil warna dari foto → kode kain terdekat di Katalog Kain YH + stok gudang kain (meter)
// → hitung kebutuhan (jumlah baju × meter per baju × porsi warna) → cukup / kurang. Hasil disimpan di order.kainDesain.
import { kainYH } from './stokYH.js?v=20261127b'

const esc = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const hex2 = n => n.toString(16).padStart(2, '0')
const keHex = ([r, g, b]) => '#' + hex2(r) + hex2(g) + hex2(b)
const dariHex = h => { const m = String(h || '').replace('#', '').match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i); return m ? [1, 2, 3].map(i => parseInt(m[i], 16)) : null }
// sRGB → CIE Lab (D65) untuk jarak warna yang mirip penglihatan
function keLab([r, g, b]) {
  const f = c => { c /= 255; return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92 }
  const R = f(r), G = f(g), B = f(b)
  let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047, y = R * 0.2126 + G * 0.7152 + B * 0.0722, z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883
  const t = v => v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116
  x = t(x); y = t(y); z = t(z)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
const jarak = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
export const namaKain = (j, v) => `${j.nama} ${v.kode}`

// Kain katalog terdekat untuk satu warna (urut jarak), dengan stok meter
export function kainTerdekat(data, rgb, n = 6, jenis = '') {
  const lab = keLab(rgb), out = []
  for (const j of data.jenis) if (!jenis || j.nama === jenis) for (const v of (j.varian || [])) {
    const c = dariHex(v.hex); if (!c) continue
    const nama = namaKain(j, v)
    out.push({ nama, jenis: j.nama, kode: v.kode, ket: v.ket || '', hex: v.hex, d: jarak(lab, keLab(c)), stok: +(data.stok[nama] || 0) })
  }
  return out.sort((a, b) => a.d - b.d).slice(0, n)
}
// Warna utama dari gambar (k-means sederhana pada piksel yang diperkecil)
function warnaUtama(ctx, w, h, k = 6) {
  const px = ctx.getImageData(0, 0, w, h).data, titik = []
  for (let i = 0; i < px.length; i += 4 * 3) if (px[i + 3] > 200) titik.push([px[i], px[i + 1], px[i + 2]])
  if (!titik.length) return []
  let pusat = Array.from({ length: k }, (_, i) => titik[Math.floor((i + 0.5) * titik.length / k)].slice())
  let grup = []
  for (let it = 0; it < 8; it++) {
    grup = pusat.map(() => [])
    for (const p of titik) { let bi = 0, bd = 1e9; pusat.forEach((c, i) => { const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2; if (d < bd) { bd = d; bi = i } }); grup[bi].push(p) }
    pusat = grup.map((g, i) => g.length ? [0, 1, 2].map(c => Math.round(g.reduce((s, p) => s + p[c], 0) / g.length)) : pusat[i])
  }
  return pusat.map((c, i) => ({ rgb: c, porsi: grup[i].length / titik.length })).filter(x => x.porsi > 0.02).sort((a, b) => b.porsi - a.porsi)
}

// Jendela cek kain. foto: daftar URL gambar desain; jumlahBaju bawaan; simpan(hasil) dipanggil saat disimpan
export async function bukaCekKain({ foto = [], jumlahBaju = 0, awal = null, simpan, bolehSimpan = true }) {
  const data = await kainYH()
  if (!data.jenis.length) { alert('Katalog kain YH belum bisa dibaca / masih kosong'); return }
  const wrap = document.createElement('div')
  wrap.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px'
  wrap.innerHTML = `<div class="card" style="max-width:760px;width:100%;max-height:94vh;overflow:auto">
    <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start"><div><h3 style="font-size:15px;font-weight:800">🎨 Cek kain dari foto desain</h3>
      <p style="font-size:12px;color:rgba(3,69,67,.6)">Ketuk bagian baju di foto untuk mengambil warnanya (atau pilih dari saran). Sistem mencarikan kain terdekat di Katalog Kain YH beserta stok gudangnya.</p></div>
      <button class="btn btn-ghost btn-sm" data-x style="border:1.5px solid rgba(3,69,67,.3)">✕ Tutup</button></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0" data-pilihfoto>
      ${foto.map((f, i) => `<img src="${esc(f)}" data-f="${i}" style="width:54px;height:54px;object-fit:cover;border-radius:8px;border:2px solid transparent;cursor:pointer">`).join('')}
      <label class="btn btn-ghost btn-sm" style="cursor:pointer">📁 Foto lain<input type="file" accept="image/*" data-file style="display:none"></label>
      <button type="button" class="btn btn-ghost btn-sm" data-tempel>📋 Tempel foto</button></div>
    <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px" data-grid>
      <div><canvas data-cv style="width:100%;border-radius:10px;cursor:crosshair;background:#f1f5f9;touch-action:manipulation"></canvas>
        <div style="font-size:11px;color:rgba(3,69,67,.55);margin:6px 0 2px">Saran warna dari foto (ketuk untuk menambah):</div><div data-saran style="display:flex;gap:6px;flex-wrap:wrap"></div></div>
      <div>
        <label style="display:block;font-size:11px;color:rgba(3,69,67,.6);margin-bottom:6px">Bahan kain yang dipakai
          <select data-jenis style="font-size:13px"><option value="">Semua bahan</option>${data.jenis.map(j => { const st = (j.varian || []).reduce((t, v) => t + (+data.stok[namaKain(j, v)] || 0), 0)
            return `<option value="${esc(j.nama)}" ${awal?.jenis === j.nama ? 'selected' : ''}>${esc(j.nama)} — ${(j.varian || []).length} warna · stok ${+st.toFixed(1)} m</option>` }).join('')}</select></label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px">
          <label style="font-size:11px;color:rgba(3,69,67,.6)">Jumlah baju<input type="number" min="0" data-jml value="${awal?.jumlahBaju ?? jumlahBaju}"></label>
          <label style="font-size:11px;color:rgba(3,69,67,.6)">Kain per baju (meter)<input type="number" min="0" step="0.05" data-mpb value="${awal?.meterPerBaju ?? 1.5}"></label></div>
        <div data-warna></div>
        <div data-total style="margin-top:8px"></div>
      </div></div>
    ${bolehSimpan ? `<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button class="btn btn-primary btn-sm" data-simpan>💾 Simpan ke order</button></div>` : ''}</div>`
  document.body.appendChild(wrap)
  if (innerWidth < 700) wrap.querySelector('[data-grid]').style.gridTemplateColumns = '1fr'
  const cv = wrap.querySelector('[data-cv]'), ctx = cv.getContext('2d', { willReadFrequently: true })
  let warna = (awal?.warna || []).map(w => ({ ...w, rgb: dariHex(w.hex) || [128, 128, 128] }))
  const selJenis = wrap.querySelector('[data-jenis]'), jenis = () => selJenis.value
  // Ganti bahan → kain tiap warna dipilihkan ulang dari bahan itu
  selJenis.onchange = () => { warna.forEach(w => { w.kain = kainTerdekat(data, w.rgb, 1, jenis())[0]?.nama || '' }); gambar() }
  const tutup = () => wrap.remove()
  wrap.querySelector('[data-x]').onclick = tutup

  async function muatGambar(src) {
    try {
      const blob = src instanceof Blob ? src : await (await fetch(src)).blob()
      const url = URL.createObjectURL(blob), img = new Image()
      await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url })
      const s = Math.min(1, 700 / Math.max(img.width, img.height)); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s)
      ctx.drawImage(img, 0, 0, cv.width, cv.height)
      const kecil = document.createElement('canvas'); kecil.width = 90; kecil.height = Math.round(90 * cv.height / cv.width)
      const kc = kecil.getContext('2d', { willReadFrequently: true }); kc.drawImage(img, 0, 0, kecil.width, kecil.height)
      wrap.querySelector('[data-saran]').innerHTML = warnaUtama(kc, kecil.width, kecil.height).map(x => `<button type="button" data-rgb="${x.rgb.join(',')}" title="${Math.round(x.porsi * 100)}% foto" style="width:34px;height:34px;border-radius:8px;border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.2);background:${keHex(x.rgb)};cursor:pointer"></button>`).join('')
      wrap.querySelectorAll('[data-rgb]').forEach(b => b.onclick = () => tambah(b.dataset.rgb.split(',').map(Number)))
    } catch (e) { alert('Foto tidak bisa dibaca di sini — pakai tombol "📁 Foto lain" untuk memilih file fotonya.') }
  }
  wrap.querySelectorAll('[data-f]').forEach(im => im.onclick = () => { wrap.querySelectorAll('[data-f]').forEach(x => x.style.borderColor = 'transparent'); im.style.borderColor = '#034543'; muatGambar(foto[+im.dataset.f]) })
  wrap.querySelector('[data-file]').onchange = e => { const f = e.target.files[0]; if (f) muatGambar(f) }
  wrap.querySelector('[data-tempel]').onclick = async () => {
    try { for (const it of await navigator.clipboard.read()) { const t = it.types.find(x => x.startsWith('image/')); if (t) return muatGambar(await it.getType(t)) } alert('Tidak ada gambar yang disalin') }
    catch { alert('Tidak bisa menempel — pakai "📁 Foto lain"') }
  }
  cv.onclick = e => {
    if (!cv.width) return
    const r = cv.getBoundingClientRect(), x = Math.round((e.clientX - r.left) * cv.width / r.width), y = Math.round((e.clientY - r.top) * cv.height / r.height)
    // Area kecil 3×3 + median per kanal: garis tipis (list/piping) tidak tercampur warna di sebelahnya
    const d = ctx.getImageData(Math.max(0, x - 1), Math.max(0, y - 1), 3, 3).data, ch = [[], [], []]
    for (let i = 0; i < d.length; i += 4) { ch[0].push(d[i]); ch[1].push(d[i + 1]); ch[2].push(d[i + 2]) }
    tambah(ch.map(a => a.sort((p, q) => p - q)[Math.floor(a.length / 2)]))
  }
  function tambah(rgb) {
    if (warna.length >= 6) return alert('Maksimal 6 warna')
    const pilihan = kainTerdekat(data, rgb, 1, jenis())
    warna.push({ rgb, hex: keHex(rgb), porsi: warna.length ? 20 : 60, kain: pilihan[0]?.nama || '' })
    gambar()
  }
  function gambar() {
    const jml = +wrap.querySelector('[data-jml]').value || 0, mpb = +wrap.querySelector('[data-mpb]').value || 0
    const totalPorsi = warna.reduce((t, w) => t + (+w.porsi || 0), 0) || 1
    wrap.querySelector('[data-warna]').innerHTML = !warna.length ? '<div style="font-size:12px;color:rgba(3,69,67,.5);padding:10px;border:1px dashed rgba(3,69,67,.2);border-radius:8px">Belum ada warna — pilih foto lalu ketuk bagian baju</div>'
      : warna.map((w, i) => { const pil = kainTerdekat(data, w.rgb, 6, jenis()), k = pil.find(x => x.nama === w.kain) || pil[0], butuh = jml * mpb * (+w.porsi || 0) / totalPorsi
          const cukup = k && k.stok >= butuh
          return `<div style="border:1px solid rgba(3,69,67,.12);border-radius:10px;padding:8px;margin-bottom:6px">
            <div style="display:flex;gap:8px;align-items:center"><span style="width:28px;height:28px;border-radius:6px;background:${w.hex};box-shadow:0 0 0 1px rgba(0,0,0,.2);flex:0 0 28px"></span>
              <select data-k="${i}" style="flex:1;min-width:0;font-size:12px">${pil.map((x, n) => `<option value="${esc(x.nama)}" ${x.nama === k?.nama ? 'selected' : ''}>${n === 0 ? '★ ' : ''}${esc(x.nama)}${x.ket ? ' · ' + esc(x.ket) : ''} — stok ${+x.stok.toFixed(1)} m${x.d > 35 ? ' (warna beda jauh)' : ''}</option>`).join('')}</select>
              <button type="button" data-hapus="${i}" style="border:none;background:none;color:#b91c1c;font-size:16px;cursor:pointer">✕</button></div>
            <div style="display:flex;gap:8px;align-items:center;margin-top:6px;font-size:12px;flex-wrap:wrap">
              <span style="width:28px;height:14px;border-radius:4px;background:${esc(k?.hex || '#ccc')};box-shadow:0 0 0 1px rgba(0,0,0,.2)" title="contoh warna kain"></span>
              <label>Porsi <input type="number" min="0" max="100" data-p="${i}" value="${w.porsi}" style="width:72px;font-size:13px;text-align:center">%</label>
              <span>butuh <b>${butuh.toFixed(1)} m</b> · stok <b>${k ? +k.stok.toFixed(1) : 0} m</b></span>
              <b style="color:${cukup ? '#047857' : '#b91c1c'}">${cukup ? '✅ cukup' : `❌ kurang ${(butuh - (k?.stok || 0)).toFixed(1)} m`}</b></div></div>` }).join('')
    wrap.querySelectorAll('[data-k]').forEach(s => s.onchange = () => { warna[+s.dataset.k].kain = s.value; gambar() })
    wrap.querySelectorAll('[data-p]').forEach(s => s.onchange = () => { warna[+s.dataset.p].porsi = Math.max(0, +s.value || 0); gambar() })
    wrap.querySelectorAll('[data-hapus]').forEach(b => b.onclick = () => { warna.splice(+b.dataset.hapus, 1); gambar() })
    const totalButuh = jml * mpb
    wrap.querySelector('[data-total]').innerHTML = warna.length ? `<div style="font-size:12px;color:rgba(3,69,67,.65)">Total kain ${totalButuh.toFixed(1)} m untuk ${jml} baju × ${mpb} m · porsi warna dijumlah ${totalPorsi}% (dibagi rata ke 100%)</div>` : ''
  }
  wrap.querySelector('[data-jml]').oninput = gambar; wrap.querySelector('[data-mpb]').oninput = gambar
  const sb = wrap.querySelector('[data-simpan]')
  if (sb) sb.onclick = async () => {
    if (!warna.length) return alert('Tambahkan minimal satu warna')
    const jml = +wrap.querySelector('[data-jml]').value || 0, mpb = +wrap.querySelector('[data-mpb]').value || 0, totalPorsi = warna.reduce((t, w) => t + (+w.porsi || 0), 0) || 1
    const hasil = { jumlahBaju: jml, meterPerBaju: mpb, jenis: jenis(), warna: warna.map(w => { const k = kainTerdekat(data, w.rgb, 500).find(x => x.nama === w.kain); const butuh = jml * mpb * (+w.porsi || 0) / totalPorsi
      return { hex: w.hex, porsi: +w.porsi || 0, kain: w.kain, kainHex: k?.hex || '', butuh: +butuh.toFixed(2), stok: k ? +k.stok.toFixed(2) : 0 } }) }
    sb.disabled = true
    try { await simpan(hasil); tutup() } catch (e) { sb.disabled = false; alert('Gagal menyimpan: ' + e.message) }
  }
  gambar()
  if (foto.length) wrap.querySelector('[data-f="0"]').click()
}

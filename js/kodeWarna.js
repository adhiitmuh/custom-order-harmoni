// Kode warna dari foto desain (jersey / sablon / printing): ketuk bagian desain → HEX, RGB, CMYK.
// Tujuan: bagian desain/print memakai warna yang sama dengan yang disetujui pelanggan. Hasil disimpan di order.kodeWarna.
const esc = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const hex2 = n => n.toString(16).padStart(2, '0').toUpperCase()
export const keHex = ([r, g, b]) => '#' + hex2(r) + hex2(g) + hex2(b)
const dariHex = h => { const m = String(h || '').replace('#', '').match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i); return m ? [1, 2, 3].map(i => parseInt(m[i], 16)) : null }
// Konversi umum RGB → CMYK (%). Hasil cetak tetap tergantung printer & tinta.
export function keCmyk([r, g, b]) {
  const R = r / 255, G = g / 255, B = b / 255, k = 1 - Math.max(R, G, B)
  if (k >= 1) return [0, 0, 0, 100]
  return [(1 - R - k) / (1 - k), (1 - G - k) / (1 - k), (1 - B - k) / (1 - k), k].map(v => Math.round(v * 100))
}
export const teksWarna = w => { const rgb = dariHex(w.hex) || [0, 0, 0]; return `${w.nama ? w.nama + ': ' : ''}${w.hex} · RGB ${rgb.join(', ')} · CMYK ${keCmyk(rgb).join(', ')}` }

function warnaUtama(ctx, w, h, k = 8) {
  const px = ctx.getImageData(0, 0, w, h).data, titik = []
  for (let i = 0; i < px.length; i += 4 * 3) if (px[i + 3] > 200) titik.push([px[i], px[i + 1], px[i + 2]])
  if (!titik.length) return []
  let pusat = Array.from({ length: k }, (_, i) => titik[Math.floor((i + 0.5) * titik.length / k)].slice()), grup = []
  for (let it = 0; it < 8; it++) {
    grup = pusat.map(() => [])
    for (const p of titik) { let bi = 0, bd = 1e9; pusat.forEach((c, i) => { const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2; if (d < bd) { bd = d; bi = i } }); grup[bi].push(p) }
    pusat = grup.map((g, i) => g.length ? [0, 1, 2].map(c => Math.round(g.reduce((s, p) => s + p[c], 0) / g.length)) : pusat[i])
  }
  return pusat.map((c, i) => ({ rgb: c, porsi: grup[i].length / titik.length })).filter(x => x.porsi > 0.015).sort((a, b) => b.porsi - a.porsi)
}
async function salin(t) {
  try { await navigator.clipboard.writeText(t); return true } catch {
    const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select()
    let ok = false; try { ok = document.execCommand('copy') } catch {} ta.remove(); return ok
  }
}

export async function bukaKodeWarna({ foto = [], awal = null, simpan, bolehSimpan = true }) {
  const wrap = document.createElement('div')
  wrap.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px'
  wrap.innerHTML = `<div class="card" style="max-width:760px;width:100%;max-height:94vh;overflow:auto">
    <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start"><div><h3 style="font-size:15px;font-weight:800">🎨 Kode warna dari desain</h3>
      <p style="font-size:12px;color:rgba(3,69,67,.6)">Ketuk bagian desain (badan, lengan, nomor, list…) atau pilih dari saran. Dapat kode <b>HEX, RGB, CMYK</b> untuk bagian desain / print. Paling akurat dari <b>file desain asli</b>, bukan foto baju.</p></div>
      <button class="btn btn-ghost btn-sm" data-x style="border:1.5px solid rgba(3,69,67,.3)">✕ Tutup</button></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">
      ${foto.map((f, i) => `<img src="${esc(f)}" data-f="${i}" style="width:54px;height:54px;object-fit:cover;border-radius:8px;border:2px solid transparent;cursor:pointer">`).join('')}
      <label class="btn btn-ghost btn-sm" style="cursor:pointer">📁 Foto lain<input type="file" accept="image/*" data-file style="display:none"></label>
      <button type="button" class="btn btn-ghost btn-sm" data-tempel>📋 Tempel foto</button></div>
    <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px" data-grid>
      <div><canvas data-cv style="width:100%;border-radius:10px;cursor:crosshair;background:#f1f5f9;touch-action:manipulation"></canvas>
        <div style="font-size:11px;color:rgba(3,69,67,.55);margin:6px 0 2px">Saran warna dari foto (ketuk untuk menambah):</div><div data-saran style="display:flex;gap:6px;flex-wrap:wrap"></div></div>
      <div><div data-warna></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"><button type="button" class="btn btn-ghost btn-sm" data-salinsemua style="border:1.5px solid rgba(3,69,67,.25)">📋 Salin semua kode</button></div>
        <p style="font-size:11px;color:rgba(3,69,67,.5);margin-top:6px">CMYK = konversi umum. Untuk warna penting, cocokkan dengan kartu warna cetak di percetakan.</p></div></div>
    ${bolehSimpan ? `<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button class="btn btn-primary btn-sm" data-simpan>💾 Simpan ke order</button></div>` : ''}</div>`
  document.body.appendChild(wrap)
  if (innerWidth < 700) wrap.querySelector('[data-grid]').style.gridTemplateColumns = '1fr'
  const cv = wrap.querySelector('[data-cv]'), ctx = cv.getContext('2d', { willReadFrequently: true })
  let warna = (awal?.warna || []).map(w => ({ hex: w.hex, nama: w.nama || '' }))
  const tutup = () => wrap.remove()
  wrap.querySelector('[data-x]').onclick = tutup

  async function muatGambar(src) {
    try {
      const blob = src instanceof Blob ? src : await (await fetch(src)).blob()
      const url = URL.createObjectURL(blob), img = new Image()
      await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url })
      const s = Math.min(1, 900 / Math.max(img.width, img.height)); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s)
      ctx.drawImage(img, 0, 0, cv.width, cv.height)
      const kecil = document.createElement('canvas'); kecil.width = 100; kecil.height = Math.round(100 * cv.height / cv.width)
      const kc = kecil.getContext('2d', { willReadFrequently: true }); kc.drawImage(img, 0, 0, kecil.width, kecil.height)
      wrap.querySelector('[data-saran]').innerHTML = warnaUtama(kc, kecil.width, kecil.height).map(x => `<button type="button" data-rgb="${x.rgb.join(',')}" title="${keHex(x.rgb)} · ${Math.round(x.porsi * 100)}% foto" style="width:34px;height:34px;border-radius:8px;border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.2);background:${keHex(x.rgb)};cursor:pointer"></button>`).join('')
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
    const d = ctx.getImageData(Math.max(0, x - 1), Math.max(0, y - 1), 3, 3).data, ch = [[], [], []]
    for (let i = 0; i < d.length; i += 4) { ch[0].push(d[i]); ch[1].push(d[i + 1]); ch[2].push(d[i + 2]) }
    tambah(ch.map(a => a.sort((p, q) => p - q)[Math.floor(a.length / 2)]))
  }
  function tambah(rgb) {
    if (warna.length >= 12) return alert('Maksimal 12 warna')
    const hex = keHex(rgb); if (warna.some(w => w.hex === hex)) return
    warna.push({ hex, nama: '' }); gambar()
  }
  function gambar() {
    wrap.querySelector('[data-warna]').innerHTML = !warna.length ? '<div style="font-size:12px;color:rgba(3,69,67,.5);padding:10px;border:1px dashed rgba(3,69,67,.2);border-radius:8px">Belum ada warna — pilih foto lalu ketuk bagian desain</div>'
      : warna.map((w, i) => { const rgb = dariHex(w.hex) || [0, 0, 0]
          return `<div style="border:1px solid rgba(3,69,67,.12);border-radius:10px;padding:8px;margin-bottom:6px;display:flex;gap:8px;align-items:center">
            <span style="width:38px;height:38px;border-radius:8px;background:${w.hex};box-shadow:0 0 0 1px rgba(0,0,0,.2);flex:0 0 38px"></span>
            <div style="flex:1;min-width:0"><input data-n="${i}" value="${esc(w.nama)}" placeholder="Bagian (mis. badan, nomor)" style="font-size:12px;padding:4px 6px;margin-bottom:3px">
              <div style="font-size:12px;font-family:ui-monospace,monospace;line-height:1.5"><b>${w.hex}</b> · RGB ${rgb.join(', ')}<br>CMYK ${keCmyk(rgb).join(', ')}</div></div>
            <div style="display:flex;flex-direction:column;gap:4px"><button type="button" class="btn btn-ghost btn-sm" data-c="${i}" style="border:1.5px solid rgba(3,69,67,.25);padding:4px 8px">📋</button>
              <button type="button" data-hapus="${i}" style="border:none;background:none;color:#b91c1c;font-size:16px;cursor:pointer">✕</button></div></div>` }).join('')
    wrap.querySelectorAll('[data-n]').forEach(s => s.oninput = () => { warna[+s.dataset.n].nama = s.value })
    wrap.querySelectorAll('[data-c]').forEach(b => b.onclick = async () => { if (await salin(teksWarna(warna[+b.dataset.c]))) { b.textContent = '✅'; setTimeout(() => b.textContent = '📋', 1200) } })
    wrap.querySelectorAll('[data-hapus]').forEach(b => b.onclick = () => { warna.splice(+b.dataset.hapus, 1); gambar() })
  }
  const bs = wrap.querySelector('[data-salinsemua]')
  bs.onclick = async () => { if (!warna.length) return; if (await salin(warna.map(teksWarna).join('\n'))) { bs.textContent = '✅ Tersalin'; setTimeout(() => bs.textContent = '📋 Salin semua kode', 1500) } }
  const sb = wrap.querySelector('[data-simpan]')
  if (sb) sb.onclick = async () => {
    if (!warna.length) return alert('Tambahkan minimal satu warna')
    sb.disabled = true
    try { await simpan({ warna: warna.map(w => ({ hex: w.hex, nama: w.nama.trim() })) }); tutup() } catch (e) { sb.disabled = false; alert('Gagal menyimpan: ' + e.message) }
  }
  gambar()
  if (foto.length) wrap.querySelector('[data-f="0"]').click()
}

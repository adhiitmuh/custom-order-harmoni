// Link chat customer per divisi (+ lokasi) untuk dipasang di Pesan Sambutan / Balasan Cepat WA toko.
// Customer membuka link → isi nama → konsultasi dibuat Worker (/mulai-chat) → masuk Inbox ke penjawab sesuai jalur chat.
// WA tetap manual: toko yang memasang pesan sambutan di aplikasi WA Business, sistem tidak mengirim WA.
export const LINK_CHAT_BASE = 'https://adhiitmuh.github.io/custom-order-harmoni/mulai-chat.html'
export const linkChat = (divisi, lokasiId = '') => `${LINK_CHAT_BASE}?d=${encodeURIComponent(divisi)}${lokasiId ? '&l=' + encodeURIComponent(lokasiId) : ''}`
export const pesanSambutan = (labelDivisi, link) =>
  `Halo Kak, terima kasih sudah menghubungi Harmoni 🙏\nUntuk tanya harga, kirim desain, pesan & cek progres ${labelDivisi}, silakan chat lewat link ini ya Kak (langsung terhubung ke admin kami):\n${link}`
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export async function salinTeks(teks, tombol) {
  try { await navigator.clipboard.writeText(teks) } catch (e) {
    const ta = Object.assign(document.createElement('textarea'), { value: teks }); document.body.appendChild(ta); ta.select()
    try { document.execCommand('copy') } catch (_) { prompt('Salin teks ini:', teks) } ta.remove()
  }
  if (tombol) { const a = tombol.textContent; tombol.textContent = '✅ Tersalin'; setTimeout(() => { tombol.textContent = a }, 1500) }
}
// HTML panel: link + contoh pesan sambutan + tombol salin
export function panelLinkChat({ divisi, labelDivisi, lokasiId = '', penjawab = '' }) {
  const link = linkChat(divisi, lokasiId), pesan = pesanSambutan(labelDivisi, link)
  window.__salinLinkChat = window.__salinLinkChat || salinTeks
  return `<div class="link-chat-panel" style="margin-top:8px;padding:12px;border-radius:10px;background:#f0f7f5;border:1px solid rgba(3,69,67,.12);font-size:12px;line-height:1.5">
    ${penjawab ? `<div style="margin-bottom:6px">💬 Chat dari link ini dibalas oleh <b>${esc(penjawab)}</b></div>` : ''}
    <div style="word-break:break-all;font-family:ui-monospace,monospace;background:#fff;border-radius:8px;padding:8px;border:1px solid rgba(3,69,67,.1)">${esc(link)}</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
      <button type="button" class="btn btn-ghost btn-sm" data-teks="${esc(link)}" onclick="__salinLinkChat(this.dataset.teks,this)">🔗 Salin link</button>
      <button type="button" class="btn btn-ghost btn-sm" data-teks="${esc(pesan)}" onclick="__salinLinkChat(this.dataset.teks,this)">📋 Salin pesan sambutan</button>
      <a class="btn btn-ghost btn-sm" href="${esc(link)}" target="_blank" rel="noopener">👀 Coba buka</a>
    </div>
    <details style="margin-top:8px"><summary style="cursor:pointer;color:rgba(3,69,67,.7)">Cara pasang di WA Business</summary>
      <ol style="margin:6px 0 0 18px">
        <li>Buka aplikasi <b>WhatsApp Business</b> nomor ${esc(labelDivisi)} → ⋮ / Setelan → <b>Alat bisnis</b>.</li>
        <li><b>Pesan sambutan</b> → aktifkan → tempel pesan yang disalin → Simpan. (Bisa juga di <b>Pesan di luar jam kerja</b>.)</li>
        <li>Opsional: <b>Balasan cepat</b> dengan pintasan mis. <code>/chat</code> berisi pesan yang sama, untuk dikirim manual kapan saja.</li>
      </ol>
      <div style="margin-top:6px;white-space:pre-wrap;color:rgba(3,69,67,.75)">${esc(pesan)}</div>
    </details>
  </div>`
}

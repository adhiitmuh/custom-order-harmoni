// Cloudflare Worker — Harmoni WA Bot API + Deadline Reminder (kewajiban: js/kewajiban.js + js/pembayaran-dasar.js, peta rekening bisa banyak)
// Deploy: cd api && npx wrangler deploy
//
// Env vars (set via: npx wrangler secret put <NAME>):
//   FIREBASE_PROJECT_ID          = harmoni-custom-order
//   FIREBASE_SERVICE_ACCOUNT_KEY = {JSON dari Firebase Console → Service Accounts}
//   FONNTE_API_KEY               = {API key dari fonnte.com}
//   OWNER_WA_NUMBER              = 628xxx
//   API_SECRET_KEY               = {random string, sama dengan yang dikonfigurasi di n8n}
//   NOTIFY_KEY                   = {key berbeda, di-embed di chat.html untuk /notify-cs}
//
// Nomor WA per divisi disimpan di Firestore: settings/division_contacts
//   { bordir: "628xxx", jersey: "628yyy", ... }
// Isi via Firebase Console → Firestore → settings → division_contacts

import { hitungKewajiban, pemilikPerDivisi, normNama } from '../js/kewajiban.js'

const VALID_DIVISIONS = [
  'bordir','butik','jersey','jilbab','sablon','konveksi',
  'medali-pin','papan-nama','pin-fiber','sewa-kostum','tailor'
]

const DIVISION_CODES = {
  bordir:'BRD', butik:'BTK', jersey:'JRS', jilbab:'JLB', sablon:'SBL',
  konveksi:'KNV', 'medali-pin':'MPL', 'papan-nama':'PPN', 'pin-fiber':'PFB',
  'sewa-kostum':'SKT', tailor:'TLR'
}

const DIVISION_LABELS = {
  bordir:'Bordir', butik:'Butik', jersey:'Jersey', jilbab:'Jilbab',
  sablon:'Kaos & Sablon', konveksi:'Konveksi', 'medali-pin':'Medali & Pin Logam',
  'papan-nama':'Papan Nama', 'pin-fiber':'Medali & Pin Fiber', 'sewa-kostum':'Sewa Kostum', tailor:'Tailor',
}

const PRODUKSI_UNIT = {
  jersey:'Gaara Apparel', konveksi:'Young Harmonis Konveksi', jilbab:'Young Harmonis Konveksi',
  butik:'Young Harmonis Konveksi', tailor:'Young Harmonis Konveksi', bordir:'Bordir Unit',
  'papan-nama':'Bordir Unit', sablon:'Sablon Unit', 'medali-pin':'Medali & Pin Unit',
  'pin-fiber':'Medali & Pin Unit', 'sewa-kostum':'Sewa Kostum Unit',
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key, Authorization',
}

// ── Bot (WA Agent) constants ──────────────────────────────────────────────────

const GREETING_MSG = `Halo! 👋 Saya asisten virtual Harmoni.

Saya bisa bantu:
1️⃣ Info produk & harga (jersey, bordir, sablon, dll)
2️⃣ Buat order custom
3️⃣ Cek status order

Atau ketik *KONSULTASI* untuk langsung ngobrol dengan tim kami. 😊

Ada yang bisa saya bantu?`

const FAQ_MAP = [
  { keys: ['jam buka','jam operasional','buka jam','buka pukul'], reply: 'Kami buka *Senin–Sabtu, 08.00–17.00 WITA*. 🕗' },
  { keys: ['hari libur','libur hari'], reply: 'Kami libur di hari *Minggu* dan hari besar nasional.' },
  { keys: ['lokasi','alamat','dimana','di mana'], reply: 'Kami berlokasi di *Makassar*. Ketik *KONSULTASI* untuk tanya CS tentang alamat lengkap. 📍' },
  { keys: ['ready stock','readystock','stok ready'], reply: 'Kami fokus di *custom order*. Untuk ready stock bisa langsung ke toko ya. 🛍️' },
  { keys: ['minimum order','min order','minimal order','minimal pesan'], reply: 'Minimum order bervariasi per divisi. Sebutkan divisi yang diminati untuk info lengkap!' },
  { keys: ['lama pengerjaan','berapa lama','estimasi pengerjaan'], reply: 'Estimasi pengerjaan *3–14 hari kerja* tergantung divisi dan jumlah pesanan.' },
  { keys: ['pembayaran','metode bayar','cara bayar'], reply: 'Kami menerima *transfer bank, QRIS, dan tunai* (untuk walk-in). 💳' },
  { keys: ['dp','down payment','uang muka','uang dp'], reply: 'DP minimal *50%* dari total harga untuk memulai produksi.' },
]

const CONSULT_TRIGGERS = [
  'konsultasi','minta cs','minta admin','bicara admin','bicara cs',
  'hubungi cs','hubungi admin','orang asli','manusia','ngobrol langsung',
  'chat langsung','tim harmoni','speak to','talk to',
]

const STATUS_LABEL_ID = {
  'pending': 'Menunggu Konfirmasi',
  'pending-approval': 'Menunggu Approval',
  'in-progress': 'Sedang Dikerjakan',
  'quality-check': 'Quality Check',
  'done': 'Selesai',
  'delivered': 'Sudah Dikirim',
  'cancelled': 'Dibatalkan',
}

const SESSION_IDLE_MS = 12 * 60 * 60 * 1000  // 12 jam reset sesi jika idle
const MAX_HISTORY     = 8

const BOT_SYSTEM_PROMPT = `Kamu adalah asisten CS virtual Harmoni, toko custom order di Makassar, Indonesia.

TUGASMU:
- Jawab pertanyaan soal produk, harga, dan proses order
- Bantu customer kumpulkan info order: nama customer, spesifikasi/desain, jumlah, dan deadline
- Jika semua info sudah lengkap → konfirmasi semua detail ke customer

ATURAN:
- Bahasa Indonesia yang ramah dan singkat (maks 4 kalimat per pesan)
- JANGAN kirim nomor HP, rekening, atau kontak pribadi apapun
- JANGAN sebut merek kompetitor

KAPAN ESKALASI KE CS MANUSIA (set escalate=true):
- Customer minta bicara admin/CS/orang asli secara eksplisit
- Customer bilang bingung/ribet/tidak mengerti setelah 3+ pesan
- Kebutuhan sangat custom yang tidak ada di daftar produk
- Customer komplain atau minta negosiasi harga khusus

FORMAT RESPONS — selalu akhiri dengan tag ini (wajib):
<bot_action>{"action":"reply","escalate":false,"division":""}</bot_action>

Nilai field:
- action: "reply" (balas biasa) | "order_ready" (semua info order sudah lengkap)
- escalate: true jika perlu CS manusia
- division: nama divisi yang dibahas (jersey/bordir/sablon/dll), atau "" jika belum tahu`

export default {
  // ── HTTP handler ────────────────────────────────────────────────────────────
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS })
    }

    const url = new URL(request.url)

    // /price-list-save: simpan daftar harga oleh staf selain Owner. Worker yang menentukan
    // kolom harga mana yang boleh diubah per role (Firestore Rules hanya mengizinkan Owner
    // menulis price_list langsung), lalu menyinkronkan salinan publik.
    if (request.method === 'POST' && url.pathname === '/price-list-save') {
      return handlePriceListSave(request, env)
    }
    // PIN Kepala Cabang dicek di server (hash di pin_kepala, tidak bisa dibaca dari aplikasi)
    if (request.method === 'POST' && url.pathname === '/cek-pin') return handleCekPin(request, env)
    if (request.method === 'POST' && url.pathname === '/set-pin') return handleSetPin(request, env)
    // Nomor pelanggan hanya Owner: admin mengetik nomor → pelangganId (nomor tidak kembali ke aplikasi)
    // Pemilik divisi: hak modal dari lokasi/pemilik lain (rumus sama dengan halaman Owner, js/kewajiban.js)
    if (url.pathname === '/hak-saya' || url.pathname === '/hak-saya/terima') {
      try { return await (url.pathname === '/hak-saya' ? handleHakSaya(request, env, url) : handleHakSayaTerima(request, env)) }
      catch (e) { console.error('[hak-saya]', e); return json({ error: String(e?.message || e).slice(0, 300) }, 500) }
    }
    if (request.method === 'POST' && url.pathname.startsWith('/pelanggan/')) {
      const h = { '/pelanggan/kunci': handlePelangganKunci, '/pelanggan/ubah': handlePelangganUbah, '/pelanggan/migrasi': handlePelangganMigrasi }[url.pathname]
      if (!h) return json({ error: 'Not found' }, 404)
      try { return await h(request, env) }
      catch (e) { console.error('[pelanggan]', e); return json({ error: String(e?.message || e).slice(0, 300) }, 500) }
    }
    // Link chat per divisi/lokasi (dipasang di Pesan Sambutan WA toko): customer memulai konsultasi sendiri
    if (request.method === 'GET' && url.pathname === '/mulai-chat') return handleMulaiChatInfo(url, env)
    if (request.method === 'POST' && url.pathname === '/mulai-chat') return handleMulaiChat(request, env)
    // Arsip WhatsApp (coexistence): Meta mengirim salinan pesan; Worker hanya menyimpan, tidak mengirim WA
    if (url.pathname === '/wa/webhook') {
      if (request.method === 'GET') return waVerifikasi(url, env)
      if (request.method === 'POST') return handleWaWebhook(request, env, ctx)
    }
    if (request.method === 'GET' && url.pathname === '/wa/status') return handleWaStatus(request, env, url)
    if (request.method === 'POST' && url.pathname === '/wa/sambung') return handleWaSambung(request, env)
    if (request.method === 'POST' && url.pathname === '/wa/sinkron') return handleWaSinkron(request, env)
    if (request.method === 'GET' && url.pathname === '/wa/media') return handleWaMedia(request, env, url)
    // Halaman supplier: data pesanan versi bersih (tanpa harga, kontak & nama customer)
    if (request.method === 'GET' && url.pathname === '/supplier-order') return handleSupplierOrder(url, env)

    // /qris-img: ambil gambar QRIS (Firebase Storage / ImgBB) supaya bisa dibagikan
    // sebagai file lewat tombol Bagikan (Storage tidak mengizinkan fetch lintas-domain).
    // Hanya gambar dari sumber yang diizinkan, maks 5 MB.
    // Sistem Produksi YH (konveksi): daftar order Konveksi & kirim progres produksi
    if (request.method === 'GET' && url.pathname === '/yh/orders') return handleYhOrders(request, env)
    if (request.method === 'POST' && url.pathname === '/yh/progress') return handleYhProgress(request, env)
    // Pengamanan data YH: token login YH (custom token) & ambil stok YH dari Custom Order lewat server
    if (request.method === 'POST' && url.pathname === '/yh/token') return handleYhToken(request, env)
    if (request.method === 'POST' && url.pathname === '/yh/ambil-stok') return handleYhAmbilStok(request, env)
    if (request.method === 'GET' && url.pathname === '/yh/stok') return handleYhStokBaca(request, env)
    if (request.method === 'POST' && url.pathname === '/yh/retur') return handleYhRetur(request, env)
    if (request.method === 'POST' && url.pathname === '/yh/batal-ambil') return handleYhBatalAmbil(request, env)
    if (request.method === 'GET' && url.pathname === '/qris-img') {
      return handleQrisImg(url)
    }

    // /notify-cs: pakai NOTIFY_KEY, aman di-embed di halaman publik (chat.html)
    if (request.method === 'POST' && url.pathname === '/notify-cs') {
      return handleNotifyCS(request, env)
    }

    // /notify-customer: notif WA otomatis ke customer (status, progress, chat, manual)
    if (request.method === 'POST' && url.pathname === '/notify-customer') {
      return handleNotifyCustomer(request, env)
    }

    // /incoming-chat: proses di background (ctx.waitUntil) — balas 200 segera
    // agar Fonnte/n8n tidak timeout menunggu Claude API
    if (request.method === 'POST' && url.pathname === '/incoming-chat') {
      const notifyKey = request.headers.get('X-Notify-Key')
      if (notifyKey !== env.NOTIFY_KEY) return json({ error: 'Unauthorized' }, 401)
      const body = await request.json().catch(() => null)
      if (body) ctx.waitUntil(handleIncomingChat(body, env))
      return json({ success: true })
    }

    // /custom-token: tukar ID token Portal dengan custom token project data (role dari Portal)
    if (request.method === 'POST' && url.pathname === '/custom-token') {
      return handleCustomToken(request, env)
    }

    // ── Notifikasi push (FCM) ke HP/komputer staf ──
    if (request.method === 'POST' && url.pathname === '/push-register') return handlePushRegister(request, env)
    if (request.method === 'POST' && url.pathname === '/push-unregister') return handlePushUnregister(request, env)
    if (request.method === 'POST' && url.pathname === '/push-test') return handlePushTest(request, env)
    // /push-chat: dipanggil chat.html (publik) setelah customer kirim pesan. Isi notifikasi dibaca
    // dari Firestore oleh Worker, bukan dari request, jadi tidak bisa dipalsukan.
    // /chat-aktif: halaman staf memberi tahu ada pesan baru di chat ini → dipindai pemantau chat (tanpa data lain)
    if (request.method === 'POST' && url.pathname === '/chat-aktif') {
      const body = await request.json().catch(() => null)
      if (!body?.token || !/^[A-Za-z0-9_-]{6,80}$/.test(body.token)) return json({ error: 'token tidak valid' }, 400)
      ctx.waitUntil(tandaiChatAktif(env, body.token).catch(e => console.error('chat-aktif', e)))
      return json({ success: true })
    }
    if (request.method === 'POST' && url.pathname === '/push-chat') {
      const body = await request.json().catch(() => null)
      if (!body?.token || !/^[A-Za-z0-9_-]{6,80}$/.test(body.token)) return json({ error: 'token tidak valid' }, 400)
      ctx.waitUntil(handlePushChat(body.token, env).catch(e => console.error('push-chat', e)))
      return json({ success: true })
    }

    // /send-chat-reply: dari inbox.html, verifikasi Firebase ID token (tidak perlu API_SECRET_KEY)
    if (request.method === 'POST' && url.pathname === '/send-chat-reply') {
      return handleSendChatReply(request, env)
    }

    // /create-order-from-chat: buat order langsung dari chat inbox
    if (request.method === 'POST' && url.pathname === '/create-order-from-chat') {
      return handleCreateOrderFromChat(request, env)
    }

    // Endpoint lain: wajib API_SECRET_KEY
    const apiKey = request.headers.get('X-API-Key')
    if (apiKey !== env.API_SECRET_KEY) {
      return json({ error: 'Unauthorized' }, 401)
    }

    try {
      const token = await getFirebaseToken(env)

      if (request.method === 'POST' && url.pathname === '/create-order') {
        return handleCreateOrder(request, env, token)
      }
      if (request.method === 'GET' && url.pathname === '/get-order') {
        return handleGetOrder(url, env, token)
      }
      if (request.method === 'GET' && url.pathname === '/knowledge') {
        return handleGetKnowledge(url, env, token)
      }
      if (request.method === 'PATCH' && url.pathname === '/update-status') {
        return handleUpdateStatus(request, env, token)
      }
      if (request.method === 'POST' && url.pathname === '/start-consultation') {
        return handleStartConsultation(request, env, token)
      }
      // Manual trigger untuk test deadline check tanpa tunggu cron
      if (request.method === 'POST' && url.pathname === '/trigger-deadline-check') {
        await runDeadlineCheck(env, token)
        return json({ success: true, message: 'Deadline check selesai' }, 200)
      }
      // Backup endpoints — pakai API_SECRET_KEY yang sama
      if (url.pathname === '/backups' || url.pathname === '/backup' || url.pathname === '/trigger-backup') {
        return handleBackupRequest(request, url, env, token)
      }
      return json({ error: 'Endpoint tidak ditemukan' }, 404)
    } catch (err) {
      console.error(err)
      return json({ error: err.message }, 500)
    }
  },

  // ── Cron handler — jalan setiap hari 08.00 WITA ────────────────────────────
  async scheduled(event, env, ctx) {
    if (event.cron === '*/5 * * * *') {
      ctx.waitUntil(runChatMonitor(env).catch(err => console.error('Chat monitor error:', err)))
      return
    }
    ctx.waitUntil((async () => {
      const token = await getFirebaseToken(env)
      await runDeadlineCheck(env, token).catch(err => console.error('Deadline check error:', err))
      // Backup otomatis setiap Minggu (hari 0 = Sunday UTC)
      if (new Date().getUTCDay() === 0) {
        await runBackup(env, token).catch(err => console.error('Backup error:', err))
      }
    })())
  },
}

// ── Handlers ──────────────────────────────────────────────────────────────────

async function handleCreateOrder(request, env, token) {
  const body = await request.json().catch(() => null)
  if (!body) return json({ error: 'Request body tidak valid (harus JSON)' }, 400)

  const { division, customerName, kontak, dueDate, totalPrice = 0, dp = 0, notes = '', sumberOrder = 'wa_bot', agentSessionId = '' } = body

  if (!division || !VALID_DIVISIONS.includes(division)) {
    return json({ error: `division tidak valid. Pilihan: ${VALID_DIVISIONS.join(', ')}` }, 400)
  }
  if (!customerName?.trim()) return json({ error: 'customerName wajib diisi' }, 400)
  if (!kontak?.trim())       return json({ error: 'kontak wajib diisi' }, 400)
  if (!dueDate)              return json({ error: 'dueDate wajib diisi (format YYYY-MM-DD)' }, 400)

  const projectId = env.FIREBASE_PROJECT_ID
  const orderId   = crypto.randomUUID()
  const chatToken = generateChatToken()
  const now       = new Date().toISOString()
  const today     = new Date(Date.now() + 8 * 3600e3).toISOString().split('T')[0]   // tanggal WITA

  const orderNumber = await generateOrderNumber(projectId, token, division)
  const kontakN = normKontak(kontak)
  const pel = kontakN ? await pelangganDariKontak(projectId, token, kontakN, customerName.trim()) : null

  await firestoreSet(projectId, token, `orders/${orderId}`, {
    orderNumber:          { stringValue: orderNumber },
    division:             { stringValue: division },
    customerName:         { stringValue: customerName.trim() },
    ...(pel ? { pelangganId: { stringValue: pel.id } } : {}),
    kontakSamar:          { stringValue: samarKontak(kontakN) },
    orderDate:            { stringValue: today },
    dueDate:              { stringValue: dueDate },
    status:               { stringValue: 'pending' },
    progressPercentage:   { integerValue: '0' },
    totalPrice:           { doubleValue: Number(totalPrice) },
    depositPaid:          { doubleValue: Number(dp) },
    notes:                { stringValue: notes },
    designFiles:          { arrayValue: { values: [] } },
    chatToken:            { stringValue: chatToken },
    milikDivisi:          { booleanValue: jalurChatW(division, '', await konteksJalur(projectId, token)).ke === 'divisi' },
    sumberOrder:          { stringValue: sumberOrder },
    agentSessionId:       { stringValue: agentSessionId },
    priceApprovalStatus:  { stringValue: 'pending' },
    priceApprovalTier:    { stringValue: 'admin' },
    priceApprovalReason:  { stringValue: 'Order dari bot tanpa rincian item' },
    priceApprovalBy:      { nullValue: null },
    priceApprovalAt:      { nullValue: null },
    createdBy:            { stringValue: 'wa_bot' },
    createdAt:            { timestampValue: now },
    updatedAt:            { timestampValue: now },
  })

  await firestoreSet(projectId, token, `public_order_info/${chatToken}`, {
    orderId:      { stringValue: orderId },
    orderNumber:  { stringValue: orderNumber },
    division:     { stringValue: division },
    customerName: { stringValue: customerName.trim() },
    status:       { stringValue: 'pending' },
    chatToken:    { stringValue: chatToken },
    createdAt:    { timestampValue: now },
  })

  await sendFonnteNotif(env, orderNumber, customerName.trim(), division, totalPrice, dueDate, notes, sumberOrder)

  const chatUrl = `https://adhiitmuh.github.io/custom-order-harmoni/chat.html?t=${chatToken}`

  return json({
    success: true,
    orderNumber,
    orderId,
    chatToken,
    chatUrl,
    message: 'Order berhasil dibuat',
  }, 201)
}

async function handleGetOrder(url, env, token) {
  const orderNumber = url.searchParams.get('order_number')
  if (!orderNumber) return json({ error: 'Parameter order_number diperlukan' }, 400)

  const projectId = env.FIREBASE_PROJECT_ID
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'orders' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'orderNumber' },
              op: 'EQUAL',
              value: { stringValue: orderNumber },
            },
          },
          limit: 1,
        },
      }),
    }
  )

  const data = await res.json()
  if (!data[0]?.document) {
    return json({ error: `Order ${orderNumber} tidak ditemukan` }, 404)
  }

  const f = data[0].document.fields
  return json({
    success: true,
    order: {
      orderNumber:  val(f.orderNumber),
      customerName: val(f.customerName),
      division:     val(f.division),
      status:       val(f.status),
      totalPrice:   val(f.totalPrice),
      depositPaid:  val(f.depositPaid),
      dueDate:      val(f.dueDate),
      progressPercentage: val(f.progressPercentage),
      chatUrl: `https://adhiitmuh.github.io/custom-order-harmoni/chat.html?t=${val(f.chatToken)}`,
    },
  }, 200)
}

async function handleNotifyCS(request, env) {
  // Pakai X-Notify-Key terpisah (lebih aman untuk embed di halaman publik)
  const notifyKey = request.headers.get('X-Notify-Key')
  if (env.NOTIFY_KEY && notifyKey !== env.NOTIFY_KEY) {
    return json({ error: 'Unauthorized' }, 401)
  }

  const body = await request.json().catch(() => null)
  if (!body) return json({ error: 'Invalid JSON' }, 400)

  const { orderNumber, customerName, division, previewText } = body

  // Catatan: increment unreadCustomerChat (badge 💬) kini dilakukan langsung
  // oleh chat.html via Firestore SDK — endpoint ini hanya untuk WA notif.

  // WA ke owner — hanya jika Fonnte sudah dikonfigurasi
  if (env.FONNTE_API_KEY && env.OWNER_WA_NUMBER) {
    const divLabel = DIVISION_LABELS[division] || division || ''
    const msg = [
      `💬 *Pesan baru dari customer!*`,
      ``,
      `Pesanan: *${orderNumber || '-'}*`,
      `Customer: ${customerName || '-'}`,
      divLabel ? `Divisi: ${divLabel}` : '',
      previewText ? `Pesan: _"${previewText}"_` : '',
      ``,
      `🔗 https://adhiitmuh.github.io/custom-order-harmoni/orders.html`,
    ].filter(Boolean).join('\n')
    await fonnteSend(env.FONNTE_API_KEY, env.OWNER_WA_NUMBER, msg).catch(() => {})
  }

  return json({ success: true }, 200)
}

async function handleNotifyCustomer(request, env) {
  const notifyKey = request.headers.get('X-Notify-Key')
  if (env.NOTIFY_KEY && notifyKey !== env.NOTIFY_KEY) {
    return json({ error: 'Unauthorized' }, 401)
  }
  if (!env.FONNTE_API_KEY) {
    return json({ error: 'Fonnte belum dikonfigurasi' }, 503)
  }

  const body = await request.json().catch(() => null)
  if (!body) return json({ error: 'Invalid JSON' }, 400)

  const { orderId, customerContact, customerName, orderNumber, chatToken, type, statusLabel, percentage, lokasiNama } = body
  if (!customerContact || !orderId || !type) {
    return json({ error: 'customerContact, orderId, dan type wajib diisi' }, 400)
  }

  const COOLDOWN_MS = 4 * 60 * 60 * 1000 // 4 jam cooldown untuk tipe 'chat'
  const projectId = env.FIREBASE_PROJECT_ID
  const chatUrl = chatToken
    ? `https://adhiitmuh.github.io/custom-order-harmoni/chat.html?t=${chatToken}`
    : null

  // Cek cooldown untuk tipe 'chat' saja
  if (type === 'chat') {
    const token = await getFirebaseToken(env)
    const orderDoc = await firestoreGet(projectId, token, `orders/${orderId}`)
    const lastNotifAt = orderDoc?.fields?.lastCustomerNotifAt?.timestampValue
    if (lastNotifAt) {
      const elapsed = Date.now() - new Date(lastNotifAt).getTime()
      if (elapsed < COOLDOWN_MS) {
        return json({ success: true, skipped: true, reason: 'cooldown', nextNotifIn: Math.ceil((COOLDOWN_MS - elapsed) / 60000) + ' menit' }, 200)
      }
    }
  }

  // Build pesan WA berdasarkan tipe
  const name   = customerName || 'Pelanggan'
  const no     = orderNumber || ''
  const link   = chatUrl ? `\n\n💬 Buka chat: ${chatUrl}` : ''
  const footer = lokasiNama
    ? `_${lokasiNama} by Harmoni Indonesia_`
    : `_Harmoni Indonesia · Makassar_`

  const messages = {
    status_change: `Halo *${name}* 👋\n\nUpdate pesanan *${no}*:\n\nStatus sekarang: *${statusLabel || ''}*${link}\n\n${footer}`,
    progress:      `Halo *${name}* 👋\n\n📊 Progress pesanan *${no}* sudah *${percentage || 0}%*!\n\nLihat foto update terbaru di chat:${link || ''}\n\n${footer}`,
    chat:          `Halo *${name}* 👋\n\nTim Harmoni sudah membalas pesan Anda di pesanan *${no}*.\n\nBuka chat di sini:${link || ''}\n\n${footer}`,
    manual:        `Halo *${name}* 👋\n\nAda pesan penting dari tim Harmoni untuk pesanan *${no}*.\n\nBuka chat di sini:${link || ''}\n\n${footer}`,
  }

  const msg = messages[type]
  if (!msg) return json({ error: `type tidak valid: ${type}` }, 400)

  const contact = customerContact.replace(/\D/g,'').replace(/^0/,'62')
  await fonnteSend(env.FONNTE_API_KEY, contact, msg).catch(() => {})

  // Update lastCustomerNotifAt di Firestore (untuk cooldown tracking)
  getFirebaseToken(env).then(token => {
    const now = new Date().toISOString()
    return fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/orders/${orderId}?updateMask.fieldPaths=lastCustomerNotifAt`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: { lastCustomerNotifAt: { timestampValue: now } } }),
      }
    )
  }).catch(() => {})

  return json({ success: true, skipped: false }, 200)
}

async function handleGetKnowledge(url, env, token) {
  const division = url.searchParams.get('division')
  if (!division || !VALID_DIVISIONS.includes(division)) {
    return json({ error: `division tidak valid. Pilihan: ${VALID_DIVISIONS.join(', ')}` }, 400)
  }

  const projectId = env.FIREBASE_PROJECT_ID
  const divLabel = DIVISION_LABELS[division] || division
  const fmt = (n) => n ? `Rp ${Number(n).toLocaleString('id-ID')}` : '-'

  // Fetch product knowledge sections + price list in parallel
  const [sectionsRes, priceRes] = await Promise.all([
    fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'product_knowledge' }],
            where: { fieldFilter: { field: { fieldPath: 'division' }, op: 'EQUAL', value: { stringValue: division } } },
            orderBy: [{ field: { fieldPath: 'orderIndex' }, direction: 'ASCENDING' }],
          }
        })
      }
    ),
    fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/price_list/${division}`,
      { headers: { Authorization: `Bearer ${token}` } }
    ),
  ])

  // Parse knowledge sections
  let knowledgeSections = ''
  if (sectionsRes.ok) {
    const docs = await sectionsRes.json()
    const sections = docs
      .filter(d => d.document)
      .map(d => {
        const f = d.document.fields || {}
        return { title: val(f.title) || '', content: val(f.content) || '', orderIndex: Number(val(f.orderIndex)) || 0 }
      })
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .filter(s => s.title && s.content)
    knowledgeSections = sections.map(s => `### ${s.title}\n${s.content}`).join('\n\n')
  }

  // Parse price list (priceModal & priceAdmin tidak dikirim ke agent — internal only)
  let priceLines = ''
  if (priceRes.ok) {
    const priceData = await priceRes.json()
    const items = priceData.fields?.items?.arrayValue?.values || []
    priceLines = items.map(i => {
      const fld = i.mapValue?.fields || {}
      const name = val(fld.name) || ''
      if (!name) return null
      const priceNormal = val(fld.priceNormal)
      const pricePromo  = val(fld.pricePromo)
      const unit        = val(fld.unit) || 'pcs'
      const note        = val(fld.note) || ''
      return `- ${name}: ${fmt(priceNormal)}/${unit}${pricePromo ? ` (promo: ${fmt(pricePromo)})` : ''}${note ? ` — ${note}` : ''}`
    }).filter(Boolean).join('\n')
  }

  if (!knowledgeSections && !priceLines) {
    return json({ error: `Knowledge untuk divisi '${division}' belum tersedia` }, 404)
  }

  const knowledge = [
    `# Knowledge Divisi: ${divLabel}`,
    knowledgeSections,
    priceLines ? `## Harga & Produk\n${priceLines}` : '',
  ].filter(Boolean).join('\n\n')

  return json({ success: true, division, label: divLabel, knowledge }, 200)
}

async function handleUpdateStatus(request, env, token) {
  const body = await request.json().catch(() => null)
  if (!body) return json({ error: 'Request body tidak valid' }, 400)

  const { orderId, status } = body
  const validStatuses = ['pending','in-progress','quality-check','done','delivered','cancelled']

  if (!orderId) return json({ error: 'orderId diperlukan' }, 400)
  if (!validStatuses.includes(status)) {
    return json({ error: `status tidak valid. Pilihan: ${validStatuses.join(', ')}` }, 400)
  }

  const projectId = env.FIREBASE_PROJECT_ID
  const now = new Date().toISOString()

  await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/orders/${orderId}?updateMask.fieldPaths=status&updateMask.fieldPaths=updatedAt`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          status:     { stringValue: status },
          updatedAt:  { timestampValue: now },
        },
      }),
    }
  )

  return json({ success: true, message: `Status order berhasil diubah ke: ${status}` }, 200)
}

// ── Chat Inbox + WA Bot ───────────────────────────────────────────────────────

// Dipanggil via ctx.waitUntil — berjalan di background, tidak ada return yang dipakai
async function handleIncomingChat(body, env) {
  const { waNumber, customerName = 'Customer', message, senderType = 'customer' } = body
  if (!waNumber || !message || senderType !== 'customer') return

  const token     = await getFirebaseToken(env)
  const projectId = env.FIREBASE_PROJECT_ID
  const now       = new Date().toISOString()
  const msgLower  = message.toLowerCase().trim()

  // ── 1. Resolve / buat thread WA ───────────────────────────────────────────
  const waDocPath = `chat_wa_numbers/${waNumber}`
  const waDoc     = await firestoreGet(projectId, token, waDocPath).catch(() => null)
  let threadId, threadToken, isNewThread = false

  if (waDoc?.fields?.threadId?.stringValue) {
    threadId    = waDoc.fields.threadId.stringValue
    threadToken = waDoc.fields.token.stringValue
  } else {
    isNewThread = true
    const counterPath = 'chat_counters/threads'
    const counterDoc  = await firestoreGet(projectId, token, counterPath).catch(() => null)
    const counter     = parseInt(counterDoc?.fields?.counter?.integerValue || '0') + 1
    threadToken = `CUST-${String(counter).padStart(4, '0')}`
    threadId    = crypto.randomUUID()
    await firestoreSet(projectId, token, counterPath, { counter: { integerValue: String(counter) } })
    await firestoreSet(projectId, token, `chat_threads/${threadId}`, {
      token:        { stringValue: threadToken },
      customerName: { stringValue: customerName },
      status:       { stringValue: 'open' },
      orderId:      { nullValue: null },
      orderNumber:  { nullValue: null },
      lastMessage:  { stringValue: message.substring(0, 100) },
      lastMessageAt:{ timestampValue: now },
      hasFlag:      { booleanValue: false },
      unreadCount:  { integerValue: '1' },
      createdAt:    { timestampValue: now },
      updatedAt:    { timestampValue: now },
    })
    await firestoreSet(projectId, token, waDocPath, {
      token:     { stringValue: threadToken },
      threadId:  { stringValue: threadId },
      createdAt: { timestampValue: now },
    })
  }

  // ── 2. Simpan pesan customer ke thread (untuk inbox.html) ─────────────────
  await saveThreadMsg(projectId, token, threadId, 'customer', null, null, message, now)
  if (!isNewThread) {
    const threadDoc = await firestoreGet(projectId, token, `chat_threads/${threadId}`).catch(() => null)
    if (threadDoc?.fields) {
      const unread = parseInt(threadDoc.fields.unreadCount?.integerValue || '0') + 1
      await firestoreSet(projectId, token, `chat_threads/${threadId}`, {
        ...threadDoc.fields,
        lastMessage:   { stringValue: message.substring(0, 100) },
        lastMessageAt: { timestampValue: now },
        unreadCount:   { integerValue: String(unread) },
        updatedAt:     { timestampValue: now },
      })
    }
  }

  // ── 3. Load sesi bot ──────────────────────────────────────────────────────
  const sessionPath = `chat_sessions/${waNumber}`
  const sessionDoc  = await firestoreGet(projectId, token, sessionPath).catch(() => null)
  let history = [], sessionDivision = ''

  const isFirstMsg = !sessionDoc?.fields || (() => {
    const lastActive = sessionDoc.fields.lastActivityAt?.timestampValue
    return !lastActive || (Date.now() - new Date(lastActive).getTime()) > SESSION_IDLE_MS
  })()

  if (!isFirstMsg && sessionDoc?.fields) {
    try { history = JSON.parse(sessionDoc.fields.historyJson?.stringValue || '[]') } catch {}
    sessionDivision = sessionDoc.fields.division?.stringValue || ''
  }

  // ── 4. Greeting untuk percakapan baru / setelah idle ─────────────────────
  if (isFirstMsg) {
    await firestoreSet(projectId, token, sessionPath, {
      customerName:   { stringValue: customerName },
      threadId:       { stringValue: threadId },
      historyJson:    { stringValue: '[]' },
      division:       { stringValue: '' },
      lastActivityAt: { timestampValue: now },
      createdAt:      { timestampValue: now },
    })
    await sendBotReply(projectId, token, threadId, sessionPath, env, GREETING_MSG, '', [], '', now)
    return
  }

  // ── 5. KONSULTASI keyword → langsung sambungkan ke CS ────────────────────
  if (CONSULT_TRIGGERS.some(k => msgLower.includes(k))) {
    await botEscalate(projectId, token, env, waNumber, customerName, threadId, sessionDivision, now)
    return
  }

  // ── 6. FAQ hardcoded (0 token Claude) ────────────────────────────────────
  for (const faq of FAQ_MAP) {
    if (faq.keys.some(k => msgLower.includes(k))) {
      await sendBotReply(projectId, token, threadId, sessionPath, env, faq.reply, sessionDivision, history, message, now)
      return
    }
  }

  // ── 7. Cek status order (nomor format HRM-XXX-YYYY-NNNN) ─────────────────
  const orderMatch = message.match(/HRM-[A-Z]{3}-\d{4}-\d{4}/i)
  if (orderMatch) {
    const orderNumber = orderMatch[0].toUpperCase()
    const results = await firestoreQuery(projectId, token, 'orders',
      [{ field: 'orderNumber', op: 'EQUAL', value: orderNumber }])
    const reply = results.length
      ? (() => {
          const f  = results[0].document.fields
          const st = STATUS_LABEL_ID[f.status?.stringValue] || f.status?.stringValue || '—'
          const pct = f.progressPercentage?.integerValue || '0'
          const due = f.dueDate?.stringValue || '—'
          return `📦 *Status ${orderNumber}*\n\nStatus: *${st}*\nProgress: ${pct}%\nTarget selesai: ${due}\n\nAda yang bisa saya bantu lagi?`
        })()
      : `Nomor order *${orderNumber}* tidak ditemukan. Pastikan nomornya sudah benar ya.`
    await sendBotReply(projectId, token, threadId, sessionPath, env, reply, sessionDivision, history, message, now)
    return
  }

  // ── 8. Claude Haiku — CS agent ────────────────────────────────────────────
  if (!env.CLAUDE_API_KEY) {
    await sendBotReply(projectId, token, threadId, sessionPath, env,
      'Maaf, sistem sedang pemeliharaan. Ketik *KONSULTASI* untuk bicara langsung dengan tim kami. 🙏',
      sessionDivision, history, message, now)
    return
  }

  // Inject knowledge divisi jika sudah terdeteksi di sesi
  let knowledgeBlock = ''
  if (sessionDivision) {
    const kDoc = await firestoreGet(projectId, token, `product_knowledge/${sessionDivision}`).catch(() => null)
    if (kDoc?.fields) {
      const desc  = kDoc.fields.description?.stringValue || ''
      const items = kDoc.fields.items?.arrayValue?.values || []
      const lines = items.map(i => {
        const fd   = i.mapValue?.fields || {}
        const name = val(fd.name) || ''
        const price= val(fd.priceNormal)
        const unit = val(fd.unit) || 'pcs'
        const min  = val(fd.minQty)
        const fmt  = n => n ? `Rp ${Number(n).toLocaleString('id-ID')}` : '-'
        return `- ${name}: ${fmt(price)}/${unit}${min ? `, min ${min} ${unit}` : ''}`
      }).join('\n')
      knowledgeBlock = `\n\nKNOWLEDGE DIVISI ${sessionDivision.toUpperCase()}:\n${desc}${lines ? `\n\nHarga:\n${lines}` : ''}`
    }
  }

  const systemPrompt   = BOT_SYSTEM_PROMPT + knowledgeBlock
  const claudeMessages = [...history.slice(-MAX_HISTORY), { role: 'user', content: message }]
  const rawReply       = await callClaude(claudeMessages, systemPrompt, env.CLAUDE_API_KEY)

  if (!rawReply) {
    await sendBotReply(projectId, token, threadId, sessionPath, env,
      'Maaf, ada gangguan sementara. Ketik *KONSULTASI* untuk bicara langsung dengan tim kami. 🙏',
      sessionDivision, history, message, now)
    return
  }

  // Parse <bot_action> meta tag
  const metaMatch = rawReply.match(/<bot_action>(\{.*?\})<\/bot_action>/s)
  let shouldEscalate = false, newDivision = sessionDivision
  if (metaMatch) {
    try {
      const meta = JSON.parse(metaMatch[1])
      shouldEscalate = meta.escalate === true
      if (meta.division) newDivision = meta.division
    } catch {}
  }
  const visibleReply = rawReply.replace(/<bot_action>.*?<\/bot_action>/gs, '').trim()

  if (shouldEscalate) {
    if (visibleReply) {
      await sendBotReply(projectId, token, threadId, sessionPath, env, visibleReply, newDivision, history, message, now)
    }
    await botEscalate(projectId, token, env, waNumber, customerName, threadId, newDivision, now)
    return
  }

  await sendBotReply(projectId, token, threadId, sessionPath, env, visibleReply, newDivision, history, message, now)
}

// ── Kirim balasan bot & update sesi ──────────────────────────────────────────
async function sendBotReply(projectId, token, threadId, sessionPath, env, reply, division, history, userMsg, now) {
  const waNumber = sessionPath.replace('chat_sessions/', '')
  if (env.FONNTE_API_KEY) {
    await fonnteSend(env.FONNTE_API_KEY, waNumber, reply).catch(() => {})
  }
  await saveThreadMsg(projectId, token, threadId, 'ai', 'Bot Harmoni', null, reply, now)
  const newHistory = userMsg
    ? [...history.slice(-(MAX_HISTORY - 2)), { role: 'user', content: userMsg }, { role: 'assistant', content: reply }]
    : history
  await firestoreSet(projectId, token, sessionPath, {
    historyJson:    { stringValue: JSON.stringify(newHistory) },
    division:       { stringValue: division || '' },
    lastActivityAt: { timestampValue: now },
  }).catch(() => {})
}

// ── Eskalasi ke CS: buat consultation & kirim link customer ──────────────────
async function botEscalate(projectId, token, env, waNumber, customerName, sourceThreadId, division, now) {
  const chatToken = generateChatToken()
  await firestoreSet(projectId, token, `consultations/${chatToken}`, {
    token:          { stringValue: chatToken },
    customerName:   { stringValue: customerName },
    division:       { stringValue: division || '' },
    agentSessionId: { stringValue: sourceThreadId },
    sourceThreadId: { stringValue: sourceThreadId },
    status:         { stringValue: 'open' },
    lastMessage:    { stringValue: '' },
    lastMessageAt:  { timestampValue: now },
    unreadCount:    { integerValue: '0' },
    hasFlag:        { booleanValue: false },
    createdAt:      { timestampValue: now },
    updatedAt:      { timestampValue: now },
  })
  const waDoc = await firestoreGet(projectId, token, `chat_wa_numbers/${waNumber}`).catch(() => null)
  if (waDoc?.fields) {
    await firestoreSet(projectId, token, `chat_wa_numbers/${waNumber}`, {
      ...waDoc.fields,
      consultationToken: { stringValue: chatToken },
    }).catch(() => {})
  }
  const chatUrl = `https://adhiitmuh.github.io/custom-order-harmoni/chat.html?t=${chatToken}`
  const escMsg  = [
    '✅ Saya sambungkan ke tim Harmoni sekarang ya!',
    '',
    'Silakan klik link berikut untuk chat langsung dengan CS kami:',
    chatUrl,
    '',
    '_(Tim kami aktif Senin–Sabtu, 08.00–17.00 WITA)_',
  ].join('\n')
  if (env.FONNTE_API_KEY) {
    await fonnteSend(env.FONNTE_API_KEY, waNumber, escMsg).catch(() => {})
  }
  await saveThreadMsg(projectId, token, sourceThreadId, 'ai', 'Bot Harmoni', null, escMsg, now)
  if (env.FONNTE_API_KEY && env.OWNER_WA_NUMBER) {
    const divLabel = DIVISION_LABELS[division] || division || ''
    const notif = [
      '💬 *Konsultasi Baru dari WA Bot*',
      `Customer: ${customerName}`,
      divLabel ? `Minat: ${divLabel}` : '',
      `Link CS: ${chatUrl}`,
    ].filter(Boolean).join('\n')
    await fonnteSend(env.FONNTE_API_KEY, env.OWNER_WA_NUMBER, notif).catch(() => {})
  }
}

// ── Simpan pesan ke thread ────────────────────────────────────────────────────
async function saveThreadMsg(projectId, token, threadId, senderType, senderName, senderId, content, now) {
  return firestoreSet(projectId, token, `chat_threads/${threadId}/messages/${crypto.randomUUID()}`, {
    senderType: { stringValue: senderType },
    senderName: senderName ? { stringValue: senderName } : { nullValue: null },
    senderId:   senderId   ? { stringValue: senderId }   : { nullValue: null },
    content:    { stringValue: content },
    flagged:    { booleanValue: false },
    flagReason: { nullValue: null },
    createdAt:  { timestampValue: now },
  }).catch(() => {})
}

// ── Claude API ────────────────────────────────────────────────────────────────
async function callClaude(messages, systemPrompt, apiKey, model = 'claude-haiku-4-5-20251001') {
  try {
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model, max_tokens: 600, system: systemPrompt, messages }),
    })
    if (!resp.ok) return null
    const data = await resp.json()
    return data.content?.[0]?.text || null
  } catch {
    return null
  }
}

// Dari inbox.html — admin balas pesan customer
async function handleSendChatReply(request, env) {
  // Verifikasi Firebase ID token dari harmoni-indonesia (auth project)
  const authHeader = request.headers.get('Authorization')
  const idToken = authHeader?.replace('Bearer ', '').trim()
  if (!idToken) return json({ error: 'Authorization required' }, 401)

  const firebaseUser = await verifyFirebaseIdToken(idToken, env)
  if (!firebaseUser) return json({ error: 'Token tidak valid atau sudah expired' }, 401)
  const staff = await getPortalStaff(idToken, firebaseUser)
  if (!staff || !INBOX_ROLES.includes(staff.role)) return json({ error: 'Akun tidak punya akses Chat Inbox' }, 403)

  const body = await request.json().catch(() => null)
  if (!body) return json({ error: 'Invalid body' }, 400)

  const { threadId, message, adminId, adminName } = body
  if (!threadId || !message?.trim()) return json({ error: 'threadId dan message wajib diisi' }, 400)

  const token = await getFirebaseToken(env)
  const projectId = env.FIREBASE_PROJECT_ID
  const now = new Date().toISOString()

  // Validasi thread ada
  const threadDoc = await firestoreGet(projectId, token, `chat_threads/${threadId}`).catch(() => null)
  if (!threadDoc?.fields) return json({ error: 'Thread tidak ditemukan' }, 404)

  const threadToken = threadDoc.fields.token?.stringValue

  // Deteksi red flag
  const flagReason = detectRedFlag(message)

  // Simpan pesan ke Firestore
  const msgId = crypto.randomUUID()
  await firestoreSet(projectId, token, `chat_threads/${threadId}/messages/${msgId}`, {
    senderType:  { stringValue: 'admin' },
    senderName:  { stringValue: adminName || 'Admin' },
    senderId:    { stringValue: adminId || '' },
    content:     { stringValue: message },
    flagged:     { booleanValue: !!flagReason },
    flagReason:  flagReason ? { stringValue: flagReason } : { nullValue: null },
    createdAt:   { timestampValue: now },
  })

  // Update thread metadata
  const updateFields = {
    ...threadDoc.fields,
    lastMessage:   { stringValue: `[Admin] ${message.substring(0, 80)}` },
    lastMessageAt: { timestampValue: now },
    updatedAt:     { timestampValue: now },
  }
  if (flagReason) updateFields.hasFlag = { booleanValue: true }
  await firestoreSet(projectId, token, `chat_threads/${threadId}`, updateFields)

  // Kirim via Fonnte jika WA number tersedia
  if (threadToken && env.FONNTE_API_KEY) {
    const waResult = await firestoreQuery(projectId, token, 'chat_wa_numbers',
      [{ field: 'token', op: 'EQUAL', value: threadToken }])
    if (waResult.length) {
      const waNumber = waResult[0].document.name.split('/').pop()
      await fonnteSend(env.FONNTE_API_KEY, waNumber, message).catch(err => console.error('Fonnte:', err))
    }
  }

  // Notifikasi owner jika ada red flag
  if (flagReason && env.FONNTE_API_KEY && env.OWNER_WA_NUMBER) {
    const alert = [
      `🚩 *PERINGATAN CHAT*`,
      ``,
      `Admin *${adminName || 'unknown'}* mengirim pesan mencurigakan:`,
      `"${message.substring(0, 200)}"`,
      ``,
      `Alasan: ${flagReason}`,
      `Thread: ${threadToken}`,
    ].join('\n')
    await fonnteSend(env.FONNTE_API_KEY, env.OWNER_WA_NUMBER, alert).catch(() => {})
  }

  return json({ success: true, flagged: !!flagReason, flagReason: flagReason || null })
}

// Buat order dari chat inbox — admin isi form, Worker resolve WA asli & buat order
async function handleCreateOrderFromChat(request, env) {
  const authHeader = request.headers.get('Authorization')
  const idToken = authHeader?.replace('Bearer ', '').trim()
  if (!idToken) return json({ error: 'Authorization required' }, 401)

  const firebaseUser = await verifyFirebaseIdToken(idToken, env)
  if (!firebaseUser) return json({ error: 'Token tidak valid' }, 401)
  const staff = await getPortalStaff(idToken, firebaseUser)
  if (!staff || !INBOX_ROLES.includes(staff.role)) return json({ error: 'Akun tidak punya akses Chat Inbox' }, 403)

  const body = await request.json().catch(() => null)
  if (!body) return json({ error: 'Invalid body' }, 400)

  const { threadId, division, totalPrice = 0, dp = 0, dueDate, notes = '' } = body
  if (!threadId)                              return json({ error: 'threadId wajib' }, 400)
  if (!division || !VALID_DIVISIONS.includes(division)) return json({ error: 'division tidak valid' }, 400)
  if (!dueDate)                               return json({ error: 'dueDate wajib (YYYY-MM-DD)' }, 400)

  const token = await getFirebaseToken(env)
  const projectId = env.FIREBASE_PROJECT_ID
  const now = new Date().toISOString()
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().split('T')[0]   // tanggal WITA

  // Ambil data thread
  const threadDoc = await firestoreGet(projectId, token, `chat_threads/${threadId}`).catch(() => null)
  if (!threadDoc?.fields) return json({ error: 'Thread tidak ditemukan' }, 404)

  const threadToken  = threadDoc.fields.token?.stringValue
  const customerName = threadDoc.fields.customerName?.stringValue || 'Customer'

  // Resolve nomor WA asli dari collection terproteksi
  let customerContact = ''
  const waResult = await firestoreQuery(projectId, token, 'chat_wa_numbers',
    [{ field: 'token', op: 'EQUAL', value: threadToken }])
  if (waResult.length) {
    customerContact = waResult[0].document.name.split('/').pop()
  }

  // Generate nomor order & ID-ID
  const orderNumber = await generateOrderNumber(projectId, token, division)
  const orderId     = crypto.randomUUID()
  const chatToken   = generateChatToken()
  const kontakN = normKontak(customerContact)
  const pel = kontakN ? await pelangganDariKontak(projectId, token, kontakN, customerName) : null

  // Buat order (nomor asli hanya di kontak_pelanggan — Owner)
  await firestoreSet(projectId, token, `orders/${orderId}`, {
    orderNumber:         { stringValue: orderNumber },
    division:            { stringValue: division },
    customerName:        { stringValue: customerName },
    ...(pel ? { pelangganId: { stringValue: pel.id } } : {}),
    kontakSamar:         { stringValue: samarKontak(kontakN) },
    orderDate:           { stringValue: today },
    dueDate:             { stringValue: dueDate },
    originalDueDate:     { stringValue: dueDate },
    status:              { stringValue: 'pending-approval' },
    progressPercentage:  { integerValue: '0' },
    totalPrice:          { doubleValue: Number(totalPrice) },
    // DP tidak dicatat dari sini: semua uang masuk wajib lewat "+ Tambah Pembayaran" (foto bukti, riwayat pembayaran)
    depositPaid:         { doubleValue: 0 },
    notes:               { stringValue: Number(dp) > 0 ? `${notes}${notes ? '\n' : ''}[DP disebut di chat: Rp${Number(dp).toLocaleString('id-ID')} — catat lewat + Tambah Pembayaran]` : notes },
    createdBy:           { stringValue: staff.uid || '' },
    createdByName:       { stringValue: staff.nama || '' },
    designFiles:         { arrayValue: { values: [] } },
    chatToken:           { stringValue: chatToken },
    sumberOrder:         { stringValue: 'inbox' },
    agentSessionId:      { stringValue: threadId },
    produksiUnit:        { stringValue: PRODUKSI_UNIT[division] || '' },
    lokasiId:            { stringValue: '' },
    lokasiNama:          { stringValue: '' },
    lokasiTipe:          { stringValue: '' },
    milikDivisi:         { booleanValue: jalurChatW(division, '', await konteksJalur(projectId, token)).ke === 'divisi' },
    // Order dari Inbox belum punya rincian item → harga wajib disetujui Owner sebelum produksi
    priceApprovalStatus: { stringValue: 'pending' },
    priceApprovalTier:   { stringValue: 'admin' },
    priceApprovalReason: { stringValue: 'Order dari Chat Inbox tanpa rincian item — lengkapi item lewat Edit lalu setujui' },
    priceApprovalBy:     { nullValue: null },
    priceApprovalAt:     { nullValue: null },
    chatInboxThreadId:   { stringValue: threadId },
    createdBy:           { stringValue: firebaseUser.localId || 'inbox' },
    createdAt:           { timestampValue: now },
    updatedAt:           { timestampValue: now },
  })

  // Buat public_order_info supaya customer bisa akses chat.html
  await firestoreSet(projectId, token, `public_order_info/${chatToken}`, {
    orderId:      { stringValue: orderId },
    orderNumber:  { stringValue: orderNumber },
    division:     { stringValue: division },
    customerName: { stringValue: customerName },
    status:       { stringValue: 'pending-approval' },
    dueDate:      { stringValue: dueDate },
    totalPrice:   { doubleValue: Number(totalPrice) },
    depositPaid:  { doubleValue: 0 },
    notes:        { stringValue: notes },
    createdAt:    { timestampValue: now },
  })

  // Hubungkan thread ke order
  await firestoreSet(projectId, token, `chat_threads/${threadId}`, {
    ...threadDoc.fields,
    orderId:     { stringValue: orderId },
    orderNumber: { stringValue: orderNumber },
    updatedAt:   { timestampValue: now },
  })

  const chatUrl = `https://adhiitmuh.github.io/custom-order-harmoni/chat.html?t=${chatToken}`

  // Notif WA ke customer
  if (customerContact && env.FONNTE_API_KEY) {
    const divLabel = DIVISION_LABELS[division] || division
    const priceFmt = new Intl.NumberFormat('id-ID', { style:'currency', currency:'IDR', maximumFractionDigits:0 }).format(Number(totalPrice))
    const dpFmt    = Number(dp) > 0
      ? new Intl.NumberFormat('id-ID', { style:'currency', currency:'IDR', maximumFractionDigits:0 }).format(Number(dp))
      : null
    const msg = [
      `✅ *Order Anda Sudah Dibuat!*`,
      ``,
      `No. Order: *${orderNumber}*`,
      `Divisi: ${divLabel}`,
      `Total: ${priceFmt}`,
      dpFmt ? `DP: ${dpFmt}` : '',
      `Target Selesai: ${dueDate}`,
      notes ? `Catatan: ${notes}` : '',
      ``,
      `Pantau status order Anda di:`,
      chatUrl,
    ].filter(Boolean).join('\n')
    await fonnteSend(env.FONNTE_API_KEY, customerContact, msg).catch(() => {})
  }

  // Notif owner
  await sendFonnteNotif(env, orderNumber, customerName, division, Number(totalPrice), dueDate, notes, 'inbox')

  return json({ success: true, orderId, orderNumber, chatToken, chatUrl })
}

// Buat sesi konsultasi pra-order — dipanggil WA Bot Agent via n8n
async function handleStartConsultation(request, env, token) {
  const body = await request.json().catch(() => null)
  if (!body) return json({ error: 'Request body tidak valid (harus JSON)' }, 400)

  const { customerName, division = '', agentSessionId = '', waNumber = '' } = body
  if (!customerName?.trim()) return json({ error: 'customerName wajib diisi' }, 400)

  const projectId  = env.FIREBASE_PROJECT_ID
  const chatToken  = generateChatToken()
  const now        = new Date().toISOString()

  await firestoreSet(projectId, token, `consultations/${chatToken}`, {
    token:          { stringValue: chatToken },
    customerName:   { stringValue: customerName.trim() },
    division:       { stringValue: division },
    agentSessionId: { stringValue: agentSessionId },
    status:         { stringValue: 'open' },
    lastMessage:    { stringValue: '' },
    lastMessageAt:  { timestampValue: now },
    unreadCount:    { integerValue: '0' },
    hasFlag:        { booleanValue: false },
    createdAt:      { timestampValue: now },
    updatedAt:      { timestampValue: now },
  })

  // Simpan WA number terproteksi (CS tidak bisa baca)
  if (waNumber) {
    await firestoreSet(projectId, token, `chat_wa_numbers/${waNumber}`, {
      token:     { stringValue: chatToken },
      createdAt: { timestampValue: now },
    }).catch(() => {})
  }

  const chatUrl = `https://adhiitmuh.github.io/custom-order-harmoni/chat.html?t=${chatToken}`
  return json({ success: true, chatToken, chatUrl })
}

// ── LINK CHAT DIVISI (mulai-chat.html?d=divisi&l=lokasi) ──
// Customer yang chat ke WA toko diarahkan (lewat Pesan Sambutan WA, diatur manual oleh toko) ke link ini.
// Konsultasi dibuat dengan division + lokasiId → jalur balas & notifikasi mengikuti aturan jalur chat.
async function cekLinkChat(d, l, env, token) {
  d = String(d || ''); l = String(l || '')
  // 'umum' = customer belum tahu divisinya → konsultasi tanpa divisi, dibalas CS pusat (jalurChat)
  if (d === 'umum') {
    if (l && !/^[A-Za-z0-9_-]{1,80}$/.test(l)) return { err: 'Link tidak valid' }
    const lk = l ? await firestoreGet(env.FIREBASE_PROJECT_ID, token, `lokasi/${l}`).catch(() => null) : null
    const lok = lk?.fields ? parseFields(lk.fields) : null
    if (l && (!lok || lok.aktif === false)) return { err: 'Lokasi tidak ditemukan atau sedang tidak aktif' }
    return { d: '', l, div: { label: 'Harmoni', icon: '💬' }, lok }
  }
  if (!/^[a-z0-9-]{2,40}$/.test(d)) return { err: 'Link tidak valid' }
  if (l && !/^[A-Za-z0-9_-]{1,80}$/.test(l)) return { err: 'Link tidak valid' }
  const pid = env.FIREBASE_PROJECT_ID
  const [dv, lk] = await Promise.all([firestoreGet(pid, token, `divisions/${d}`).catch(() => null), l ? firestoreGet(pid, token, `lokasi/${l}`).catch(() => null) : null])
  const div = dv?.fields ? parseFields(dv.fields) : null
  if (!div || div.aktif === false) return { err: 'Divisi tidak ditemukan atau sedang tidak aktif' }
  const lok = lk?.fields ? parseFields(lk.fields) : null
  if (l && (!lok || lok.aktif === false)) return { err: 'Lokasi tidak ditemukan atau sedang tidak aktif' }
  return { d, l, div, lok }
}
async function handleMulaiChatInfo(url, env) {
  const token = await getFirebaseToken(env)
  // Tanpa ?d= : daftar divisi aktif untuk pilihan "Mau tanya soal apa?" (link chat umum)
  if (!url.searchParams.get('d')) {
    const semua = await firestoreListAll(env.FIREBASE_PROJECT_ID, token, 'divisions')
    const divisi = Object.entries(semua).filter(([, v]) => v.aktif !== false)
      .sort(([, a], [, b]) => (Number(a.orderIndex) || 99) - (Number(b.orderIndex) || 99))
      .map(([key, v]) => ({ key, label: v.label || key, icon: v.icon || '' }))
    return json({ ok: true, pilih: true, divisi })
  }
  const c = await cekLinkChat(url.searchParams.get('d'), url.searchParams.get('l'), env, token)
  if (c.err) return json({ error: c.err }, 404)
  return json({ ok: true, divisi: { key: c.d || 'umum', label: c.div.label || c.d, icon: c.div.icon || '' }, lokasi: c.lok ? { nama: c.lok.nama || '' } : null })
}
async function handleMulaiChat(request, env) {
  const body = await request.json().catch(() => null)
  if (!body || body.web) return json({ error: 'Data tidak valid' }, 400)   // body.web = isian jebakan bot
  const nama = String(body.nama || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  if (nama.length < 2) return json({ error: 'Nama wajib diisi' }, 400)
  if (/(\+?62|0)8\d{6,}|@|https?:/i.test(nama)) return json({ error: 'Isi nama saja (tanpa nomor/link)' }, 400)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const c = await cekLinkChat(body.d, body.l, env, token)
  if (c.err) return json({ error: c.err }, 404)
  // Batas 5 konsultasi baru per jam per alamat internet (anti-spam)
  const ip = request.headers.get('CF-Connecting-IP') || 'x'
  const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip)))).slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('')
  const jam = new Date().toISOString().slice(0, 13).replace(/\D/g, '')
  const rl = await firestoreGet(pid, token, `rate_mulai_chat/${h}_${jam}`).catch(() => null)
  const n = Number(rl?.fields?.n?.integerValue || 0)
  if (n >= 5) return json({ error: 'Terlalu banyak percobaan. Coba lagi sebentar lagi ya Kak.' }, 429)
  await firestoreSet(pid, token, `rate_mulai_chat/${h}_${jam}`, fsFields({ n: n + 1, at: new Date() })).catch(() => {})
  const chatToken = generateChatToken(), now = new Date().toISOString()
  await firestoreSet(pid, token, `consultations/${chatToken}`, {
    token: { stringValue: chatToken }, customerName: { stringValue: nama }, division: { stringValue: c.d },
    lokasiId: { stringValue: c.l }, lokasiNama: { stringValue: c.lok?.nama || '' }, sumber: { stringValue: 'link-wa' },
    agentSessionId: { stringValue: '' }, status: { stringValue: 'open' }, lastMessage: { stringValue: '' },
    lastMessageAt: { timestampValue: now }, unreadCount: { integerValue: '0' }, hasFlag: { booleanValue: false },
    createdAt: { timestampValue: now }, updatedAt: { timestampValue: now },
  })
  return json({ success: true, chatToken, chatUrl: `https://adhiitmuh.github.io/custom-order-harmoni/chat.html?t=${chatToken}` })
}

function detectRedFlag(content) {
  const t = content
  if (/\b0\d{8,12}\b/.test(t)) return 'Nomor HP terdeteksi'
  if (/\+62\d{7,12}/.test(t)) return 'Nomor HP terdeteksi'
  if (/\b62\d{8,12}\b/.test(t)) return 'Nomor HP terdeteksi'
  if (/wa\s*(pribadi|ku|saya|aku)/i.test(t)) return 'Referensi WA pribadi'
  if (/langsung\s*(aja|saja|ke|hub|chat)/i.test(t)) return 'Ajakan bypass sistem'
  if (/gak\s*usah\s*lewat\s*(toko|sistem|app|aplikasi)/i.test(t)) return 'Ajakan bypass sistem'
  if (/transfer\s*(ke\s*)?(rekening|rek)\s*(saya|aku|ku|pribadi)/i.test(t)) return 'Arahan transfer pribadi'
  if (/chat\s*(di\s*)?(luar|pribadi|personal)/i.test(t)) return 'Ajakan chat di luar sistem'
  if (/inbox\s*(saya|aku|ku)/i.test(t)) return 'Ajakan ke inbox pribadi'
  if (/diskon\s*(khusus|tambahan|ekstra)\s*(?:buat|untuk|bagi)/i.test(t)) return 'Penawaran diskon di luar sistem'
  return null
}

async function verifyFirebaseIdToken(idToken, env) {
  // API key harmoni-indonesia (auth project) — nilai ini publik, aman di Worker
  const apiKey = env.FIREBASE_AUTH_API_KEY || 'AIzaSyA9V5Lw40pDeAWeQKijYCkdvnag8AlEe74'
  const resp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) }
  )
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}))
    console.error('verifyToken HTTP error:', resp.status, JSON.stringify(errBody))
    return null
  }
  const data = await resp.json()
  return data.users?.[0] || null
}

const PORTAL_PROJECT_ID = 'harmoni-indonesia'
const INBOX_ROLES = ['owner', 'manager', 'cs']

// Profil staff dari Portal (users/{uid} di harmoni-indonesia), dibaca memakai ID token
// user itu sendiri sehingga Firestore Rules Portal ikut memverifikasi tokennya.
// Null jika akun belum aktif atau tidak punya akses Custom Order.
async function getPortalStaff(idToken, firebaseUser) {
  const uid = firebaseUser?.localId
  if (!uid) return null
  const doc = await firestoreGet(PORTAL_PROJECT_ID, idToken, `users/${uid}`)
  if (!doc?.fields) return null
  const p = parseFields(doc.fields)
  if (p.aktif !== true) return null
  if (p.role === 'owner') {
    return { uid, role: 'owner', divisi: '', divisions: [], nama: p.nama || '', email: p.email || firebaseUser.email || '' }
  }
  const app = p.apps?.custom_order
  if (!app?.akses) return null
  return {
    uid,
    role: app.role || 'cs',
    divisi: app.divisi || p.divisi || '',
    divisions: Array.isArray(app.divisions) ? app.divisions : [],
    merangkapProduction: app.merangkapProduction === true,
    nama: p.nama || '',
    email: p.email || firebaseUser.email || '',
  }
}

// Custom token untuk project data (harmoni-custom-order): uid = uid Portal, role dari Portal.
// Firestore Rules Custom Order membaca role dari klaim token ini, bukan dari dokumen yang
// bisa ditulis user sendiri.
async function createDataCustomToken(env, staff) {
  const sa = parseServiceAccountKey(env.FIREBASE_SERVICE_ACCOUNT_KEY)
  const now = Math.floor(Date.now() / 1000)
  const b64url = (s) => btoa(unescape(encodeURIComponent(s))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  const header  = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = b64url(JSON.stringify({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now,
    exp: now + 3600,
    uid: staff.uid,
    // divs = divisi produksi (role production / CS merangkap production), rangkap = CS merangkap production
    claims: { staff: true, role: staff.role, divisi: staff.divisi,
              divs: (staff.divisions || []).filter(d => typeof d === 'string').slice(0, 30), rangkap: !!staff.merangkapProduction },
  }))
  const privateKey = await crypto.subtle.importKey(
    'pkcs8', pemToBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']
  )
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${header}.${payload}`))
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${header}.${payload}.${sigB64}`
}

// ── YH Sistem Produksi (project yh-sistem-produksi) ──
// Secret Worker YH_SERVICE_ACCOUNT_KEY = JSON service account project yh-sistem-produksi.
// Selama belum diatur, endpoint menjawab 503 dan aplikasi memakai cara lama (aturan YH masih terbuka).
const YH_PROJECT_ID = 'yh-sistem-produksi'
async function createYhCustomToken(env, staff) {
  const sa = parseServiceAccountKey(env.YH_SERVICE_ACCOUNT_KEY)
  const now = Math.floor(Date.now() / 1000)
  const b64url = (s) => btoa(unescape(encodeURIComponent(s))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  const header  = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = b64url(JSON.stringify({ iss: sa.client_email, sub: sa.client_email,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now, exp: now + 3600, uid: staff.uid, claims: { yh: true, role: staff.role } }))
  const privateKey = await crypto.subtle.importKey('pkcs8', pemToBuffer(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${header}.${payload}`))
  return `${header}.${payload}.${btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')}`
}
async function handleYhToken(request, env) {
  const { staff, err } = await authYh(request, env, true); if (err) return err
  if (!env.YH_SERVICE_ACCOUNT_KEY) return json({ error: 'YH_SERVICE_ACCOUNT_KEY belum diatur', belumDiatur: true }, 503)
  return json({ token: await createYhCustomToken(env, staff), role: staff.role })
}
// Stok barang jadi YH + daftar item YH untuk staf Custom Order (hanya baca)
async function handleYhStokBaca(request, env) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return json({ error: 'Authorization required' }, 401)
  const fu = await verifyFirebaseIdToken(idToken, env); if (!fu) return json({ error: 'Sesi login habis' }, 401)
  if (!await getPortalStaff(idToken, fu)) return json({ error: 'Tidak punya akses' }, 403)
  if (!env.YH_SERVICE_ACCOUNT_KEY) return json({ error: 'YH_SERVICE_ACCOUNT_KEY belum diatur', belumDiatur: true }, 503)
  const token = await getFirebaseToken(env, env.YH_SERVICE_ACCOUNT_KEY)
  const [st, se, sk] = await Promise.all([firestoreGet(YH_PROJECT_ID, token, 'config/stok'), firestoreGet(YH_PROJECT_ID, token, 'config/settings'), firestoreGet(YH_PROJECT_ID, token, 'config/stok_kain')])
  const items = (parseFields(se?.fields || {}).items || []).map(i => i?.nama).filter(Boolean)
  return json({ stok: parseFields(st?.fields || {}), items, kain: parseFields(sk?.fields || {}) })
}
// Retur barang dari Custom Order → antrean "Retur, belum QC" di YH (config/stok_retur) + dokumen retur untuk QC Admin YH
async function handleYhRetur(request, env) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return json({ error: 'Authorization required' }, 401)
  const fu = await verifyFirebaseIdToken(idToken, env); if (!fu) return json({ error: 'Sesi login habis' }, 401)
  const staff = await getPortalStaff(idToken, fu)
  if (!staff || !['owner', 'cs', 'manager'].includes(staff.role)) return json({ error: 'Tidak punya akses' }, 403)
  if (!env.YH_SERVICE_ACCOUNT_KEY) return json({ error: 'YH_SERVICE_ACCOUNT_KEY belum diatur', belumDiatur: true }, 503)
  let b; try { b = await request.json() } catch { return json({ error: 'Data tidak valid' }, 400) }
  const items = (b.items || []).map(i => ({ nama: String(i.nama || '').slice(0, 100), ukuran: String(i.ukuran || '').slice(0, 20), pcs: Math.floor(+i.pcs || 0) })).filter(i => i.nama && i.pcs > 0 && i.pcs <= 10000)
  if (!items.length || items.length > 20) return json({ error: 'Data tidak valid' }, 400)
  const token = await getFirebaseToken(env, env.YH_SERVICE_ACCOUNT_KEY)
  const DOCS = `projects/${YH_PROJECT_ID}/databases/(default)/documents`
  const str = v => ({ stringValue: String(v ?? '').slice(0, 300) }), now = new Date().toISOString()
  const fp = k => '`' + k.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`'
  const id = 'rt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const writes = [
    { transform: { document: `${DOCS}/config/stok_retur`, fieldTransforms: items.map(i => ({ fieldPath: fp(i.nama + '||' + i.ukuran), increment: { integerValue: String(i.pcs) } })) } },
    { update: { name: `${DOCS}/retur/${id}`, fields: { tanggal: str(now.slice(0, 10)), order: str(b.order), customer: str(b.customer), jenis: str(b.jenis), penyebab: str(b.penyebab), penyebabLabel: str(b.penyebabLabel),
      alasan: str(b.alasan), status: str('belum_qc'), sumber: str('custom-order'), oleh: str(staff.nama || ''), createdAt: { timestampValue: now },
      items: { arrayValue: { values: items.map(i => ({ mapValue: { fields: { nama: str(i.nama), ukuran: str(i.ukuran), pcs: { integerValue: String(i.pcs) } } } })) } } } }, currentDocument: { exists: false } },
  ]
  const r = await fetch(`https://firestore.googleapis.com/v1/${DOCS}:commit`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes }) })
  if (!r.ok) return json({ error: 'Gagal mencatat retur di YH (' + r.status + ')' }, 502)
  return json({ ok: true, id })
}
// Ambil dari stok barang jadi YH untuk order Custom Order: cek stok, kurangi, catat Stok Keluar YH (atomik)
async function handleYhAmbilStok(request, env) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return json({ error: 'Authorization required' }, 401)
  const fu = await verifyFirebaseIdToken(idToken, env); if (!fu) return json({ error: 'Sesi login habis — muat ulang halaman' }, 401)
  const staff = await getPortalStaff(idToken, fu)
  if (!staff || !['owner', 'cs', 'manager'].includes(staff.role)) return json({ error: 'Tidak punya akses' }, 403)
  if (!env.YH_SERVICE_ACCOUNT_KEY) return json({ error: 'YH_SERVICE_ACCOUNT_KEY belum diatur', belumDiatur: true }, 503)
  let b; try { b = await request.json() } catch { return json({ error: 'Data tidak valid' }, 400) }
  const pcs = Math.floor(+b.pcs || 0), kunci = String(b.kunciAsli || '')
  if (pcs < 1 || pcs > 10000 || !kunci.includes('||') || kunci.length > 200) return json({ error: 'Data tidak valid' }, 400)
  const token = await getFirebaseToken(env, env.YH_SERVICE_ACCOUNT_KEY)
  const DOCS = `projects/${YH_PROJECT_ID}/databases/(default)/documents`
  const now = new Date().toISOString(), tgl = now.slice(0, 10)
  // Nomor Stok Keluar dari Custom Order dibuat tetap per (order, baris, jumlah sudah diambil) → permintaan dobel ditolak (exists:false)
  const idKeluar = /^co_[a-z0-9]{6,40}$/.test(String(b.idKeluar || '')) ? String(b.idKeluar) : 'co_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const str = v => ({ stringValue: String(v ?? '') })
  const fp = '`' + kunci.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`'
  const keluarBaru = { update: { name: `${DOCS}/keluar/${idKeluar}`, fields: {
      tujuan: str('Custom Order' + (b.customer ? ' — ' + String(b.customer).slice(0, 80) : '')), order: str(String(b.orderNumber || '').slice(0, 40)), tanggal: str(tgl),
      ket: str(`Diambil dari Custom Order oleh ${staff.name || staff.nama || '-'}`), fotos: { arrayValue: {} },
      items: { arrayValue: { values: [{ mapValue: { fields: { nama: str(b.namaYH), ukuran: str(b.ukuran), pcs: { integerValue: String(pcs) } } } }] } },
      totalPcs: { integerValue: String(pcs) }, sumber: str('custom-order'), createdByNama: str(staff.name || staff.nama || ''), createdAt: { timestampValue: now } } },
      currentDocument: { exists: false } }
  // Cek stok + potong dalam satu commit dengan syarat dokumen stok belum berubah sejak dibaca (updateTime).
  // Ada yang menyimpan di sela-sela → ulangi baca. Dua pengambilan bersamaan tidak bisa membuat stok minus.
  for (let coba = 0; coba < 4; coba++) {
    const cur = await firestoreGet(YH_PROJECT_ID, token, 'config/stok')
    const ada = +(parseFields(cur?.fields || {})[kunci] || 0)
    if (ada < pcs) return json({ error: `Stok YH hanya ${ada} pcs` }, 409)
    const writes = [
      { transform: { document: `${DOCS}/config/stok`, fieldTransforms: [{ fieldPath: fp, increment: { integerValue: String(-pcs) } }] }, ...(cur?.updateTime ? { currentDocument: { updateTime: cur.updateTime } } : {}) },
      keluarBaru,
    ]
    const r = await fetch(`https://firestore.googleapis.com/v1/${DOCS}:commit`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes }) })
    if (r.ok) return json({ ok: true, idKeluar, tgl })
    const t = await r.text().catch(() => '')
    if (r.status === 409 || /ALREADY_EXISTS/.test(t)) return json({ error: 'Pengambilan ini sudah tercatat — dobel dicegah', dobel: true }, 409)
    if (/FAILED_PRECONDITION/.test(t)) {
      // updateTime berubah (orang lain menyimpan) ATAU Stok Keluar ini sudah ada → cek yang kedua
      const sudah = await firestoreGet(YH_PROJECT_ID, token, `keluar/${idKeluar}`)
      if (sudah?.fields) return json({ error: 'Pengambilan ini sudah tercatat — dobel dicegah', dobel: true }, 409)
      await new Promise(z => setTimeout(z, 150 + Math.random() * 250)); continue
    }
    return json({ error: 'Gagal mencatat di YH (' + r.status + ')' }, 502)
  }
  return json({ error: 'Stok YH sedang sibuk diubah — coba lagi' }, 429)
}

// Batalkan pengambilan stok YH yang salah (Owner): hapus Stok Keluar co_… + kembalikan stok, atomik
async function handleYhBatalAmbil(request, env) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return json({ error: 'Authorization required' }, 401)
  const fu = await verifyFirebaseIdToken(idToken, env); if (!fu) return json({ error: 'Sesi login habis — muat ulang halaman' }, 401)
  const staff = await getPortalStaff(idToken, fu)
  if (!staff || staff.role !== 'owner') return json({ error: 'Hanya Owner yang bisa membatalkan pengambilan stok' }, 403)
  if (!env.YH_SERVICE_ACCOUNT_KEY) return json({ error: 'YH_SERVICE_ACCOUNT_KEY belum diatur', belumDiatur: true }, 503)
  let b; try { b = await request.json() } catch { return json({ error: 'Data tidak valid' }, 400) }
  const id = String(b.idKeluar || ''), pcs = Math.floor(+b.pcs || 0), kunci = String(b.kunciAsli || '')
  if (!/^co_[a-z0-9]{4,40}$/.test(id) || pcs < 1 || !kunci.includes('||') || kunci.length > 200) return json({ error: 'Data tidak valid' }, 400)
  const token = await getFirebaseToken(env, env.YH_SERVICE_ACCOUNT_KEY)
  const DOCS = `projects/${YH_PROJECT_ID}/databases/(default)/documents`
  const k = await firestoreGet(YH_PROJECT_ID, token, `keluar/${id}`)
  if (!k?.fields) return json({ error: 'Catatan Stok Keluar tidak ditemukan (mungkin sudah dibatalkan)' }, 404)
  const f = parseFields(k.fields)
  if (f.sumber !== 'custom-order' || +f.totalPcs !== pcs) return json({ error: 'Catatan Stok Keluar tidak cocok' }, 409)
  const fp = '`' + kunci.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`'
  const writes = [
    { transform: { document: `${DOCS}/config/stok`, fieldTransforms: [{ fieldPath: fp, increment: { integerValue: String(pcs) } }] } },
    { delete: `${DOCS}/keluar/${id}`, currentDocument: { exists: true } },
  ]
  const r = await fetch(`https://firestore.googleapis.com/v1/${DOCS}:commit`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes }) })
  if (!r.ok) return json({ error: 'Gagal membatalkan di YH (' + r.status + ')' }, 502)
  return json({ ok: true })
}

async function handleCustomToken(request, env) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return json({ error: 'Authorization required' }, 401)
  const firebaseUser = await verifyFirebaseIdToken(idToken, env)
  if (!firebaseUser) return json({ error: 'Token tidak valid atau sudah expired' }, 401)
  const staff = await getPortalStaff(idToken, firebaseUser)
  if (!staff) return json({ error: 'Akun belum aktif atau tidak punya akses Custom Order' }, 403)
  const token = await createDataCustomToken(env, staff)
  return json({ token, role: staff.role })
}

async function firestoreGet(projectId, token, docPath) {
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}`,
    { headers: { Authorization: `Bearer ${token}` } }
  )
  if (!res.ok) return null
  return res.json()
}

async function firestoreQuery(projectId, token, collectionId, filters) {
  const where = filters.length === 1 ? {
    fieldFilter: { field: { fieldPath: filters[0].field }, op: filters[0].op, value: { stringValue: filters[0].value } }
  } : {
    compositeFilter: { op: 'AND', filters: filters.map(f => ({
      fieldFilter: { field: { fieldPath: f.field }, op: f.op, value: { stringValue: f.value } }
    }))}
  }
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`,
    { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ structuredQuery: { from: [{ collectionId }], where } }) }
  )
  if (!res.ok) return []
  const data = await res.json()
  return data.filter(r => r.document)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// Nomor order: counter per divisi per TAHUN (order_counters/{divisi}_{tahun}), ditulis dengan precondition
// (updateTime / belum ada) supaya dua order bersamaan tidak mendapat nomor sama. Tahun 2026 melanjutkan counter lama.
async function generateOrderNumber(projectId, token, division) {
  const code = DIVISION_CODES[division] || 'ORD'
  const year = Number(new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 4))   // tahun WITA
  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`
  const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  for (let coba = 0; coba < 8; coba++) {
    const r = await fetch(`${base}/order_counters/${division}_${year}`, { headers: h })
    let current = 0, pre
    if (r.ok) { const d = await r.json(); current = Number(d.fields?.counter?.integerValue || 0); pre = { updateTime: d.updateTime } }
    else {
      if (year === 2026) { const l = await fetch(`${base}/order_counters/${division}`, { headers: h }); if (l.ok) current = Number((await l.json()).fields?.counter?.integerValue || 0) }
      pre = { exists: false }
    }
    const next = current + 1
    const res = await fetch(`${base}:commit`, { method: 'POST', headers: h, body: JSON.stringify({ writes: [{
      update: { name: `projects/${projectId}/databases/(default)/documents/order_counters/${division}_${year}`, fields: { counter: { integerValue: String(next) }, year: { integerValue: String(year) } } },
      currentDocument: pre }] }) })
    if (res.ok) return `HRM-${code}-${year}-${String(next).padStart(4, '0')}`
    await new Promise(ok => setTimeout(ok, 80 + Math.random() * 200))
  }
  throw new Error('Nomor order sedang dipakai bersamaan — coba lagi')
}

async function sha256Hex(teks) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(teks))
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('')
}
async function staffDariRequest(request, env) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return null
  const firebaseUser = await verifyFirebaseIdToken(idToken, env)
  if (!firebaseUser) return null
  return getPortalStaff(idToken, firebaseUser)
}
async function handleCekPin(request, env) {
  const staff = await staffDariRequest(request, env)
  if (!staff) return json({ error: 'Sesi login habis — muat ulang halaman' }, 401)
  const body = await request.json().catch(() => null)
  const managerId = String(body?.managerId || ''), pin = String(body?.pin || '').trim()
  if (!managerId || !pin || !/^[\w-]{1,128}$/.test(managerId)) return json({ error: 'Data tidak lengkap' }, 400)
  const projectId = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const [pk, u] = await Promise.all([firestoreGet(projectId, token, `pin_kepala/${managerId}`).catch(() => null), firestoreGet(projectId, token, `users/${managerId}`).catch(() => null)])
  const user = u?.fields ? parseFields(u.fields) : {}
  const hash = pk?.fields?.hash?.stringValue
  let cocok = false
  if (hash) cocok = (await sha256Hex(`${managerId}:${pin}`)) === hash
  else if (user.pin) cocok = String(user.pin) === pin          // PIN lama (belum dipindah) — tetap dicek di server
  else return json({ error: 'PIN Kepala Cabang ini belum diatur Owner' }, 404)
  if (!cocok) return json({ error: 'PIN salah' }, 403)
  return json({ ok: true, manager: { id: managerId, name: user.name || pk?.fields?.nama?.stringValue || '' } })
}
async function handleSetPin(request, env) {
  const staff = await staffDariRequest(request, env)
  if (!staff || staff.role !== 'owner') return json({ error: 'Khusus Owner' }, 403)
  const body = await request.json().catch(() => null)
  const managerId = String(body?.managerId || ''), pin = String(body?.pin || '').trim(), nama = String(body?.nama || '').slice(0, 80)
  if (!/^[\w-]{1,128}$/.test(managerId) || !/^\d{4,8}$/.test(pin)) return json({ error: 'PIN harus 4–8 angka' }, 400)
  const projectId = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  await firestoreSet(projectId, token, `pin_kepala/${managerId}`, { hash: { stringValue: await sha256Hex(`${managerId}:${pin}`) }, nama: { stringValue: nama }, diubah: { timestampValue: new Date().toISOString() } })
  // Hapus PIN lama yang tersimpan terbuka di users/{id}
  await fetch(`https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/users/${managerId}?updateMask.fieldPaths=pin`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: {} }) }).catch(() => {})
  return json({ ok: true })
}
// ── Nomor pelanggan hanya Owner ──
// Nomor asli di `kontak_pelanggan/{pelangganId}` (rules: baca Owner saja, tulis hanya Worker).
// Order menyimpan `pelangganId` (acak, tidak bisa ditebak) + `kontakSamar` (0812••••890).
// Indeks nomor → pelangganId di `pelanggan_idx/{sha256(nomor)}` (tanpa rules = tertutup untuk aplikasi).
function normKontak(raw) {
  const s = String(raw || '').trim()
  if (s.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s.toLowerCase() : ''
  let d = s.replace(/\D/g, '')
  if (d.startsWith('0')) d = '62' + d.slice(1)
  else if (d.startsWith('8')) d = '62' + d
  return d.length >= 10 && d.length <= 15 ? d : ''
}
function samarKontak(k) {
  if (!k) return ''
  if (k.includes('@')) { const [a, b] = k.split('@'); return a.slice(0, 2) + '•••@' + b }
  const lokal = k.startsWith('62') ? '0' + k.slice(2) : k
  return lokal.slice(0, 4) + '••••' + lokal.slice(-3)
}
async function pelangganDariKontak(pid, token, kontak, nama = '') {
  const idx = `pelanggan_idx/${await sha256Hex('pelanggan:' + kontak)}`
  const ada = await firestoreGet(pid, token, idx).catch(() => null)
  if (ada?.fields?.pelangganId?.stringValue) return { id: ada.fields.pelangganId.stringValue, baru: false }
  const id = 'p' + crypto.randomUUID().replace(/-/g, '').slice(0, 19)
  const now = new Date()
  // Precondition "belum ada": dua order bersamaan untuk nomor yang sama tetap mendapat satu pelangganId
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents:commit`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes: [
      { update: { name: waDocName(pid, idx), fields: fsFields({ pelangganId: id, at: now }) }, currentDocument: { exists: false } },
      { update: { name: waDocName(pid, `kontak_pelanggan/${id}`), fields: fsFields({ kontak, nama: String(nama || '').slice(0, 120), samar: samarKontak(kontak), at: now }) } },
    ] }),
  })
  if (r.ok) return { id, baru: true }
  const lagi = await firestoreGet(pid, token, idx).catch(() => null)
  if (lagi?.fields?.pelangganId?.stringValue) return { id: lagi.fields.pelangganId.stringValue, baru: false }
  throw new Error('Gagal menyimpan nomor pelanggan')
}
// Admin mengetik nomor (order baru) → pelangganId (nomor asli tidak kembali ke aplikasi).
// buat:false = hanya cek customer lama (saat mengetik); buat:true = saat order disimpan.
async function handlePelangganKunci(request, env) {
  const staff = await staffDariRequest(request, env)
  if (!staff || !['owner', 'manager', 'cs'].includes(staff.role)) return json({ error: 'Sesi login habis — muat ulang halaman' }, 401)
  const body = await request.json().catch(() => null)
  const kontak = normKontak(body?.kontak)
  if (!kontak) return json({ error: 'Nomor WA tidak valid — cek lagi (minimal 10 angka, atau email)' }, 400)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  if (body?.buat !== true) {
    const ada = await firestoreGet(pid, token, `pelanggan_idx/${await sha256Hex('pelanggan:' + kontak)}`).catch(() => null)
    return json({ ok: true, pelangganId: ada?.fields?.pelangganId?.stringValue || null, samar: samarKontak(kontak) })
  }
  const { id } = await pelangganDariKontak(pid, token, kontak, body?.nama)
  return json({ ok: true, pelangganId: id, samar: samarKontak(kontak) })
}
// Owner mengganti nomor di satu order
async function handlePelangganUbah(request, env) {
  const staff = await staffDariRequest(request, env)
  if (!staff || staff.role !== 'owner') return json({ error: 'Khusus Owner' }, 403)
  const body = await request.json().catch(() => null)
  const orderId = String(body?.orderId || '')
  if (!/^[\w-]{1,128}$/.test(orderId)) return json({ error: 'Order tidak valid' }, 400)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const kontak = normKontak(body?.kontak)
  if (String(body?.kontak || '').trim() && !kontak) return json({ error: 'Nomor WA tidak valid' }, 400)
  const p = kontak ? await pelangganDariKontak(pid, token, kontak, body?.nama) : null
  await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/orders/${orderId}?updateMask.fieldPaths=pelangganId&updateMask.fieldPaths=kontakSamar&updateMask.fieldPaths=customerContact&currentDocument.exists=true`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: fsFields(p ? { pelangganId: p.id, kontakSamar: samarKontak(kontak) } : { pelangganId: null, kontakSamar: '' }) }),
  }).then(async r => { if (!r.ok) throw new Error((await r.text()).slice(0, 200)) })
  return json({ ok: true, pelangganId: p?.id || null, samar: samarKontak(kontak) })
}
// Sekali jalan (tombol Owner di Pengaturan): pindahkan orders.customerContact → kontak_pelanggan,
// dan catatan Order Ulang `customer_followup/{nomor}` → `customer_followup/{pelangganId}`
async function handlePelangganMigrasi(request, env) {
  const staff = await staffDariRequest(request, env)
  if (!staff || staff.role !== 'owner') return json({ error: 'Khusus Owner' }, 403)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const [orders, fu, idx] = await Promise.all([firestoreListAll(pid, token, 'orders'), firestoreListAll(pid, token, 'customer_followup'), firestoreListAll(pid, token, 'pelanggan_idx')])
  const cache = new Map(), writes = []
  let baru = 0
  // Nomor yang sudah punya pelangganId dibaca dari indeks (tanpa request tambahan); nomor baru dibuat satu per satu
  const idUntuk = async (kontak, nama) => {
    if (cache.has(kontak)) return cache.get(kontak)
    const ada = idx[await sha256Hex('pelanggan:' + kontak)]?.pelangganId
    if (!ada) baru++
    cache.set(kontak, ada || (await pelangganDariKontak(pid, token, kontak, nama)).id)
    return cache.get(kontak)
  }
  // Dikerjakan per potongan (batas subrequest Worker); aplikasi memanggil ulang sampai selesai
  let pindah = 0, kosong = 0, tidakValid = 0, selesai = true
  for (const [id, o] of Object.entries(orders)) {
    if (!('customerContact' in o)) continue
    if (baru >= 20 || writes.length >= 400) { selesai = false; break }
    const kontak = normKontak(o.customerContact)
    if (!kontak) { String(o.customerContact || '').trim() ? tidakValid++ : kosong++ }
    const pel = kontak ? await idUntuk(kontak, o.customerName) : null
    // Nomor tidak valid tetap disimpan utuh untuk Owner (catatan), tidak dibuang
    const sisa = !kontak && String(o.customerContact || '').trim() ? { kontakTidakValid: String(o.customerContact).trim() } : {}
    if (Object.keys(sisa).length) writes.push({ update: { name: waDocName(pid, `kontak_order_lama/${id}`), fields: fsFields({ ...sisa, nama: o.customerName || '', at: new Date() }) } })
    writes.push({
      update: { name: waDocName(pid, `orders/${id}`), fields: fsFields(pel ? { pelangganId: pel, kontakSamar: samarKontak(kontak) } : { kontakSamar: '' }) },
      updateMask: { fieldPaths: pel ? ['pelangganId', 'kontakSamar', 'customerContact'] : ['kontakSamar', 'customerContact'] },
      currentDocument: { exists: true },
    })
    if (pel) pindah++
  }
  let fuPindah = 0
  if (selesai) for (const [k, d] of Object.entries(fu)) {
    if (!/^\d+$/.test(k)) continue
    const kontak = normKontak(k)
    if (!kontak) continue
    if (baru >= 20) { selesai = false; break }
    const pel = await idUntuk(kontak, '')
    const isi = Object.fromEntries(Object.entries(d).map(([f, v]) => [f, v?.__type === 'timestamp' ? new Date(v.value) : v]))
    writes.push({ update: { name: waDocName(pid, `customer_followup/${pel}`), fields: fsFields(isi) } })
    writes.push({ delete: waDocName(pid, `customer_followup/${k}`) })
    fuPindah++
  }
  await firestoreCommit(pid, token, writes)
  return json({ ok: true, selesai, orderDipindah: pindah, orderTanpaNomor: kosong, nomorTidakValid: tidakValid, pelanggan: cache.size, followUpDipindah: fuPindah })
}

// ── Hak Saya (pemilik divisi) ──
// Nama pemilik divisi yang login = pemilik[divisi] untuk divisi-divisinya (settings/pemilik_divisi)
async function konteksHak(staff, pid, token) {
  const [info, simp, lokasiAll] = await Promise.all([
    firestoreGet(pid, token, 'settings/payment_info').then(d => d?.fields ? parseFields(d.fields) : {}),
    firestoreGet(pid, token, 'settings/pemilik_divisi').then(d => d?.fields ? parseFields(d.fields) : {}),
    firestoreListAll(pid, token, 'lokasi'),
  ])
  const divisions = [...new Set([...VALID_DIVISIONS, ...Object.keys(simp)])]
  const pemilik = pemilikPerDivisi(divisions, info, simp)
  const divSaya = (staff.divisions || []).length ? staff.divisions : (staff.divisi ? [staff.divisi] : [])
  const namaSaya = new Set(divSaya.map(d => normNama(pemilik[d])).filter(Boolean))
  const lokasi = Object.fromEntries(Object.entries(lokasiAll).map(([id, l]) => [id, { id, ...l }]))
  return { info, pemilik, lokasi, divSaya, namaSaya }
}
const tsIso = v => v?.__type === 'timestamp' ? v.value : v
async function handleHakSaya(request, env, url) {
  const staff = await staffDariRequest(request, env)
  if (!staff || staff.role !== 'divisi') return json({ error: 'Khusus Pemilik Divisi' }, 403)
  const bln = String(url.searchParams.get('bulan') || '')
  if (!/^\d{4}-\d{2}$/.test(bln)) return json({ error: 'Bulan tidak valid' }, 400)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const k = await konteksHak(staff, pid, token)
  if (!k.namaSaya.size) return json({ error: 'Nama pemilik untuk divisi Anda belum diatur Owner' }, 404)
  const [ordersAll, bayarAll, setoranAll] = await Promise.all([firestoreListAll(pid, token, 'orders'), firestoreListAll(pid, token, 'pembayaran'), firestoreListAll(pid, token, 'setoran_pemilik')])
  const h = hitungKewajiban({ info: k.info, lokasi: k.lokasi, pemilik: k.pemilik, orders: ordersAll, bln,
    bayar: Object.entries(bayarAll).map(([id, p]) => ({ id, ...p })), setoran: Object.entries(setoranAll).map(([id, t]) => ({ id, ...t })) })
  const milikSaya = x => k.namaSaya.has(normNama(x.ke))
  const pasangan = Object.values(h.pasangan).filter(milikSaya).filter(x => x.saldo > 0 || x.wajib || x.sudah || x.sudahTotal)
    .map(x => ({ dari: x.dari, ke: x.ke, wajib: x.wajib, sudah: x.sudah, wajibTotal: x.wajibTotal, sudahTotal: x.sudahTotal, saldo: x.saldo, tunggakan: x.tunggakan, n: x.n, belumModal: x.belumModal }))
  const transfer = h.semuaTf.filter(milikSaya).sort((a, b) => String(b.tgl).localeCompare(String(a.tgl))).slice(0, 100)
    .map(t => ({ id: t.id, tgl: t.tgl, dari: t.dari, ke: t.ke, jumlah: Number(t.jumlah) || 0, catatan: t.catatan || '', bukti: t.bukti || '', diterima: t.diterima ? { oleh: t.diterima.oleh || '', at: tsIso(t.diterima.at) } : null }))
  // Rincian bulan ini: tanpa nama/kontak customer
  const baris = h.baris.filter(milikSaya).map(b => ({ tgl: b.p.tgl, orderId: b.p.orderId, orderNumber: ordersAll[b.p.orderId]?.orderNumber || '', division: b.p.division || ordersAll[b.p.orderId]?.division || '', dari: b.dari, lewat: b.lewat, dibayar: Number(b.p.jumlah) || 0, hak: b.modal, modalKosong: b.rasio == null }))
  return json({ ok: true, bulan: bln, nama: [...k.divSaya.map(d => k.pemilik[d])].filter((v, i, a) => a.indexOf(v) === i), pasangan, transfer, baris })
}
async function handleHakSayaTerima(request, env) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const staff = await staffDariRequest(request, env)
  if (!staff || staff.role !== 'divisi') return json({ error: 'Khusus Pemilik Divisi' }, 403)
  const body = await request.json().catch(() => null)
  const id = String(body?.id || '')
  if (!/^[\w-]{1,128}$/.test(id)) return json({ error: 'Data tidak valid' }, 400)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const [k, t] = await Promise.all([konteksHak(staff, pid, token), firestoreGet(pid, token, `setoran_pemilik/${id}`)])
  if (!t?.fields) return json({ error: 'Transfer tidak ditemukan' }, 404)
  const tf = parseFields(t.fields)
  if (!k.namaSaya.has(normNama(tf.ke))) return json({ error: 'Transfer ini bukan untuk Anda' }, 403)
  if (tf.diterima) return json({ ok: true, sudah: true })
  await firestorePatch(pid, token, `setoran_pemilik/${id}`, { diterima: { oleh: staff.nama || '', olehUid: staff.uid, at: new Date() } })
  return json({ ok: true })
}

// Data pesanan untuk supplier: hanya item yang ditugaskan, tanpa harga/modal/kontak/nama customer
async function handleSupplierOrder(url, env) {
  const tk = String(url.searchParams.get('token') || '')
  if (!/^[\w-]{8,128}$/.test(tk)) return json({ error: 'Link tidak valid' }, 400)
  const projectId = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const t = await firestoreGet(projectId, token, `supplier_tokens/${tk}`).catch(() => null)
  if (!t?.fields) return json({ error: 'Link tidak valid atau sudah kedaluwarsa' }, 404)
  const td = parseFields(t.fields)
  const o = await firestoreGet(projectId, token, `orders/${td.orderId}`).catch(() => null)
  if (!o?.fields) return json({ error: 'Data pesanan tidak ditemukan' }, 404)
  const od = parseFields(o.fields)
  const idx = Array.isArray(td.itemIndexes) ? td.itemIndexes.map(Number) : []
  const sensor = x => String(x || '').replace(/(\+?62|0)8[\d\s-]{7,13}/g, '[nomor disembunyikan]')
  const items = (od.orderItems || []).map((it, i) => ({ i, it })).filter(x => idx.includes(x.i)).map(({ it }) => ({
    name: it.name || '', varian: it.varian || '', qty: Number(it.qty) || 0, namaCustom: it.namaCustom || null, ukuran: it.ukuran || it.sizes || null, notes: sensor(it.notes || it.catatan || it.note || '') }))
  return json({ ok: true, orderId: td.orderId, supplierId: td.supplierId || '', supplierNama: td.supplierNama || '', orderCode: td.orderCode || '', divisiLabel: td.divisiLabel || '',
    dueDate: od.dueDate || '', varian: od.varian || '', notes: sensor(od.notes), fileUrls: Array.isArray(td.fileUrls) ? td.fileUrls : [], sizeBreakdown: od.sizeBreakdown || null, designFiles: od.designFiles || [], items,
    progressPercentage: Number(od.progressPercentage) || 0, status: od.status || '' })
}

async function firestoreSet(projectId, token, docPath, fields) {
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    }
  )
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Firestore write failed (${docPath}): ${err}`)
  }
}

async function sendFonnteNotif(env, orderNumber, customerName, division, totalPrice, dueDate, notes, sumberOrder) {
  if (!env.FONNTE_API_KEY || !env.OWNER_WA_NUMBER) return

  const divLabel = DIVISION_LABELS[division] || division
  const totalFmt = new Intl.NumberFormat('id-ID', {
    style: 'currency', currency: 'IDR', maximumFractionDigits: 0
  }).format(totalPrice || 0)

  const sumberLabel = {
    wa_bot: 'WA Bot', walk_in: 'Walk In', instagram: 'Instagram',
    shopee: 'Shopee', staff: 'Staff'
  }[sumberOrder] || sumberOrder

  const msg = [
    `📦 *Order Baru Masuk!*`,
    ``,
    `No: *${orderNumber}*`,
    `Pelanggan: ${customerName}`,
    `Divisi: ${divLabel}`,
    `Total: ${totalFmt}`,
    `Target: ${dueDate}`,
    `Via: ${sumberLabel}`,
    notes ? `\nCatatan: ${notes}` : '',
    ``,
    `🔗 https://adhiitmuh.github.io/custom-order-harmoni/orders.html`,
  ].filter(Boolean).join('\n')

  await fonnteSend(env.FONNTE_API_KEY, env.OWNER_WA_NUMBER, msg).catch(() => {})
}

// Extract value from Firestore field descriptor
function val(f) {
  if (!f) return null
  if (f.stringValue  !== undefined) return f.stringValue
  if (f.integerValue !== undefined) return Number(f.integerValue)
  if (f.doubleValue  !== undefined) return Number(f.doubleValue)
  if (f.timestampValue !== undefined) return f.timestampValue
  if (f.booleanValue !== undefined) return f.booleanValue
  return null
}

function generateChatToken() {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  return Array.from({ length: 24 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

// ── Backup & Recovery ─────────────────────────────────────────────────────────

const BACKUP_COLLECTIONS = ['orders', 'product_knowledge', 'price_list', 'price_list_usulan', 'lokasi', 'divisions', 'settings', 'users', 'order_counters',
  'pembayaran', 'laporan_harian', 'tutup_kasir_cabang', 'kas_cabang', 'setor_tunai', 'setoran_pemilik', 'pengajuan_upah', 'penjahit', 'upah_jahit',
  'suppliers', 'supplier_tokens', 'public_order_info', 'customer_followup', 'feedback']
const BACKUP_RETAIN = 12 // simpan 12 backup terakhir (~3 bulan)

async function handleBackupRequest(request, url, env, token) {
  // Auth sudah diverifikasi via X-API-Key sebelum masuk sini
  const projectId = env.FIREBASE_PROJECT_ID

  // GET /backups — list semua backup
  if (request.method === 'GET' && url.pathname === '/backups') {
    if (!env.BACKUP_BUCKET) return json({ error: 'R2 bucket belum dikonfigurasi' }, 503)
    const list = await env.BACKUP_BUCKET.list({ prefix: 'backup-' })
    const backups = (list.objects || [])
      .sort((a, b) => new Date(b.uploaded) - new Date(a.uploaded))
      .map(o => ({ key: o.key, size: o.size, uploadedAt: o.uploaded }))
    return json({ success: true, backups })
  }

  // GET /backup?key=xxx — download satu backup
  if (request.method === 'GET' && url.pathname === '/backup') {
    if (!env.BACKUP_BUCKET) return json({ error: 'R2 bucket belum dikonfigurasi' }, 503)
    const key = url.searchParams.get('key')
    if (!key) return json({ error: 'key wajib diisi' }, 400)
    const obj = await env.BACKUP_BUCKET.get(key)
    if (!obj) return json({ error: 'Backup tidak ditemukan' }, 404)
    return new Response(obj.body, {
      headers: { ...CORS, 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${key}"` }
    })
  }

  // POST /trigger-backup — jalankan backup sekarang
  if (request.method === 'POST' && url.pathname === '/trigger-backup') {
    if (!env.BACKUP_BUCKET) return json({ error: 'R2 bucket belum dikonfigurasi' }, 503)
    await runBackup(env, token)
    return json({ success: true, message: 'Backup selesai' })
  }

  return json({ error: 'Endpoint tidak ditemukan' }, 404)
}

async function runBackup(env, token) {
  const projectId = env.FIREBASE_PROJECT_ID
  const backup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    projectId,
    collections: {}
  }

  for (const col of BACKUP_COLLECTIONS) {
    try {
      backup.collections[col] = await firestoreListAll(projectId, token, col)
    } catch (e) {
      console.error(`Backup ${col} gagal:`, e.message)
      backup.collections[col] = {}
    }
  }

  const totalDocs = Object.values(backup.collections).reduce((s, c) => s + Object.keys(c).length, 0)
  const key = `backup-${new Date().toISOString().slice(0, 10)}.json`

  await env.BACKUP_BUCKET.put(key, JSON.stringify(backup), {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: { totalDocs: String(totalDocs) }
  })

  console.log(`Backup selesai: ${key} (${totalDocs} dokumen)`)

  // Hapus backup lama — simpan hanya BACKUP_RETAIN terakhir
  const list = await env.BACKUP_BUCKET.list({ prefix: 'backup-' })   // jangan sentuh wa-media/
  const sorted = (list.objects || []).sort((a, b) => new Date(a.uploaded) - new Date(b.uploaded))
  if (sorted.length > BACKUP_RETAIN) {
    for (const obj of sorted.slice(0, sorted.length - BACKUP_RETAIN)) {
      await env.BACKUP_BUCKET.delete(obj.key).catch(() => {})
    }
  }
}

async function firestoreListAll(projectId, token, collectionId) {
  const docs = {}
  let pageToken = null
  do {
    let url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}?pageSize=300`
    if (pageToken) url += `&pageToken=${encodeURIComponent(pageToken)}`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) break
    const data = await res.json()
    for (const d of data.documents || []) {
      const id = d.name.split('/').pop()
      docs[id] = parseFields(d.fields || {})
    }
    pageToken = data.nextPageToken || null
  } while (pageToken)
  return docs
}

function parseFields(fields) {
  const out = {}
  for (const [k, v] of Object.entries(fields)) out[k] = parseVal(v)
  return out
}

function parseVal(v) {
  if (v.stringValue  !== undefined) return v.stringValue
  if (v.integerValue !== undefined) return parseInt(v.integerValue)
  if (v.doubleValue  !== undefined) return Number(v.doubleValue)
  if (v.booleanValue !== undefined) return v.booleanValue
  if (v.nullValue    !== undefined) return null
  if (v.timestampValue !== undefined) return { __type: 'timestamp', value: v.timestampValue }
  if (v.arrayValue   !== undefined) return (v.arrayValue.values || []).map(parseVal)
  if (v.mapValue     !== undefined) return parseFields(v.mapValue.fields || {})
  return null
}

// ── Deadline Reminder ─────────────────────────────────────────────────────────

async function runDeadlineCheck(env, token) {
  if (!env.FONNTE_API_KEY) return

  const projectId = env.FIREBASE_PROJECT_ID

  // Tanggal H-1 dan H-2 relatif ke WITA (cron jam 00:00 UTC = 08:00 WITA)
  const todayUTC = new Date()
  todayUTC.setUTCHours(0, 0, 0, 0)
  const d1 = new Date(todayUTC); d1.setUTCDate(d1.getUTCDate() + 1)
  const d2 = new Date(todayUTC); d2.setUTCDate(d2.getUTCDate() + 2)
  const d1str = d1.toISOString().split('T')[0]  // H-1
  const d2str = d2.toISOString().split('T')[0]  // H-2

  // Fetch nomor WA per divisi dari Firestore settings/division_contacts
  const contactsRes = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/settings/division_contacts`,
    { headers: { Authorization: `Bearer ${token}` } }
  )
  const divisionContacts = {}
  if (contactsRes.ok) {
    const data = await contactsRes.json()
    const fields = data.fields || {}
    for (const [div, v] of Object.entries(fields)) {
      if (v.stringValue) divisionContacts[div] = v.stringValue
    }
  }

  // Query orders dengan dueDate antara H-1 dan H-2
  const queryRes = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'orders' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'dueDate' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: d1str } } },
                { fieldFilter: { field: { fieldPath: 'dueDate' }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: d2str } } },
              ],
            },
          },
        },
      }),
    }
  )

  const queryData = await queryRes.json()
  const SKIP = new Set(['done', 'delivered', 'cancelled', 'pending-approval'])

  // Filter dan kelompokkan per divisi
  const byDivision = {}  // { division: { d1: [...], d2: [...] } }
  for (const item of queryData) {
    if (!item.document) continue
    const f = item.document.fields || {}
    const status = val(f.status) || ''
    if (SKIP.has(status)) continue

    const division  = val(f.division) || 'unknown'
    const dueDate   = val(f.dueDate) || ''
    const dayLabel  = dueDate === d1str ? 'H-1' : 'H-2'

    if (!byDivision[division]) byDivision[division] = { 'H-1': [], 'H-2': [] }
    byDivision[division][dayLabel].push({
      orderNumber:  val(f.orderNumber) || '-',
      customerName: val(f.customerName) || '-',
      notes:        val(f.notes) || '',
      dueDate,
    })
  }

  if (Object.keys(byDivision).length === 0) return  // tidak ada deadline hari ini

  const dayNames = ['Minggu','Senin','Selasa','Rabu','Kamis','Jumat','Sabtu']
  const fmtDate = (s) => {
    const d = new Date(s + 'T00:00:00')
    return `${dayNames[d.getDay()]}, ${d.getDate()} ${['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'][d.getMonth()]} ${d.getFullYear()}`
  }

  const sends = []

  // Kirim notif ke masing-masing divisi
  for (const [division, days] of Object.entries(byDivision)) {
    const divLabel  = DIVISION_LABELS[division] || division
    const waNumber  = divisionContacts[division]

    for (const [dayLabel, orders] of Object.entries(days)) {
      if (!orders.length) continue
      const deadline = orders[0].dueDate
      const lines = [
        `⏰ *Reminder Deadline — ${dayLabel}*`,
        `Deadline: *${fmtDate(deadline)}*`,
        ``,
        `📋 *Divisi ${divLabel} — ${orders.length} order*`,
        ``,
        ...orders.map((o, i) => [
          `${i + 1}. *${o.orderNumber}*`,
          `   👤 ${o.customerName}`,
          o.notes ? `   📝 ${o.notes.slice(0, 80)}${o.notes.length > 80 ? '…' : ''}` : '',
        ].filter(Boolean).join('\n')),
        ``,
        `Pastikan sudah selesai tepat waktu! 🙏`,
      ].join('\n')

      // Kirim ke nomor WA divisi (jika ada)
      if (waNumber) {
        sends.push(fonnteSend(env.FONNTE_API_KEY, waNumber, lines))
      }
      // Kirim ke owner juga
      if (env.OWNER_WA_NUMBER) {
        sends.push(fonnteSend(env.FONNTE_API_KEY, env.OWNER_WA_NUMBER, lines))
      }
    }
  }

  // Kirim summary ke owner (semua divisi, semua hari sekaligus)
  if (env.OWNER_WA_NUMBER) {
    const totalH1 = Object.values(byDivision).flatMap(d => d['H-1']).length
    const totalH2 = Object.values(byDivision).flatMap(d => d['H-2']).length
    const summaryLines = [
      `📊 *Summary Deadline Hari Ini*`,
      ``,
      ...Object.entries(byDivision).map(([div, days]) => {
        const label  = DIVISION_LABELS[div] || div
        const h1cnt  = days['H-1'].length
        const h2cnt  = days['H-2'].length
        return [
          h1cnt ? `• ${label}: ${h1cnt} order *deadline besok (H-1)*` : '',
          h2cnt ? `• ${label}: ${h2cnt} order *deadline lusa (H-2)*` : '',
        ].filter(Boolean).join('\n')
      }),
      ``,
      totalH1 ? `H-1 (besok): *${totalH1} order*` : '',
      totalH2 ? `H-2 (lusa): *${totalH2} order*` : '',
      ``,
      `🔗 https://adhiitmuh.github.io/custom-order-harmoni/orders.html`,
    ].filter(Boolean).join('\n')

    sends.push(fonnteSend(env.FONNTE_API_KEY, env.OWNER_WA_NUMBER, summaryLines))
  }

  await Promise.allSettled(sends)
}

async function fonnteSend(apiKey, target, message) {
  return fetch('https://api.fonnte.com/send', {
    method: 'POST',
    headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, message }),
  })
}

// ── Google Service Account JWT → Firebase access token ────────────────────────

// Google Service Account JWT → Firebase access token
function parseServiceAccountKey(raw) {
  try {
    return JSON.parse(raw)
  } catch {
    // Fallback: literal newlines inside string values — escape them properly
    let out = '', inStr = false, esc = false
    for (const ch of raw) {
      if (esc)          { out += ch; esc = false }
      else if (ch === '\\') { out += ch; esc = true }
      else if (ch === '"')  { out += ch; inStr = !inStr }
      else if (inStr && ch === '\n') { out += '\\n' }
      else if (inStr && ch === '\r') { out += '\\r' }
      else                  { out += ch }
    }
    return JSON.parse(out)
  }
}

async function getFirebaseToken(env, keyStr, scope) {
  const sa = parseServiceAccountKey(keyStr || env.FIREBASE_SERVICE_ACCOUNT_KEY)
  const now = Math.floor(Date.now() / 1000)

  const b64url = (s) => btoa(s).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')

  const header  = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = b64url(JSON.stringify({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
    scope: scope || 'https://www.googleapis.com/auth/datastore',
  }))

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  )

  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(`${header}.${payload}`)
  )

  const sigB64 = b64url(String.fromCharCode(...new Uint8Array(sig)))
  const jwt = `${header}.${payload}.${sigB64}`

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  })

  const tokenData = await tokenRes.json()
  if (!tokenData.access_token) {
    throw new Error(`Gagal dapat Firebase token: ${JSON.stringify(tokenData)}`)
  }
  return tokenData.access_token
}

function pemToBuffer(pem) {
  const base64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const binary  = atob(base64)
  return Uint8Array.from(binary, (c) => c.charCodeAt(0)).buffer
}


// ── QRIS image proxy ─────────────────────────────────────────────────────────
const QRIS_SUMBER = [
  /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/harmoni-custom-order\.firebasestorage\.app\/o\/settings%2Fqris_[^?]+\?/,
  /^https:\/\/i\.ibb\.co\//,
]
async function handleQrisImg(url) {
  const u = url.searchParams.get('u') || ''
  if (!QRIS_SUMBER.some(r => r.test(u))) return json({ error: 'Sumber gambar tidak diizinkan' }, 400)
  const r = await fetch(u, { cf: { cacheTtl: 3600 } }).catch(() => null)
  if (!r || !r.ok) return json({ error: 'Gagal mengambil gambar' }, 502)
  const type = r.headers.get('content-type') || ''
  if (!type.startsWith('image/')) return json({ error: 'Bukan gambar' }, 415)
  const buf = await r.arrayBuffer()
  if (buf.byteLength > 5 * 1024 * 1024) return json({ error: 'Gambar terlalu besar' }, 413)
  return new Response(buf, { headers: { ...CORS, 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' } })
}


// ── Daftar harga: simpan per role ────────────────────────────────────────────
// Kolom harga & siapa yang boleh mengubah:
//   priceNormal, priceCabang : CS (hanya mengisi yang masih kosong / item baru), Kepala Cabang (manager),
//                              Data, Pemilik Divisi (divisinya), Owner
//   pricePromo               : Kepala Cabang, Owner
//   priceAdmin               : Owner
//   priceModal               : Data, Pemilik Divisi (divisinya), Owner
// Item baru boleh ditambah CS/Kepala Cabang/Data/Pemilik Divisi; menghapus & mengganti nama item hanya Owner.
const HARGA_KOLOM = ['priceNormal', 'priceCabang', 'pricePromo', 'priceAdmin', 'priceModal']
const HARGA_IZIN = {
  // Pemilik Divisi di divisinya sendiri: semua kolom, ganti nama, ✓ cek item baru (tanpa usulan)
  pemilik: { isiKosong: [], ubah: ['priceNormal', 'priceCabang', 'pricePromo', 'priceAdmin', 'priceModal'] },
  pengisi: { isiKosong: [], ubah: ['priceNormal', 'priceCabang', 'pricePromo', 'priceModal'] },
  cs:      { isiKosong: ['priceNormal', 'priceCabang'], ubah: [] },
  manager: { isiKosong: [], ubah: ['priceNormal', 'priceCabang', 'pricePromo'] },
  data:    { isiKosong: [], ubah: ['priceNormal', 'priceCabang', 'priceModal'] },
  divisi:  { isiKosong: [], ubah: ['priceNormal', 'priceCabang', 'priceModal'] },
}
const kunciNama = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

function gabungHarga(lamaItems, baruItems, role, nama) {
  const izin = HARGA_IZIN[role]
  const ditolak = [], usulan = []
  // CS boleh mengisi yang kosong, atau memperbaiki item/varian yang masih 'baru' (belum dicek Owner)
  const boleh = (k, lamaV, lama) => izin.ubah.includes(k) || (izin.isiKosong.includes(k) && (!(Number(lamaV) > 0) || lama?.baru === true))
  // Pengisi (izin khusus): item/varian yang SUDAH dicek Owner tidak langsung berubah → jadi usulan, menunggu persetujuan Owner.
  // Item/varian yang masih BARU langsung berubah (Owner menyetujuinya sekaligus lewat ✓ cek).
  const pakaiHarga = (lama, baru, label, ref = {}, indukBaru = false) => {
    const out = { ...lama }
    const perluSetuju = role === 'pengisi' && lama?.baru !== true && !indukBaru
    // Pemilik Divisi menandai item/varian baru sudah dicek (✓ cek)
    if (role === 'pemilik' && lama?.baru === true && baru?.baru === false) { delete out.baru; out.dicekOleh = nama }
    for (const k of HARGA_KOLOM) {
      const nb = Number(baru?.[k]) || 0, nl = Number(lama?.[k]) || 0
      if (nb === nl) continue
      if (!boleh(k, nl, lama)) { ditolak.push(`${label}: ${k.replace('price', 'Harga ')} tidak boleh diubah oleh akun ini`); continue }
      // Harga Modal dari pengisi langsung berlaku (pengisi yang tahu modalnya); harga jual tetap lewat usulan
      if (perluSetuju && k !== 'priceModal') usulan.push({ ...ref, label, kolom: k, dari: nl, ke: nb })
      else out[k] = nb
    }
    for (const k of ['unit', 'note']) if (baru?.[k] !== undefined && String(baru[k]).trim() !== String(lama?.[k] || '')) {
      if (role === 'cs' && lama?.[k]) ditolak.push(`${label}: ${k === 'unit' ? 'satuan' : 'keterangan'} hanya bisa diubah Kepala Cabang/Owner`)
      else if (perluSetuju) usulan.push({ ...ref, label, kolom: k, dari: String(lama?.[k] || ''), ke: String(baru[k]).trim() })
      else out[k] = String(baru[k]).trim()
    }
    return out
  }
  const hargaBaru = (baru, label) => {
    const out = {}
    for (const k of HARGA_KOLOM) {
      const v = Number(baru?.[k]) || 0
      if (!v) { out[k] = 0; continue }
      if (izin.ubah.includes(k) || izin.isiKosong.includes(k)) out[k] = v
      else { out[k] = 0; ditolak.push(`${label}: ${k.replace('price', 'Harga ')} diisi ${k === 'priceAdmin' ? 'Owner' : 'Kepala Cabang/Owner'}`) }
    }
    return out
  }
  const peta = new Map(lamaItems.map((it, i) => [kunciNama(it.name), i]))
  const dipakai = new Set()
  const hasil = []
  // Ganti nama oleh pengisi: hanya item yang masih 'baru' (belum dicek Owner) & nama baru belum dipakai
  const bolehGanti = l => role === 'pemilik' || (role === 'pengisi' && l?.baru === true)
  for (const b of baruItems || []) {
    const key = kunciNama(b?.name)
    if (!key) continue
    let idx = peta.get(key)
    if (idx === undefined && b.namaLama) {
      const iLama = peta.get(kunciNama(b.namaLama))
      if (iLama !== undefined && bolehGanti(lamaItems[iLama]) && !dipakai.has(iLama)) { idx = iLama; lamaItems[iLama] = { ...lamaItems[iLama], name: String(b.name).trim().toUpperCase() } }
      else if (iLama !== undefined) { ditolak.push(`Item "${b.namaLama}" sudah dicek Owner — ganti nama hanya oleh Owner / Pemilik Divisi`); continue }
    }
    if (idx !== undefined) {
      if (dipakai.has(idx)) continue
      dipakai.add(idx)
      const lama = lamaItems[idx]
      const it = pakaiHarga(lama, b, lama.name, { item: lama.name })
      // varian
      const vLama = Array.isArray(lama.variants) ? lama.variants : []
      const vPeta = new Map(vLama.map((v, i) => [kunciNama(v.name), i]))
      const vPakai = new Set(), vHasil = []
      for (const bv of (Array.isArray(b.variants) ? b.variants : [])) {
        const vk = kunciNama(bv?.name); if (!vk) continue
        let vi = vPeta.get(vk)
        if (vi === undefined && bv.namaLama) {
          const viL = vPeta.get(kunciNama(bv.namaLama))
          if (viL !== undefined && (role === 'pemilik' || (role === 'pengisi' && (vLama[viL].baru === true || lama.baru === true))) && !vPakai.has(viL)) { vi = viL; vLama[viL] = { ...vLama[viL], name: String(bv.name).trim().toUpperCase() } }
        }
        if (vi !== undefined) { if (vPakai.has(vi)) continue; vPakai.add(vi); vHasil.push(pakaiHarga(vLama[vi], bv, `${lama.name} – ${vLama[vi].name}`, { item: lama.name, varian: vLama[vi].name }, lama.baru === true)) }
        else vHasil.push({ name: String(bv.name).trim().toUpperCase(), ...hargaBaru(bv, `${lama.name} – ${bv.name}`), baru: true, dibuatOleh: nama })
      }
      vLama.forEach((v, i) => { if (!vPakai.has(i)) { vHasil.push(v); ditolak.push(`Varian "${lama.name} – ${v.name}" hanya bisa dihapus Owner`) } })
      it.variants = vHasil
      hasil.push(it)
    } else {
      hasil.push({
        name: String(b.name).trim().toUpperCase(), unit: String(b.unit || '').trim(), note: String(b.note || '').trim(),
        ...hargaBaru(b, b.name),
        variants: (Array.isArray(b.variants) ? b.variants : []).filter(v => kunciNama(v?.name))
          .map(v => ({ name: String(v.name).trim().toUpperCase(), ...hargaBaru(v, `${b.name} – ${v.name}`) })),
        baru: true, dibuatOleh: nama, dibuatAt: new Date().toISOString(),
      })
    }
  }
  lamaItems.forEach((it, i) => { if (!dipakai.has(i)) { hasil.push(it); ditolak.push(`Item "${it.name}" hanya bisa dihapus / diganti nama oleh Owner`) } })
  hasil.forEach(it => { delete it.namaLama; (it.variants || []).forEach(v => { delete v.namaLama }) })
  return { items: hasil, ditolak: [...new Set(ditolak)], usulan }
}

function keFs(v) {
  if (v === null || v === undefined) return { nullValue: null }
  if (typeof v === 'boolean') return { booleanValue: v }
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
  if (typeof v === 'string') return { stringValue: v }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(keFs) } }
  if (typeof v === 'object') {
    if (v.__type === 'timestamp') return { timestampValue: v.value }
    return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, keFs(x)])) } }
  }
  return { stringValue: String(v) }
}
const _pubItem = ({ priceModal, pricePromo, priceAdmin, priceCabang, baru, dibuatOleh, dibuatAt, ...x }) => x
const hargaPublikW = items => items.map(it => { const x = _pubItem(it); if (Array.isArray(x.variants)) x.variants = x.variants.map(_pubItem); return x })


// ── Sistem Produksi YH (Young Harmonis Konveksi) ─────────────────────────────
// Staf YH memilih order divisi Konveksi dari Custom Order & mengirim progres produksi.
// Akses: akun Portal aktif yang Owner atau punya apps.yhk.akses. Kontak customer TIDAK dikirim.
async function getYhStaff(idToken, firebaseUser) {
  const uid = firebaseUser?.localId
  if (!uid) return null
  const doc = await firestoreGet(PORTAL_PROJECT_ID, idToken, `users/${uid}`)
  if (!doc?.fields) return null
  const p = parseFields(doc.fields)
  if (p.aktif !== true) return null
  if (p.role === 'owner') return { uid, role: 'admin', nama: p.nama || '' }
  const app = p.apps?.yhk
  if (!app?.akses) return null
  return { uid, role: app.role === 'admin' ? 'admin' : app.role === 'penjahit' ? 'penjahit' : 'staff', nama: p.nama || '' }
}
// baca=true: endpoint baca-saja (daftar order, stok, token). Peran 'penjahit' (YH) hanya boleh baca.
async function authYh(request, env, baca = false) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return { err: json({ error: 'Authorization required' }, 401) }
  const fu = await verifyFirebaseIdToken(idToken, env)
  if (!fu) return { err: json({ error: 'Sesi login habis — muat ulang halaman' }, 401) }
  const staff = await getYhStaff(idToken, fu)
  if (!staff) return { err: json({ error: 'Akun tidak punya akses Sistem Produksi YH' }, 403) }
  if (staff.role === 'penjahit' && !baca) return { err: json({ error: 'Akun penjahit hanya bisa melihat order' }, 403) }
  return { staff }
}
const YH_SELESAI = ['done', 'delivered', 'cancelled', 'draft']
async function handleYhOrders(request, env) {
  const { err } = await authYh(request, env, true); if (err) return err
  const sensor = x => String(x || '').replace(/(\+?62|0)8[\d\s-]{7,13}/g, '[nomor disembunyikan]').slice(0, 1000)
  const token = await getFirebaseToken(env)
  const docs = await firestoreQuery(env.FIREBASE_PROJECT_ID, token, 'orders', [{ field: 'division', op: 'EQUAL', value: 'konveksi' }])
  const orders = docs.map(r => {
    const o = parseFields(r.document.fields || {})
    // Tanpa harga/modal/kontak: aman dilihat penjahit (gambar desain, item, ukuran, catatan)
    const items = (Array.isArray(o.orderItems) ? o.orderItems : []).map(i => ({ name: String(i.name || ''), qty: Number(i.qty) || 0,
      varian: String(i.varian || ''), ukuran: i.ukuran || i.sizes || null, namaCustom: i.namaCustom || null, notes: sensor(i.notes || i.catatan || i.note || '') })).filter(i => i.name)
    return {
      id: r.document.name.split('/').pop(), orderNumber: o.orderNumber || '', customerName: o.customerName || '',
      status: o.status || '', dueDate: o.dueDate || '', items, totalQty: items.reduce((t, i) => t + i.qty, 0),
      sizeBreakdown: o.sizeBreakdown && typeof o.sizeBreakdown === 'object' ? o.sizeBreakdown : null,
      progressPercentage: Number(o.progressPercentage) || 0, priceApprovalStatus: o.priceApprovalStatus || '',
      designFiles: (Array.isArray(o.designFiles) ? o.designFiles : []).filter(f => /^https:\/\//.test(String(f))).slice(0, 30), notes: sensor(o.notes),
    }
  }).filter(o => !YH_SELESAI.includes(o.status))
    .sort((a, b) => String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')))
  return json({ orders })
}
// Body: { orderId, jumlah: { kain, gunting, ambil, jahit, qc }, total }
// Progres = pcs sudah dijahit / total pcs order (maks 95% — "Selesai" tetap ditandai CS di Custom Order).
// Status 'pending' → 'in-progress' saat kain mulai diambil, kecuali harga masih menunggu approval.
async function handleYhProgress(request, env) {
  const { staff, err } = await authYh(request, env); if (err) return err
  const body = await request.json().catch(() => null)
  const orderId = String(body?.orderId || '')
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(orderId)) return json({ error: 'Order tidak valid' }, 400)
  const projectId = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const cur = await firestoreGet(projectId, token, `orders/${orderId}`)
  if (!cur?.fields) return json({ error: 'Order tidak ditemukan' }, 404)
  const o = parseFields(cur.fields)
  if (o.division !== 'konveksi') return json({ error: 'Bukan order Konveksi' }, 403)
  const n = k => Math.max(0, Math.round(Number(body?.jumlah?.[k]) || 0))
  const jumlah = { kain: n('kain'), gunting: n('gunting'), ambil: n('ambil'), jahit: n('jahit'), qc: n('qc') }
  const total = (Array.isArray(o.orderItems) ? o.orderItems : []).reduce((t, i) => t + (Number(i.qty) || 0), 0) || Math.round(Number(body?.total) || 0)
  const now = new Date().toISOString()
  // Biaya produksi aktual dari YH (kain × harga/m, upah gunting & jahit) — dipakai halaman Laba
  const rp = k => Math.max(0, Math.round(Number(body?.biaya?.[k]) || 0))
  const biaya = body?.biaya ? { biayaKain: rp('kain'), upahGunting: rp('upahGunting'), upahJahit: rp('upahJahit'),
    biayaBahanAktual: rp('bahanAktual'), biayaBahanStandar: rp('bahanStandar'), biayaBahan: rp('bahanAktual') + rp('bahanStandar'),
    kainTanpaHarga: (Array.isArray(body.biaya.kainTanpaHarga) ? body.biaya.kainTanpaHarga : []).map(x => String(x).slice(0, 60)).slice(0, 10) } : {}
  const fields = { yhProduksi: keFs({ ...jumlah, total, ...biaya, updatedAt: now, oleh: staff.nama || '' }), updatedAt: { timestampValue: now } }
  const mask = ['yhProduksi', 'updatedAt']
  if (total > 0) {
    const pct = Math.min(95, Math.round(jumlah.jahit / total * 100))
    if (pct > (Number(o.progressPercentage) || 0)) { fields.progressPercentage = keFs(pct); mask.push('progressPercentage') }
  }
  if (o.status === 'pending' && o.priceApprovalStatus !== 'pending' && (jumlah.kain > 0 || jumlah.gunting > 0)) {
    fields.status = keFs('in-progress'); mask.push('status')
  }
  const qs = mask.map(m => 'updateMask.fieldPaths=' + m).join('&') + `&currentDocument.updateTime=${encodeURIComponent(cur.updateTime)}`
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/orders/${orderId}?${qs}`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }),
  })
  if (!res.ok) return json({ error: 'Gagal memperbarui order: ' + (await res.text()).slice(0, 160) }, 500)
  return json({ success: true, progressPercentage: fields.progressPercentage ? Number(fields.progressPercentage.integerValue) : o.progressPercentage || 0, status: fields.status ? 'in-progress' : o.status })
}

async function handlePriceListSave(request, env) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return json({ error: 'Authorization required' }, 401)
  const firebaseUser = await verifyFirebaseIdToken(idToken, env)
  if (!firebaseUser) return json({ error: 'Sesi login habis — muat ulang halaman' }, 401)
  const staff = await getPortalStaff(idToken, firebaseUser)
  if (!staff) return json({ error: 'Akun tidak punya akses Custom Order' }, 403)
  const body = await request.json().catch(() => null)
  const division = String(body?.division || '')
  if (!VALID_DIVISIONS.includes(division) || !Array.isArray(body?.items)) return json({ error: 'Data tidak valid' }, 400)
  if (body.items.length > 500) return json({ error: 'Terlalu banyak item' }, 400)

  const projectId = env.FIREBASE_PROJECT_ID
  const token = await getFirebaseToken(env)
  // Izin khusus pengisi daftar harga (diatur Owner per orang per divisi di settings/izin_harga)
  let role = staff.role
  const divisiStaff = (Array.isArray(staff.divisions) && staff.divisions.length) ? staff.divisions : (staff.divisi ? [staff.divisi] : [])
  if (role === 'divisi' && divisiStaff.includes(division)) role = 'pemilik'
  else if (role !== 'owner') {
    const iz = await firestoreGet(projectId, token, 'settings/izin_harga').catch(() => null)
    const map = iz?.fields ? parseFields(iz.fields).map || {} : {}
    const izin = map[staff.uid]
    const hariIni = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)   // WITA
    if ((izin?.divisions || []).includes(division) && (!izin.sampai || hariIni <= izin.sampai)) role = 'pengisi'
  }
  if (role !== 'owner' && !HARGA_IZIN[role]) return json({ error: 'Akun ini tidak bisa mengubah daftar harga' }, 403)
  if (role === 'divisi') return json({ error: 'Pemilik Divisi hanya bisa mengubah daftar harga divisinya' }, 403)
  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`
  for (let coba = 0; coba < 3; coba++) {
    const cur = await firestoreGet(projectId, token, `price_list/${division}`)
    const lama = cur?.fields ? parseFields(cur.fields) : {}
    const lamaItems = Array.isArray(lama.items) ? lama.items : []
    // mode 'tambah' (dari form order): hanya menambah item yang belum ada, item lama tidak disentuh
    let masukan = body.items
    if (body.mode === 'tambah') {
      masukan = lamaItems.map(l => ({ ...l, variants: [...(Array.isArray(l.variants) ? l.variants : [])] }))
      for (const b of body.items) {
        const l = masukan.find(x => kunciNama(x.name) === kunciNama(b?.name))
        if (!l) { if (kunciNama(b?.name)) masukan.push(b); continue }
        for (const v of (Array.isArray(b.variants) ? b.variants : []))
          if (kunciNama(v?.name) && !l.variants.some(x => kunciNama(x.name) === kunciNama(v.name))) l.variants.push(v)
      }
    }
    const { items, ditolak, usulan = [] } = role === 'owner'
      ? { items: masukan.filter(b => kunciNama(b?.name)), ditolak: [] }
      : gabungHarga(lamaItems, masukan, role, staff.nama || staff.email)
    const now = new Date().toISOString()
    const fields = { division: keFs(division), items: keFs(items), updatedAt: { timestampValue: now }, updatedBy: keFs(staff.nama || staff.email || '') }
    const pre = cur?.updateTime ? `?currentDocument.updateTime=${encodeURIComponent(cur.updateTime)}` : '?currentDocument.exists=false'
    const res = await fetch(`${base}/price_list/${division}${pre}`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    })
    if (res.status === 400 || res.status === 409 || res.status === 412) { if (coba < 2) continue }
    if (!res.ok) return json({ error: 'Gagal menyimpan: ' + (await res.text()).slice(0, 200) }, 500)
    await firestoreSet(projectId, token, `price_list_public/${division}`, {
      division: keFs(division), items: keFs(hargaPublikW(items)), updatedAt: { timestampValue: now },
    }).catch(() => {})
    // Usulan perubahan item yang sudah dicek Owner → antrean persetujuan
    for (const u of usulan.slice(0, 100)) {
      const id = `${division}_${kunciNama(u.item).replace(/ /g, '-')}_${kunciNama(u.varian || '').replace(/ /g, '-')}_${u.kolom}`.slice(0, 140)
      await firestoreSet(projectId, token, `price_list_usulan/${id}`, {
        division: keFs(division), item: keFs(u.item), varian: keFs(u.varian || ''), label: keFs(u.label), kolom: keFs(u.kolom),
        dari: keFs(u.dari), ke: keFs(u.ke), status: keFs('menunggu'), olehUid: keFs(staff.uid), oleh: keFs(staff.nama || staff.email || ''), at: { timestampValue: now },
      }).catch(() => {})
    }
    return json({ success: true, items, ditolak, usulan: usulan.length })
  }
  return json({ error: 'Daftar harga sedang diubah orang lain — coba lagi' }, 409)
}


// ════════════════════════════════════════════════════════════════════════════
// NOTIFIKASI PUSH (Firebase Cloud Messaging) — gratis, tanpa WA
// push_tokens/{sha256(token)} ditulis HANYA oleh Worker (profil diambil dari Portal, tidak bisa dipalsukan)
// ════════════════════════════════════════════════════════════════════════════
const PUSH_ROLES = ['owner', 'cs', 'manager', 'divisi', 'data']

function fsVal(v) {
  if (v === null || v === undefined) return { nullValue: null }
  if (typeof v === 'boolean') return { booleanValue: v }
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
  if (v instanceof Date) return { timestampValue: v.toISOString() }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(fsVal) } }
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fsVal(x)])) } }
  return { stringValue: String(v) }
}
const fsFields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fsVal(v)]))
async function firestoreDeleteDoc(projectId, token, docPath) {
  await fetch(`https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}`,
    { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {})
}

async function staffPushDariRequest(request, env) {
  const idToken = request.headers.get('Authorization')?.replace('Bearer ', '').trim()
  if (!idToken) return null
  const fu = await verifyFirebaseIdToken(idToken, env)
  if (!fu) return null
  const staff = await getPortalStaff(idToken, fu)
  if (!staff) return null
  // lokasi staf (cabang/titik) dari Portal
  const doc = await firestoreGet(PORTAL_PROJECT_ID, idToken, `users/${fu.localId}`)
  const p = doc?.fields ? parseFields(doc.fields) : {}
  staff.lokasiId = p.apps?.custom_order?.lokasiId || p.lokasiId || ''
  // lokasi & divisi juga tersimpan di users/{uid} project Custom Order (dipakai aplikasi)
  try {
    const op = await firestoreGet(env.FIREBASE_PROJECT_ID, await getFirebaseToken(env), `users/${fu.localId}`)
    const o = op?.fields ? parseFields(op.fields) : {}
    if (o.lokasiId) staff.lokasiId = o.lokasiId
    if (o.lokasiTipe) staff.lokasiTipe = o.lokasiTipe
    if (!(staff.divisions || []).length && Array.isArray(o.divisions)) staff.divisions = o.divisions
  } catch {}
  return staff
}

async function handlePushRegister(request, env) {
  const staff = await staffPushDariRequest(request, env)
  if (!staff) return json({ error: 'Login tidak valid' }, 401)
  if (!PUSH_ROLES.includes(staff.role)) return json({ error: 'Role ini tidak menerima notifikasi chat customer' }, 403)
  const body = await request.json().catch(() => null)
  const fcm = String(body?.fcmToken || '')
  if (fcm.length < 20 || fcm.length > 4096) return json({ error: 'fcmToken tidak valid' }, 400)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  let lokasiTipe = staff.lokasiTipe || ''
  if (staff.lokasiId && !lokasiTipe) {
    const l = await firestoreGet(pid, token, `lokasi/${staff.lokasiId}`)
    lokasiTipe = l?.fields?.tipe?.stringValue || ''
  }
  const id = await sha256Hex(fcm)
  await firestoreSet(pid, token, `push_tokens/${id}`, fsFields({
    token: fcm, uid: staff.uid, nama: staff.nama || '', role: staff.role, divisi: staff.divisi || '',
    divisions: (staff.divisions || []).filter(d => typeof d === 'string'), merangkapProduction: !!staff.merangkapProduction,
    lokasiId: staff.lokasiId || '', lokasiTipe, perangkat: String(body?.perangkat || '').slice(0, 120), at: new Date(),
  }))
  return json({ success: true, id })
}

async function handlePushUnregister(request, env) {
  const staff = await staffPushDariRequest(request, env)
  if (!staff) return json({ error: 'Login tidak valid' }, 401)
  const body = await request.json().catch(() => null)
  if (!body?.fcmToken) return json({ error: 'fcmToken wajib' }, 400)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const id = await sha256Hex(String(body.fcmToken))
  const d = await firestoreGet(pid, token, `push_tokens/${id}`)
  if (d?.fields?.uid?.stringValue === staff.uid) await firestoreDeleteDoc(pid, token, `push_tokens/${id}`)
  return json({ success: true })
}

async function handlePushTest(request, env) {
  const staff = await staffPushDariRequest(request, env)
  if (!staff) return json({ error: 'Login tidak valid' }, 401)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const semua = await firestoreListAll(pid, token, 'push_tokens')
  const milik = Object.entries(semua).filter(([, t]) => t.uid === staff.uid)
  if (!milik.length) return json({ error: 'Perangkat ini belum terdaftar untuk notifikasi' }, 404)
  const hasil = await kirimPush(env, milik, {
    title: '🔔 Tes notifikasi Custom Order', body: `Halo ${staff.nama || ''}, notifikasi chat customer sudah aktif di perangkat ini.`,
    url: 'https://adhiitmuh.github.io/custom-order-harmoni/dashboard.html', tag: 'tes-push',
  })
  return json({ success: hasil.terkirim > 0, ...hasil })
}

// Siapa yang menerima notifikasi chat customer untuk order ini (selaras canSeeOrder di js/auth.js; produksi tidak)
function pushBolehLihat(t, order) {
  if (t.role === 'owner' || t.role === 'data') return true
  if (!order) return t.role === 'cs' && (!t.lokasiTipe || t.lokasiTipe === 'pusat')   // konsultasi tanpa order → CS pusat
  if (t.role === 'divisi') {
    const dd = (t.divisions || []).length ? t.divisions : (t.divisi ? [t.divisi] : [])
    return !dd.length || dd.includes(order.division)
  }
  if (t.role === 'cs') {
    if (!t.lokasiTipe || t.lokasiTipe === 'pusat') {
      const rangkap = t.merangkapProduction ? (t.divisions || []) : []
      return !rangkap.length || rangkap.includes(order.division)
    }
    return !t.lokasiId || order.lokasiId === t.lokasiId
  }
  if (t.role === 'manager') return !t.lokasiId || order.lokasiId === t.lokasiId
  return false
}

async function handlePushChat(chatToken, env) {
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  // pesan terakhir di chat ini harus dari customer dan baru saja dikirim
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/chat_messages/${chatToken}:runQuery`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'messages' }], orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }], limit: 1 } }),
  })
  const rows = res.ok ? await res.json() : []
  const d = rows?.[0]?.document
  if (!d) return
  const m = parseFields(d.fields || {}), msgId = d.name.split('/').pop()
  if (m.senderRole !== 'customer') return
  const umur = Date.now() - new Date(d.fields.createdAt?.timestampValue || 0).getTime()
  if (!(umur >= -60000 && umur < 5 * 60000)) return
  const st = await firestoreGet(pid, token, `push_state/${chatToken}`)
  if (st?.fields?.msgId?.stringValue === msgId) return   // sudah dikirim
  await firestoreSet(pid, token, `push_state/${chatToken}`, fsFields({ msgId, at: new Date() }))
  await tandaiChatAktif(env, chatToken, token).catch(() => {})

  const info = await firestoreGet(pid, token, `public_order_info/${chatToken}`)
  const pi = info?.fields ? parseFields(info.fields) : null
  let order = null
  if (pi?.orderId) {
    const o = await firestoreGet(pid, token, `orders/${pi.orderId}`)
    if (o?.fields) { const f = parseFields(o.fields); order = { id: pi.orderId, division: f.division, lokasiId: f.lokasiId || '', orderNumber: f.orderNumber, customerName: f.customerName } }
  }
  const nama = m.senderName || order?.customerName || pi?.customerName || 'Customer'
  const isi = m.type === 'image' ? '📷 Mengirim gambar' : m.type === 'file' ? `📎 ${m.fileName || 'File'}` : String(m.text || '').slice(0, 120)
  const judul = order ? `💬 ${nama} · ${order.orderNumber || ''}` : `💬 Konsultasi baru · ${nama}`
  const urlTuju = order ? `https://adhiitmuh.github.io/custom-order-harmoni/order.html?id=${order.id}#chat`
                        : 'https://adhiitmuh.github.io/custom-order-harmoni/inbox.html'
  let divKons = '', lokKons = ''
  if (!order) { const k = await firestoreGet(pid, token, `consultations/${chatToken}`); divKons = k?.fields?.division?.stringValue || ''; lokKons = k?.fields?.lokasiId?.stringValue || '' }
  const jalur = jalurChatW(order ? order.division : divKons, order ? order.lokasiId : lokKons, await konteksJalur(pid, token))
  const semua = await firestoreListAll(pid, token, 'push_tokens')
  // hanya penjawab jalur ini (+ Owner) yang dapat notifikasi
  const target = Object.entries(semua).filter(([, t]) => penjawabCocok(t, jalur))
  if (target.length) await kirimPush(env, target, { title: judul, body: (isi || 'Pesan baru') + ` · dibalas ${jalur.label}`, url: urlTuju, tag: 'chat-' + chatToken })
}

async function kirimPush(env, target, data) {
  const pid = env.FIREBASE_PROJECT_ID
  const tokenFs = await getFirebaseToken(env)
  const akses = await getFirebaseToken(env, null, 'https://www.googleapis.com/auth/firebase.messaging')
  let terkirim = 0, gagal = 0, dihapus = 0, galat = ''
  await Promise.all(target.map(async ([id, t]) => {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${pid}/messages:send`, {
      method: 'POST', headers: { Authorization: `Bearer ${akses}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token: t.token, data: { title: data.title, body: data.body, url: data.url, tag: data.tag },
        webpush: { headers: { Urgency: 'high', TTL: '86400' } } } }),
    })
    if (r.ok) { terkirim++; return }
    gagal++
    const e = await r.text()
    if (r.status === 404 || /UNREGISTERED|INVALID_ARGUMENT.*token/i.test(e)) { dihapus++; await firestoreDeleteDoc(pid, tokenFs, `push_tokens/${id}`) }
    else galat = e.slice(0, 300)
  }))
  return { terkirim, gagal, dihapus, galat }
}


// ════════════════════════════════════════════════════════════════════════════
// PEMANTAU CHAT (cron tiap 5 menit) — waktu balas per admin, kata mencurigakan, pengingat bertingkat
//   chat_status/{token}  : status per chat (menunggu?, sejak kapan, eskalasi, posisi pindai) — hanya Worker
//   chat_respon/{auto}   : satu baris tiap kali customer dibalas (siapa, berapa detik)       — hanya Worker
//   chat_flags/{token}_{msgId} : pesan staf mencurigakan (id sama dengan yang ditulis halaman → tidak dobel)
//   settings/chat_monitor : { batasMenit (10), jamMulai (8), jamSelesai (21) } WITA — diatur Owner
// ════════════════════════════════════════════════════════════════════════════
const POLA_CURIGA = [
  [/\b0\d{8,12}\b|\+62\s?\d{7,12}|\b62\d{8,12}\b/, 'Menyebut nomor HP'],
  [/\b(wa|whatsapp)\s*(saya|aku|gue|gw|ku|sy|pribadi)\b/, 'Menyebut WA pribadi'],
  [/\b(ig|instagram|telegram|tiktok|line)\s*(saya|aku|gue|gw|ku|sy)\b/, 'Menyebut medsos pribadi'],
  [/\bhubungi\s*(saya|aku|gue|gw|langsung)\b/, 'Minta dihubungi langsung'],
  [/\b(kontak|contact)\s*(saya|aku|pribadi|langsung)\b/, 'Menawarkan kontak pribadi'],
  [/\bdi\s*luar\s*(sini|sana|platform|aplikasi|app|sistem|chat|toko)\b/, 'Ajak komunikasi di luar sistem'],
  [/\b(lanjut|pindah|chat|diskusi|ngobrol)\s*(di\s*)?(luar|pribadi|personal|via\s*(wa|whatsapp|instagram|telegram|ig))\b/, 'Ajak chat di luar sistem'],
  [/\blangsung\s*(aja|saja)\s*(ke\s*saya|ke\s*aku|sama\s*saya|sama\s*aku|hubungi|chat|wa)\b/, 'Ajakan bypass sistem'],
  [/\b(gak|ga|nggak|tidak|tdk)\s*usah\s*lewat\s*(toko|sistem|app|aplikasi|admin)\b/, 'Ajakan bypass sistem'],
  [/\btransfer\s*(ke\s*)?(rekening|rek|norek)\s*(saya|aku|ku|pribadi|sy)\b/, 'Arahan transfer ke rekening pribadi'],
  [/\b(harga\s*khusus|diskon\s*pribadi|deal\s*sendiri|harga\s*beda|diskon\s*(khusus|tambahan|ekstra)\s*(buat|untuk|bagi))\b/, 'Menawarkan harga di luar sistem'],
  [/\b(jualan|toko|olshop)\s*(sendiri|ku|aku|saya|gue)\b/, 'Promosi bisnis pribadi'],
  [/\bnomor\s*(hp|handphone|telepon|wa|saya|ku|gue)\b/, 'Menyebut nomor pribadi'],
  [/\b(cari|add|follow|dm)\s*(saya|aku|gue|gw)\b/, 'Minta di-follow / add akun pribadi'],
]
function cekCuriga(teks) {
  const t = String(teks || '').toLowerCase()
  for (const [re, alasan] of POLA_CURIGA) if (re.test(t)) return alasan
  return null
}

async function tandaiChatAktif(env, chatToken, tokenFs) {
  const pid = env.FIREBASE_PROJECT_ID, token = tokenFs || await getFirebaseToken(env)
  // hanya chat yang memang ada (order / konsultasi)
  const ada = await firestoreGet(pid, token, `chat_status/${chatToken}`)
  if (!ada?.fields) {
    const info = await firestoreGet(pid, token, `public_order_info/${chatToken}`)
    const kons = info?.fields ? null : await firestoreGet(pid, token, `consultations/${chatToken}`)
    if (!info?.fields && !kons?.fields) return
    const f = parseFields((info || kons).fields)
    let order = null
    if (f.orderId) { const o = await firestoreGet(pid, token, `orders/${f.orderId}`); if (o?.fields) order = parseFields(o.fields) }
    await firestoreSet(pid, token, `chat_status/${chatToken}`, fsFields({
      token: chatToken, jenis: info?.fields ? 'order' : 'konsultasi', orderId: f.orderId || '', orderNumber: order?.orderNumber || f.orderNumber || '',
      division: order?.division || f.division || '', lokasiId: order?.lokasiId || f.lokasiId || '', lokasiNama: order?.lokasiNama || f.lokasiNama || '',
      customerName: order?.customerName || f.customerName || '', menunggu: false, eskalasi: 0,
      lastScanAt: new Date(Date.now() - 6 * 3600 * 1000), lastActivityAt: new Date(), dibuatAt: new Date(),
    }))
    return
  }
  await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/chat_status/${chatToken}?updateMask.fieldPaths=lastActivityAt`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: fsFields({ lastActivityAt: new Date() }) }),
  })
}

async function firestorePatch(pid, token, path, obj) {
  const mask = Object.keys(obj).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&')
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/${path}?${mask}`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fsFields(obj) }),
  })
  if (!r.ok) throw new Error('patch ' + path + ': ' + (await r.text()).slice(0, 200))
}
// buat dokumen hanya kalau belum ada (tidak menimpa flag yang sudah ditinjau Owner)
async function firestoreCreateOnce(pid, token, coll, id, obj) {
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/${coll}?documentId=${encodeURIComponent(id)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fsFields(obj) }),
  })
  return r.ok
}
async function firestoreAdd(pid, token, coll, obj) {
  await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/${coll}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fsFields(obj) }),
  })
}
const jamWita = d => (d.getUTCHours() + 8) % 24

const tg = v => new Date(v && v.__type === 'timestamp' ? v.value : (v || 0))
async function runChatMonitor(env, sekarang = new Date()) {
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const st = await firestoreGet(pid, token, 'settings/chat_monitor')
  const cfg = { batasMenit: 10, jamMulai: 8, jamSelesai: 21, ...(st?.fields ? parseFields(st.fields) : {}) }
  const semua = await firestoreListAll(pid, token, 'chat_status')
  const now = sekarang.getTime()
  const hasil = { dipindai: 0, dibalas: 0, flag: 0, eskalasi: 0 }
  let tokensPush = null, kJalur = null
  const ambilTokens = async () => tokensPush || (tokensPush = await firestoreListAll(pid, token, 'push_tokens'))
  const ambilJalur = async () => kJalur || (kJalur = await konteksJalur(pid, token))
  const profilCache = {}
  const profilStaf = async uid => {
    if (uid in profilCache) return profilCache[uid]
    const u = await firestoreGet(pid, token, `users/${uid}`)
    const p = u?.fields ? parseFields(u.fields) : null
    const tk = Object.values(await ambilTokens()).find(t => t.uid === uid)   // data dari Portal (lebih lengkap) bila ada
    return (profilCache[uid] = p || tk ? { ...(p || {}), ...(tk ? { role: tk.role, divisi: tk.divisi, divisions: tk.divisions, merangkapProduction: tk.merangkapProduction, lokasiId: tk.lokasiId || p?.lokasiId, lokasiTipe: tk.lokasiTipe || p?.lokasiTipe } : {}) } : null)
  }

  for (const [id, c] of Object.entries(semua)) {
    const aktif = c.lastActivityAt && tg(c.lastActivityAt) > tg(c.lastScanAt)
    const ubah = {}
    let menunggu = !!c.menunggu, sejak = c.menungguSejak ? tg(c.menungguSejak) : null, eskalasi = c.eskalasi || 0
    if (aktif || menunggu) {
      // pesan baru sejak pindai terakhir
      const dari = tg(c.lastScanAt).toISOString()
      const r = await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/chat_messages/${id}:runQuery`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'messages' }],
          where: { fieldFilter: { field: { fieldPath: 'createdAt' }, op: 'GREATER_THAN', value: { timestampValue: dari } } },
          orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'ASCENDING' }], limit: 200 } }),
      })
      const rows = r.ok ? (await r.json()).filter(x => x.document) : []
      hasil.dipindai++
      let terakhir = null
      for (const row of rows) {
        const d = row.document, m = parseFields(d.fields || {}), msgId = d.name.split('/').pop()
        const at = new Date(d.fields.createdAt?.timestampValue || 0)
        terakhir = at
        if (m.senderRole === 'customer') {
          if (!menunggu) { menunggu = true; sejak = at; eskalasi = 0 }
          continue
        }
        if (m.type === 'progress' || m.type === 'system' || m.senderRole === 'system' || !m.senderId) continue
        // pesan staf
        ubah.lastStaffMsgAt = at; ubah.lastStaffUid = m.senderId || ''; ubah.lastStaffNama = m.senderName || ''
        if (menunggu && sejak) {
          await firestoreAdd(pid, token, 'chat_respon', {
            token: id, jenis: c.jenis || '', orderId: c.orderId || '', orderNumber: c.orderNumber || '', division: c.division || '',
            lokasiId: c.lokasiId || '', lokasiNama: c.lokasiNama || '', customerName: c.customerName || '',
            staffUid: m.senderId || '', staffNama: m.senderName || '', staffRole: m.senderRole || '',
            customerAt: sejak, balasAt: at, detik: Math.max(0, Math.round((at - sejak) / 1000)), bulan: new Date(at.getTime() + 8 * 3600e3).toISOString().slice(0, 7),
          })
          hasil.dibalas++
          menunggu = false; sejak = null; eskalasi = 0
        }
        // balasan dari staf di luar jalurnya (mis. admin divisi membalas customer cabang orang lain)
        try {
          const jalur = jalurChatW(c.division || '', c.lokasiId || '', await ambilJalur())
          const pf = await profilStaf(m.senderId)
          if (pf && pf.role !== 'owner' && !penjawabCocok(pf, jalur)) {
            const ok = await firestoreCreateOnce(pid, token, 'chat_flags', `${id}_${msgId}_jalur`, {
              chatToken: id, orderId: c.orderId || null, orderNumber: c.orderNumber || '', division: c.division || '', lokasiId: c.lokasiId || '',
              staffId: m.senderId || '', staffName: m.senderName || '', staffRole: m.senderRole || '', messageText: String(m.text || (m.type === 'image' ? '📷 Gambar' : m.fileName || '')).slice(0, 2000),
              flagReason: `Membalas customer di luar jalurnya (seharusnya ${jalur.label})`, flagType: 'suspicious', reviewed: false, sumber: 'server', createdAt: at,
            })
            if (ok) hasil.flag++
          }
        } catch (e) { console.error('cek jalur', e.message) }
        const alasan = m.type === 'text' || m.text ? cekCuriga(m.text) : null
        if (alasan) {
          const ok = await firestoreCreateOnce(pid, token, 'chat_flags', `${id}_${msgId}`, {
            chatToken: id, orderId: c.orderId || null, orderNumber: c.orderNumber || '', division: c.division || '', lokasiId: c.lokasiId || '', staffId: m.senderId || '', staffName: m.senderName || '',
            staffRole: m.senderRole || '', messageText: String(m.text || '').slice(0, 2000), flagReason: alasan, flagType: 'suspicious',
            reviewed: false, sumber: 'server', createdAt: at,
          })
          if (ok) hasil.flag++
        }
      }
      ubah.lastScanAt = terakhir && terakhir > tg(c.lastScanAt) ? terakhir : new Date(Math.max(tg(c.lastScanAt).getTime(), now - 60e3))
    }
    // pengingat bertingkat (hanya jam kerja WITA)
    if (menunggu && sejak) {
      // chat yang masuk di luar jam kerja dihitung mulai jam buka hari ini
      const wita = new Date(now + 8 * 3600e3)
      const buka = Date.UTC(wita.getUTCFullYear(), wita.getUTCMonth(), wita.getUTCDate(), cfg.jamMulai) - 8 * 3600e3
      const menit = (now - Math.max(sejak.getTime(), buka)) / 60000, jam = jamWita(sekarang)
      const jamKerja = jam >= cfg.jamMulai && jam < cfg.jamSelesai
      const tahap = menit >= cfg.batasMenit * 3 ? 2 : menit >= cfg.batasMenit ? 1 : 0
      if (jamKerja && tahap > eskalasi) {
        const jalur = jalurChatW(c.division || '', c.lokasiId || '', await ambilJalur())
        const tk = Object.entries(await ambilTokens()).filter(([, t]) => tahap === 2 ? t.role === 'owner' : penjawabCocok(t, jalur))
        const lama = menit >= 120 ? `${Math.round(menit / 60)} jam` : `${Math.round(menit)} menit`
        if (tk.length) await kirimPush(env, tk, {
          title: tahap === 2 ? `🚨 ${lama} belum dibalas` : `⏰ Chat belum dibalas ${lama}`,
          body: `${c.customerName || 'Customer'}${c.orderNumber ? ' · ' + c.orderNumber : c.jenis === 'konsultasi' ? ' · konsultasi' : ''}${sejak.getTime() < buka ? ' (masuk di luar jam kerja)' : ''}`,
          url: c.orderId ? `https://adhiitmuh.github.io/custom-order-harmoni/order.html?id=${c.orderId}#chat` : 'https://adhiitmuh.github.io/custom-order-harmoni/inbox.html',
          tag: 'ingat-' + id,
        }).catch(() => {})
        eskalasi = tahap; hasil.eskalasi++
      }
    }
    if (menunggu !== !!c.menunggu) ubah.menunggu = menunggu
    if (String(sejak ? sejak.toISOString() : '') !== String(c.menungguSejak ? tg(c.menungguSejak).toISOString() : '')) ubah.menungguSejak = sejak
    if (eskalasi !== (c.eskalasi || 0)) ubah.eskalasi = eskalasi
    if (Object.keys(ubah).length) await firestorePatch(pid, token, `chat_status/${id}`, ubah).catch(e => console.error(e.message))
    // bersihkan chat yang sudah lama sepi
    if (!menunggu && c.lastActivityAt && now - tg(c.lastActivityAt).getTime() > 45 * 864e5) await firestoreDeleteDoc(pid, token, `chat_status/${id}`)
  }
  return hasil
}


// ════════════════════════════════════════════════════════════════════════════
// JALUR BALAS CHAT — sama dengan js/jalurChat.js (keputusan Owner Des 2026)
// ════════════════════════════════════════════════════════════════════════════
const CHAT_PUSAT_KE_DIVISI_DEFAULT = ['jersey', 'konveksi', 'sablon', 'medali-pin', 'pin-fiber']
async function konteksJalur(pid, token) {
  const [divisions, lokasi] = await Promise.all([firestoreListAll(pid, token, 'divisions'), firestoreListAll(pid, token, 'lokasi')])
  return { divisions, lokasi }
}
function jalurChatW(division, lokasiId, k) {
  const lok = lokasiId ? k.lokasi[lokasiId] : null
  const pusat = !lok || !lok.tipe || lok.tipe === 'pusat'
  const nm = x => String(x || '').trim().toLowerCase()
  if (!pusat) {
    const dp = lok.divisiPemilik
    const milik = !!dp && !!division && (dp === division || (!!nm(k.divisions[dp]?.pemilik) && nm(k.divisions[dp]?.pemilik) === nm(k.divisions[division]?.pemilik)))
    return milik ? { ke: 'divisi', division, lokasiId, label: `admin divisi ${k.divisions[division]?.label || division}` }
                 : { ke: 'lokasi', division, lokasiId, label: `CS/Kepala Cabang ${lok.nama || lokasiId}` }
  }
  const d = k.divisions[division]
  const keDiv = division && (d && typeof d.chatPusatKeDivisi === 'boolean' ? d.chatPusatKeDivisi : CHAT_PUSAT_KE_DIVISI_DEFAULT.includes(division))
  return keDiv ? { ke: 'divisi', division, lokasiId: lokasiId || '', label: `admin divisi ${d?.label || division}` } : { ke: 'pusat', division, lokasiId: lokasiId || '', label: 'CS pusat' }
}
// p = profil staf {role, divisi, divisions, lokasiId, lokasiTipe}. CS dengan divisions = admin divisi itu.
function penjawabCocok(p, jalur) {
  if (!p) return false
  if (p.role === 'owner') return true
  const divs = (p.divisions || []).filter(Boolean)
  if (jalur.ke === 'divisi') {
    if (p.role === 'divisi') return (divs.length ? divs : [p.divisi]).includes(jalur.division)
    return p.role === 'cs' && divs.includes(jalur.division)
  }
  if (jalur.ke === 'lokasi') return ['cs', 'manager'].includes(p.role) && !!p.lokasiId && p.lokasiId === jalur.lokasiId
  const diPusat = p.lokasiTipe ? p.lokasiTipe === 'pusat' : !p.lokasiId
  return (p.role === 'cs' && diPusat && !(p.merangkapProduction && divs.length)) || (p.role === 'manager' && diPusat)
}

// ── ARSIP WHATSAPP (Coexistence: nomor tetap dipakai di aplikasi WA Business + salinan ke sistem) ──
// Meta mengirim salinan setiap pesan (masuk dari customer, keluar dari HP/WA Web toko, riwayat 6 bulan)
// ke /wa/webhook. Worker HANYA menyimpan — tidak pernah mengirim WA. Data khusus Owner:
//   wa_chat/{pnid}_{customer}  ringkasan percakapan     wa_pesan/{m<hash wamid>}  isi pesan (tidak bisa dihapus admin)
//   wa_nomor/{pnid}            nomor toko tersambung      wa_rahasia/{wabaId}        token bisnis (rules: tertutup)
//   wa_log/{auto}              account_update             media → R2 BACKUP_BUCKET  wa-media/{pnid}/{docId}
// Secret Cloudflare: WA_APP_SECRET (verifikasi tanda tangan & tukar kode), WA_VERIFY_TOKEN (verifikasi webhook),
// WA_TOKEN opsional (token system user permanen). App ID & Configuration ID di settings/wa_meta (bukan rahasia).
const WA_GRAPH = 'v27.0'
const WA_MEDIA_MAKS = 16 * 1024 * 1024
const waDigit = s => String(s || '').replace(/\D/g, '')
const waIdAman = s => String(s || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
const waChatId = (pnid, cust) => waIdAman(pnid) + '_' + waIdAman(cust)
const waDocId = async wamid => 'm' + (await sha256Hex(String(wamid))).slice(0, 40)
const waDocName = (pid, path) => `projects/${pid}/databases/(default)/documents/${path}`

function waVerifikasi(url, env) {
  if (!env.WA_VERIFY_TOKEN) return new Response('WA_VERIFY_TOKEN belum dipasang', { status: 503 })
  const p = url.searchParams
  if (p.get('hub.mode') === 'subscribe' && p.get('hub.verify_token') === env.WA_VERIFY_TOKEN && p.get('hub.challenge'))
    return new Response(p.get('hub.challenge'), { headers: { 'Content-Type': 'text/plain' } })
  return new Response('Forbidden', { status: 403 })
}
async function waTandaTanganSah(buf, sig, secret) {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(sig || ''); if (!m) return false
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const hex = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, buf))].map(b => b.toString(16).padStart(2, '0')).join('')
  const b = m[1].toLowerCase(); let d = 0
  for (let i = 0; i < 64; i++) d |= hex.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}
async function handleWaWebhook(request, env, ctx) {
  if (!env.WA_APP_SECRET) return new Response('WA_APP_SECRET belum dipasang', { status: 503 })
  const buf = await request.arrayBuffer()
  if (!await waTandaTanganSah(buf, request.headers.get('X-Hub-Signature-256'), env.WA_APP_SECRET)) return new Response('Tanda tangan tidak sah', { status: 401 })
  let body; try { body = JSON.parse(new TextDecoder().decode(buf)) } catch { return new Response('JSON tidak valid', { status: 400 }) }
  ctx.waitUntil(prosesWaWebhook(body, env).catch(e => console.error('wa-webhook', e)))
  return new Response('OK')
}

// Tanda bahaya pada pesan KELUAR (dari admin): pola curiga + nomor/rekening yang bukan milik toko
const POLA_REK = /\b(bca|bri|bni|mandiri|bsi|btn|cimb|permata|danamon|jago|seabank|blu|dana|ovo|gopay|shopeepay|rek(ening)?|norek|no\.?\s*rek|a\.?n\.?)\b/i
function waTandaBahaya(teks, putih) {
  let t = String(teks || '')
  if (!t.trim()) return null
  const angkaPutih = (putih || []).map(waDigit).filter(x => x.length >= 6)
  const bersih = t.replace(/[\d][\d\s.-]{5,}\d/g, s => { const d = waDigit(s); return angkaPutih.some(p => d.includes(p) || p.includes(d)) ? ' ' : s })
  const a = cekCuriga(bersih); if (a) return a
  if (POLA_REK.test(bersih) && /\d{8,}/.test(bersih.replace(/[\s.-]/g, ''))) return 'Menyebut rekening / e-wallet yang bukan rekening resmi'
  if (/\b(cash|tunai|bayar\s*(langsung|ke\s*saya|ke\s*aku)|cod\s*(ke|sama)\s*(saya|aku))\b/i.test(bersih)) return 'Ajakan bayar tunai / langsung ke admin'
  return null
}
// "… - Rina" / "~Rina" di akhir pesan keluar = tanda tangan admin (satu nomor dipakai beberapa admin)
const waTtd = teks => (/(?:^|\s)[-~–—]\s*([A-Za-z][A-Za-z.]{1,19})\s*$/.exec(String(teks || '').trim()) || [])[1] || ''

function waIsiPesan(m) {
  const t = m.type || ''
  const o = m[t] || {}
  const media = ['image', 'video', 'audio', 'document', 'sticker'].includes(t) ? { id: o.id || '', mime: o.mime_type || '', nama: o.filename || '', caption: o.caption || '' } : null
  let teks = ''
  if (t === 'text') teks = o.body || ''
  else if (media) teks = o.caption || ''
  else if (t === 'location') teks = `📍 ${o.name || ''} ${o.address || ''} (${o.latitude},${o.longitude})`.trim()
  else if (t === 'contacts') teks = '👤 Kontak: ' + (m.contacts || []).map(c => (c.name?.formatted_name || '') + ' ' + (c.phones || []).map(p => p.phone).join('/')).join(', ')
  else if (t === 'reaction') teks = (o.emoji || '') + ' (reaksi)'
  else if (t === 'button') teks = m.button?.text || ''
  else if (t === 'interactive') teks = o.button_reply?.title || o.list_reply?.title || o.nfm_reply?.body || ''
  else if (t === 'order') teks = '🛒 Pesanan katalog: ' + (o.product_items || []).map(p => `${p.product_retailer_id} ×${p.quantity}`).join(', ')
  else if (t === 'unsupported') teks = '[jenis pesan tidak didukung]'
  return { tipe: t, teks: String(teks).slice(0, 8000), media }
}

async function waToken(env, pid, token, wabaId) {
  if (env.WA_TOKEN) return env.WA_TOKEN
  const d = wabaId ? await firestoreGet(pid, token, `wa_rahasia/${waIdAman(wabaId)}`) : null
  return d?.fields ? parseFields(d.fields).token : ''
}
async function waGraph(path, tokenWa, opts = {}) {
  const r = await fetch(`https://graph.facebook.com/${WA_GRAPH}/${path}`, { ...opts, headers: { Authorization: `Bearer ${tokenWa}`, ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || j.error) throw new Error(j.error?.message || ('HTTP ' + r.status))
  return j
}
async function firestoreCommit(pid, token, writes) {
  for (let i = 0; i < writes.length; i += 400) {
    const r = await fetch(`https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents:commit`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: writes.slice(i, i + 400) }),
    })
    if (!r.ok) throw new Error('commit: ' + (await r.text()).slice(0, 300))
  }
}
const waTulis = (pid, path, obj, transforms) => ({
  update: { name: waDocName(pid, path), fields: fsFields(obj) },
  updateMask: { fieldPaths: Object.keys(obj).map(k => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : '`' + k + '`') },
  ...(transforms?.length ? { updateTransforms: transforms } : {}),
})
// Satu dokumen hanya ditulis sekali per commit: gabungkan field, mask & transform (yang terakhir menang; max/min digabung)
function waGabungTulis(writes) {
  const per = new Map()
  for (const w of writes) {
    const n = w.update.name, g = per.get(n)
    if (!g) { per.set(n, { update: { name: n, fields: { ...w.update.fields } }, updateMask: { fieldPaths: [...w.updateMask.fieldPaths] }, updateTransforms: [...(w.updateTransforms || [])] }); continue }
    Object.assign(g.update.fields, w.update.fields)
    g.updateMask.fieldPaths = [...new Set([...g.updateMask.fieldPaths, ...w.updateMask.fieldPaths])]
    for (const t of w.updateTransforms || []) {
      const ada = g.updateTransforms.find(x => x.fieldPath === t.fieldPath && !!x.maximum === !!t.maximum)
      if (!ada) g.updateTransforms.push(t)
      else if (t.maximum) ada.maximum.integerValue = String(Math.max(+ada.maximum.integerValue, +t.maximum.integerValue))
      else if (t.minimum) ada.minimum.integerValue = String(Math.min(+ada.minimum.integerValue, +t.minimum.integerValue))
    }
  }
  return [...per.values()].map(w => w.updateTransforms.length ? w : { update: w.update, updateMask: w.updateMask })
}
const waMax = (f, n) => ({ fieldPath: f, maximum: { integerValue: String(Math.round(n)) } })
const waMin = (f, n) => ({ fieldPath: f, minimum: { integerValue: String(Math.round(n)) } })

async function prosesWaWebhook(body, env) {
  if (body?.object !== 'whatsapp_business_account') return
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const metaDoc = await firestoreGet(pid, token, 'settings/wa_meta')
  const meta = metaDoc?.fields ? parseFields(metaDoc.fields) : {}
  const putihDasar = Array.isArray(meta.putih) ? meta.putih : []
  const pesan = [], chat = {}, lain = [], unduh = []
  const tambahChat = (id, dasar, isi) => {
    const c = chat[id] = chat[id] || { dasar: {}, max: {}, min: {}, live: null }
    Object.assign(c.dasar, dasar)
    for (const [k, v] of Object.entries(isi.max || {})) c.max[k] = Math.max(c.max[k] || 0, v)
    for (const [k, v] of Object.entries(isi.min || {})) c.min[k] = Math.min(c.min[k] ?? Infinity, v)
    if (isi.live && (!c.live || isi.live.lastAtMs >= c.live.lastAtMs)) c.live = isi.live
  }
  const catat = async (kt, m, arah, cust, namaWa, sumber) => {
    if (!m?.id || !cust) return
    const atMs = (+m.timestamp || Math.floor(Date.now() / 1000)) * 1000
    const chatId = waChatId(kt.pnid, cust)
    const dasarChat = { pnid: kt.pnid, nomorToko: kt.nomorToko, customer: String(cust), ...(namaWa ? { namaWa } : {}) }
    if (m.type === 'edit' || m.type === 'revoke') {
      const asli = m.edit?.original_message_id || m.revoke?.original_message_id; if (!asli) return
      const ubah = m.type === 'edit'
        ? { diedit: true, teksEdit: waIsiPesan(m.edit.message || {}).teks, editAtMs: atMs }
        : { ditarik: true, ditarikAtMs: atMs, ditarikOleh: arah === 'masuk' ? 'customer' : 'toko' }
      pesan.push(waTulis(pid, `wa_pesan/${await waDocId(asli)}`, { chatId, pnid: kt.pnid, customer: String(cust), wamid: asli, ...ubah }))
      tambahChat(chatId, dasarChat, { max: { lastAtMs: atMs, ...(ubah.ditarik ? { ditarikMs: atMs } : {}) } })
      return
    }
    const isi = waIsiPesan(m), docId = await waDocId(m.id)
    const placeholder = m.type === 'media_placeholder'
    const flag = arah === 'keluar' ? waTandaBahaya(isi.teks, [...putihDasar, kt.nomorToko]) : null
    const ttd = arah === 'keluar' ? waTtd(isi.teks) : ''
    const doc = { chatId, pnid: kt.pnid, nomorToko: kt.nomorToko, customer: String(cust), wamid: m.id, arah, sumber, atMs, at: new Date(atMs),
      ...(placeholder ? { placeholder: true } : { tipe: isi.tipe, teks: isi.teks, media: isi.media, adaFlag: !!flag, flag: flag || '', ttd }),
      ...(m.history_context?.status ? { statusRiwayat: m.history_context.status } : {}) }
    pesan.push(waTulis(pid, `wa_pesan/${docId}`, doc))
    if (isi.media?.id) unduh.push({ docId, mediaId: isi.media.id, pnid: kt.pnid, wabaId: kt.wabaId })
    tambahChat(chatId, dasarChat, {
      max: { lastAtMs: atMs, [arah === 'masuk' ? 'lastMasukMs' : 'lastKeluarMs']: atMs, ...(flag ? { flagMs: atMs } : {}) },
      min: { pertamaMs: atMs },
      live: sumber !== 'riwayat' && !placeholder ? { lastAtMs: atMs, lastTeks: (isi.teks || (isi.media ? '📎 ' + isi.tipe : '')).slice(0, 160), lastArah: arah } : null,
    })
  }
  for (const e of body.entry || []) for (const ch of e.changes || []) {
    const v = ch.value || {}, f = ch.field
    const kt = { pnid: v.metadata?.phone_number_id || '', nomorToko: v.metadata?.display_phone_number || '', wabaId: e.id || '' }
    if (f === 'account_update' || f === 'account_offboarded' || f === 'account_reconnected') {
      lain.push({ log: { field: f, wabaId: kt.wabaId, event: v.event || '', ringkas: JSON.stringify(v).slice(0, 1500), at: new Date() } }); continue
    }
    if (!kt.pnid) continue
    const tokoD = waDigit(kt.nomorToko)
    if (f === 'messages') {
      const nama = {}; (v.contacts || []).forEach(c => { nama[c.wa_id || c.user_id] = c.profile?.name || c.profile?.username || '' })
      for (const m of v.messages || []) { const c = m.from || m.from_user_id; await catat(kt, m, 'masuk', c, nama[c], 'langsung') }
      for (const m of v.message_echoes || []) await catat(kt, m, 'keluar', m.to || m.to_user_id, '', 'aplikasi')
    } else if (f === 'smb_message_echoes') {
      for (const m of v.message_echoes || []) await catat(kt, m, 'keluar', m.to || m.to_user_id, '', 'aplikasi')
    } else if (f === 'history') {
      for (const h of v.history || []) {
        if (h.errors?.length) { lain.push({ nomor: kt.pnid, ubah: { riwayatDitolak: true, riwayatError: String(h.errors[0].message || h.errors[0].title || '').slice(0, 300) } }); continue }
        for (const th of h.threads || []) for (const m of th.messages || []) await catat(kt, m, waDigit(m.from) === tokoD ? 'keluar' : 'masuk', th.id, '', 'riwayat')
        if (h.metadata?.progress != null) lain.push({ nomor: kt.pnid, max: { riwayatProgress: +h.metadata.progress || 0 } })
      }
      for (const m of v.message_echoes || []) { const kel = waDigit(m.from) === tokoD; await catat(kt, m, kel ? 'keluar' : 'masuk', kel ? (m.to || m.to_user_id) : (m.from || m.from_user_id), '', 'riwayat') }
    } else if (f === 'smb_app_state_sync') {
      for (const s of v.state_sync || []) {
        const c = s.contact || {}, id = c.phone_number || c.user_id; if (s.type !== 'contact' || !id) continue
        tambahChat(waChatId(kt.pnid, id), { pnid: kt.pnid, nomorToko: kt.nomorToko, customer: String(id), namaKontak: s.action === 'remove' ? '' : (c.full_name || c.first_name || c.username || '') }, {})
      }
    }
  }
  const writes = [...pesan]
  for (const [id, c] of Object.entries(chat)) {
    const d = { ...c.dasar, ...(c.live ? { lastTeks: c.live.lastTeks, lastArah: c.live.lastArah } : {}) }
    writes.push(waTulis(pid, `wa_chat/${id}`, d, [...Object.entries(c.max).map(([k, n]) => waMax(k, n)), ...Object.entries(c.min).filter(([, n]) => isFinite(n)).map(([k, n]) => waMin(k, n))]))
  }
  for (const x of lain) {
    if (x.nomor && x.ubah) writes.push(waTulis(pid, `wa_nomor/${waIdAman(x.nomor)}`, x.ubah))
    if (x.nomor && x.max) writes.push(waTulis(pid, `wa_nomor/${waIdAman(x.nomor)}`, {}, Object.entries(x.max).map(([k, n]) => waMax(k, n))))
  }
  await firestoreCommit(pid, token, waGabungTulis(writes))
  for (const x of lain) if (x.log) await firestoreAdd(pid, token, 'wa_log', x.log)
  // Unduh foto/dokumen segera (tautan media Meta hanya berlaku sementara); sisanya diunduh saat Owner membuka
  if (env.BACKUP_BUCKET) for (const u of unduh.slice(0, 15)) await waUnduhMedia(env, pid, token, u).catch(e => console.error('wa-media', e.message))
}

async function waUnduhMedia(env, pid, token, { docId, mediaId, pnid, wabaId }) {
  const tWa = await waToken(env, pid, token, wabaId); if (!tWa) throw new Error('token WA belum ada')
  const info = await waGraph(encodeURIComponent(mediaId), tWa)
  if (+info.file_size > WA_MEDIA_MAKS) { await firestorePatch(pid, token, `wa_pesan/${docId}`, { mediaTerlaluBesar: +info.file_size }); return null }
  const r = await fetch(info.url, { headers: { Authorization: `Bearer ${tWa}` } })
  if (!r.ok) throw new Error('unduh media HTTP ' + r.status)
  const isi = await r.arrayBuffer(); if (isi.byteLength > WA_MEDIA_MAKS) return null
  const key = `wa-media/${waIdAman(pnid)}/${docId}`
  await env.BACKUP_BUCKET.put(key, isi, { httpMetadata: { contentType: info.mime_type || 'application/octet-stream' } })
  await firestorePatch(pid, token, `wa_pesan/${docId}`, { mediaR2: key, mediaUkuran: isi.byteLength })
  return { key, isi, mime: info.mime_type }
}

async function waOwner(request, env) {
  const s = await staffDariRequest(request, env)
  return s?.role === 'owner' ? s : null
}
// Status pemasangan untuk halaman Arsip WA (tanpa membuka nilai rahasia)
async function handleWaStatus(request, env, url) {
  if (!await waOwner(request, env)) return json({ error: 'Khusus Owner' }, 403)
  return json({ appSecret: !!env.WA_APP_SECRET, verifyToken: !!env.WA_VERIFY_TOKEN, tokenTetap: !!env.WA_TOKEN, r2: !!env.BACKUP_BUCKET,
    webhookUrl: `${url.origin}/wa/webhook`, graph: WA_GRAPH })
}
// Selesai Embedded Signup (Owner menyambungkan nomor WA Business): tukar kode → token, langganan webhook, sinkron kontak & riwayat
async function handleWaSambung(request, env) {
  const owner = await waOwner(request, env); if (!owner) return json({ error: 'Khusus Owner' }, 403)
  if (!env.WA_APP_SECRET) return json({ error: 'WA_APP_SECRET belum dipasang di Cloudflare' }, 503)
  const b = await request.json().catch(() => null)
  const wabaId = waDigit(b?.wabaId), code = String(b?.code || '')
  let pnid = waDigit(b?.phoneNumberId)   // pada alur coexistence Meta bisa hanya mengirim waba_id → dicari di bawah
  if (!wabaId || !code || code.length > 2000) return json({ error: 'Data sambungan tidak lengkap (kode / WABA ID)' }, 400)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const metaDoc = await firestoreGet(pid, token, 'settings/wa_meta')
  const appId = metaDoc?.fields ? parseFields(metaDoc.fields).appId : ''
  if (!appId) return json({ error: 'App ID belum diisi di Arsip WA → Sambungkan' }, 400)
  const langkah = []
  try {
    const tk = await fetch(`https://graph.facebook.com/${WA_GRAPH}/oauth/access_token?` + new URLSearchParams({ client_id: appId, client_secret: env.WA_APP_SECRET, code }))
    const tj = await tk.json().catch(() => ({}))
    if (!tj.access_token) throw new Error('Tukar kode gagal: ' + (tj.error?.message || tk.status))
    await firestoreSet(pid, token, `wa_rahasia/${wabaId}`, fsFields({ token: tj.access_token, at: new Date(), oleh: owner.nama || owner.uid }))
    langkah.push('token')
    await waGraph(`${wabaId}/subscribed_apps`, tj.access_token, { method: 'POST' }); langkah.push('webhook')
    if (!pnid) {
      const daftar = (await waGraph(`${wabaId}/phone_numbers?fields=id,display_phone_number,is_on_biz_app`, tj.access_token)).data || []
      pnid = waDigit((daftar.find(x => x.is_on_biz_app) || daftar[0] || {}).id)
      if (!pnid) throw new Error('Nomor WhatsApp di akun ini tidak ditemukan')
    }
    const info = await waGraph(`${pnid}?fields=display_phone_number,verified_name,is_on_biz_app,platform_type`, tj.access_token)
    const ada = await firestoreGet(pid, token, `wa_nomor/${pnid}`)
    const lama = ada?.fields ? parseFields(ada.fields) : {}
    const data = { pnid, wabaId, nomor: info.display_phone_number || '', namaBisnis: info.verified_name || '', diAplikasi: info.is_on_biz_app === true, platform: info.platform_type || '',
      tersambungAt: new Date(), tersambungOleh: owner.nama || owner.uid, aktif: true }
    await firestorePatch(pid, token, `wa_nomor/${pnid}`, data)
    // Sinkron kontak & riwayat hanya boleh sekali per penyambungan (batas 24 jam setelah tersambung)
    for (const [jenis, kunci] of [['smb_app_state_sync', 'kontakReq'], ['history', 'riwayatReq']]) {
      if (lama[kunci] && lama.wabaId === wabaId) { langkah.push(kunci + ':sudah'); continue }
      try { const r = await waGraph(`${pnid}/smb_app_data`, tj.access_token, { method: 'POST', body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: jenis }) })
        await firestorePatch(pid, token, `wa_nomor/${pnid}`, { [kunci]: r.request_id || 'ok', [kunci + 'At']: new Date() }); langkah.push(kunci)
      } catch (e) { await firestorePatch(pid, token, `wa_nomor/${pnid}`, { [kunci + 'Error']: e.message.slice(0, 300) }); langkah.push(kunci + ':gagal ' + e.message) }
    }
    return json({ success: true, nomor: data.nomor, namaBisnis: data.namaBisnis, diAplikasi: data.diAplikasi, langkah })
  } catch (e) {
    return json({ error: e.message, langkah }, 502)
  }
}
// Ulangi sinkron yang gagal (masih dalam 24 jam setelah tersambung)
async function handleWaSinkron(request, env) {
  if (!await waOwner(request, env)) return json({ error: 'Khusus Owner' }, 403)
  const b = await request.json().catch(() => null), pnid = waDigit(b?.pnid)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const d = await firestoreGet(pid, token, `wa_nomor/${pnid}`); if (!d?.fields) return json({ error: 'Nomor tidak ditemukan' }, 404)
  const n = parseFields(d.fields), tWa = await waToken(env, pid, token, n.wabaId)
  const hasil = []
  for (const [jenis, kunci] of [['smb_app_state_sync', 'kontakReq'], ['history', 'riwayatReq']]) {
    if (n[kunci]) { hasil.push(kunci + ': sudah'); continue }
    try { const r = await waGraph(`${pnid}/smb_app_data`, tWa, { method: 'POST', body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: jenis }) })
      await firestorePatch(pid, token, `wa_nomor/${pnid}`, { [kunci]: r.request_id || 'ok', [kunci + 'At']: new Date(), [kunci + 'Error']: '' }); hasil.push(kunci + ': ok')
    } catch (e) { hasil.push(kunci + ': ' + e.message) }
  }
  return json({ success: true, hasil })
}
// Foto/dokumen/suara dari arsip (Owner): dari R2, atau diunduh dari Meta saat dibuka pertama kali
async function handleWaMedia(request, env, url) {
  if (!await waOwner(request, env)) return json({ error: 'Khusus Owner' }, 403)
  const id = url.searchParams.get('id') || ''
  if (!/^m[0-9a-f]{40}$/.test(id)) return json({ error: 'id tidak valid' }, 400)
  if (!env.BACKUP_BUCKET) return json({ error: 'Penyimpanan R2 belum ada' }, 503)
  const pid = env.FIREBASE_PROJECT_ID, token = await getFirebaseToken(env)
  const d = await firestoreGet(pid, token, `wa_pesan/${id}`); if (!d?.fields) return json({ error: 'Pesan tidak ditemukan' }, 404)
  const p = parseFields(d.fields)
  const kirim = (isi, mime) => new Response(isi, { headers: { ...CORS, 'Content-Type': mime || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' } })
  if (p.mediaR2) { const o = await env.BACKUP_BUCKET.get(p.mediaR2); if (o) return kirim(o.body, o.httpMetadata?.contentType) }
  if (!p.media?.id) return json({ error: 'Isi media tidak tersedia (riwayat lama > 14 hari tidak menyertakan file)' }, 404)
  const nom = await firestoreGet(pid, token, `wa_nomor/${waIdAman(p.pnid)}`)
  try {
    const u = await waUnduhMedia(env, pid, token, { docId: id, mediaId: p.media.id, pnid: p.pnid, wabaId: nom?.fields ? parseFields(nom.fields).wabaId : '' })
    if (!u) return json({ error: 'File terlalu besar (> 16 MB)' }, 413)
    return kirim(u.isi, u.mime)
  } catch (e) { return json({ error: 'Gagal mengambil file dari WhatsApp: ' + e.message }, 502) }
}

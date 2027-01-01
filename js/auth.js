import { auth, authDb, db, dataAuth } from './config.js'
import { onAuthStateChanged, signOut, signInWithCustomToken } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js'
import { doc, getDoc, setDoc, collection, query, orderBy, onSnapshot, limit, getDocs, where } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js'
import { DIVISION_META, DIVISIONS, timeAgo } from './utils.js'
import { pasangNavHp } from './mobile-nav.js?v=20261103b'

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/custom-order-harmoni/sw.js').catch(() => {})
}

const WORKER_URL = 'https://harmoni-order-api.adhiitmuh.workers.dev'

// Login ke project data (harmoni-custom-order) dengan custom token dari Worker.
// Worker memeriksa role di Portal, lalu menaruhnya sebagai klaim token yang dibaca
// Firestore Rules — role tidak bisa diakui sendiri oleh browser.
async function signInDataAuth(portalUser) {
  try {
    const idToken = await portalUser.getIdToken()
    const res = await fetch(`${WORKER_URL}/custom-token`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}` },
    })
    if (res.ok) {
      const { token } = await res.json()
      const cred = await signInWithCustomToken(dataAuth, token)
      return cred.user
    }
    if (res.status === 403) {
      await signOut(dataAuth).catch(() => {})
      return null
    }
  } catch (e) {
    console.warn('[auth] custom token gagal:', e)
  }
  // Worker tidak terjangkau: sesi data user yang sama (klaim masih berlaku) tetap dipakai
  const current = dataAuth.currentUser
  return current && !current.isAnonymous && current.uid === portalUser.uid ? current : null
}

// Promise supaya halaman bisa tunggu sesi data siap sebelum query Firestore
const escN = t => String(t ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')
export const dataAuthReady = Promise.race([
  new Promise(resolve => {
    const unsub = onAuthStateChanged(auth, (portalUser) => {
      unsub()
      if (!portalUser) { resolve(null); return }
      const current = dataAuth.currentUser
      if (current && current.uid === portalUser.uid) {
        // Sesi data milik user yang sama sudah ada: pakai langsung, perbarui role di latar belakang
        resolve(current)
        signInDataAuth(portalUser)
      } else {
        signInDataAuth(portalUser).then(resolve)
      }
    })
  }),
  new Promise(resolve => setTimeout(() => resolve(dataAuth.currentUser), 8000))
])

// requireAuth() menunggu ini sebelum menjalankan callback halaman, supaya query
// Firestore pertama sudah memakai sesi data (custom token).
export const firestoreReady = dataAuthReady

let _user = null
let _profile = null
let _notifInitialized = false
let _mentionCount = 0
let _divisions = null
let _divisionsPromise = null

function _staticDivisions() {
  return DIVISIONS.map((key, i) => ({ key, ...DIVISION_META[key], aktif: true, orderIndex: i }))
}

export function getActiveDivisions() {
  if (_divisions !== null) return Promise.resolve(_divisions)
  if (_divisionsPromise) return _divisionsPromise
  _divisionsPromise = dataAuthReady.then(async () => {
    try {
      const snap = await getDocs(collection(db, 'divisions'))
      if (snap.empty) return _staticDivisions()
      const divs = snap.docs
        .map(d => ({ key: d.id, ...d.data() }))
        .filter(d => d.aktif !== false)
        .sort((a, b) => (a.orderIndex || 0) - (b.orderIndex || 0))
      return divs.length ? divs : _staticDivisions()
    } catch {
      return _staticDivisions()
    }
  }).then(divs => {
    _divisions = divs
    _divisionsPromise = null
    return divs
  })
  return _divisionsPromise
}

export function invalidateDivisionsCache() {
  _divisions = null
  _divisionsPromise = null
}

export const getUser = () => _user
export const getProfile = () => _profile
export const canViewContact = (role) => role === 'owner'

export function hasProductionAccess(profile, division) {
  if (!profile) return false
  if (profile.role !== 'production') return false
  const userDivs = profile.divisions || []
  return userDivs.length === 0 || !division || userDivs.includes(division)
}

export function isDivisiOwner(profile) {
  return profile?.role === 'divisi'
}

// Daftar divisi milik Pemilik Divisi (bisa lebih dari satu; diatur Owner di Portal)
export function divisiSaya(profile) {
  if (profile?.role !== 'divisi') return []
  const dd = (profile.divisions || []).filter(Boolean)
  return dd.length ? dd : (profile.divisi ? [profile.divisi] : [])
}

export function isDivisiOwnerOf(profile, division) {
  return profile?.role === 'divisi' && !!division && divisiSaya(profile).includes(division)
}

export function canAccessDivisi(profile, division) {
  if (!profile) return false
  if (profile.role === 'owner' || profile.role === 'manager') return true
  if (isDivisiOwnerOf(profile, division)) return true
  return hasProductionAccess(profile, division)
}

// Filter order per role — dipakai di dashboard, orders, kalender, crm, laporan, production-sheet
// - Owner/data: semua
// - Production: hanya divisi yang di-assign
// - Divisi role: hanya divisi yang dimiliki
// - CS pusat + divisi: hanya divisi itu (semua lokasi)
// - CS pusat tanpa divisi: semua order
// - CS cabang/titik: hanya order dari lokasinya
// - Manager: hanya order dari lokasinya (jika di-assign)
// Query koleksi orders sesuai role. Pemilik Divisi wajib memfilter divisinya sendiri —
// Firestore Rules menolak query order tanpa filter itu (lihat firestore.rules).
export function ordersQuery(profile, ...constraints) {
  const dd = divisiSaya(profile)
  const filterDivisi = profile?.role === 'divisi' ? [dd.length > 1 ? where('division', 'in', dd) : where('division', '==', dd[0] || '-')] : []
  return query(collection(db, 'orders'), ...filterDivisi, ...constraints)
}

// Divisi produksi milik CS yang "merangkap production" (diatur di Portal); kosong = tidak merangkap
export function csRangkapDivisi(profile) {
  if (profile?.role !== 'cs') return []
  const rangkap = profile.merangkapProduction || profile.apps?.custom_order?.merangkapProduction === true
  if (!rangkap) return []
  return profile.apps?.custom_order?.divisions || profile.divisions || []
}

export function canSeeOrder(o, profile) {
  if (!profile || !o) return false
  if (profile.role === 'owner' || profile.role === 'data') return true
  if (profile.role === 'production') {
    return !profile.divisions?.length || profile.divisions.includes(o.division)
  }
  if (profile.role === 'divisi') {
    const dd = divisiSaya(profile)
    return !dd.length || dd.includes(o.division)
  }
  if (profile.role === 'cs') {
    // CS HQ (pusat): semua order — kecuali yang merangkap produksi, hanya order divisinya.
    // CS cabang/titik: hanya order lokasinya.
    const isPusat = !profile.lokasiTipe || profile.lokasiTipe === 'pusat'
    if (isPusat) {
      const divRangkap = csRangkapDivisi(profile)
      return !divRangkap.length || divRangkap.includes(o.division)
    }
    return !profile.lokasiId || o.lokasiId === profile.lokasiId
  }
  if (profile.role === 'manager') {
    return !profile.lokasiId || o.lokasiId === profile.lokasiId
  }
  return true
}

function showAccessDenied(msg) {
  document.body.innerHTML = `
    <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:14px;background:#f9fafb;font-family:sans-serif;text-align:center;padding:24px;">
      <div style="font-size:44px;">🚫</div>
      <div style="font-size:18px;font-weight:700;color:#034543;">Akses Tidak Diizinkan</div>
      <div style="color:#6b7280;max-width:320px;">${msg}</div>
      <a href="https://adhiitmuh.github.io/harmoni-indonesia/" style="margin-top:8px;color:#034543;font-weight:600;text-decoration:none;">← Kembali ke Portal</a>
    </div>`
}

let _callbackFired = false

export function requireAuth(callback) {
  // ── Optimistic render: render sidebar immediately from sessionStorage ──
  // Fire the page callback only after firestoreReady so the data session (custom token)
  // exists before any Firestore query runs (fixes "Missing or insufficient permissions").
  const cachedUid = sessionStorage.getItem('harmoni_uid')
  if (cachedUid) {
    const cached = sessionStorage.getItem(`profile_${cachedUid}`)
    if (cached) {
      try {
        _profile = JSON.parse(cached)
        renderSidebar(_profile)
        firestoreReady.then(() => {
          if (!_callbackFired) {
            _callbackFired = true
            callback(_profile)
          }
        })
      } catch { /* fall through */ }
    }
  }

  // ── Background auth verification ──
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      sessionStorage.removeItem('harmoni_uid')
      window.location.href = 'index.html'
      return
    }
    // If a different user is now logged in, clear stale cache
    if (cachedUid && cachedUid !== user.uid) sessionStorage.clear()
    sessionStorage.setItem('harmoni_uid', user.uid)
    _user = user

    try {
      const snap = await getDoc(doc(authDb, 'users', user.uid))
      const data = snap.exists() ? snap.data() : null

      if (!data || !data.aktif) {
        showAccessDenied('Akun belum diaktifkan. Hubungi admin.')
        return
      }

      let appRole, appDivisions = [], appDivisi = ''
      if (data.role === 'owner') {
        appRole = 'owner'
      } else {
        const appAccess = data.apps?.custom_order
        if (!appAccess?.akses) {
          showAccessDenied('Akun ini tidak memiliki akses ke Harmoni Custom Order.')
          return
        }
        appRole = appAccess.role || 'cs'
        // Divisi tim produksi diatur di Portal Utama (apps.custom_order.divisions)
        appDivisions = appAccess.divisions || []
        // Divisi pemilik (role=divisi) — satu divisi yang dimiliki
        appDivisi = appAccess.divisi || data.divisi || ''
      }

      const fresh = { id: snap.id, ...data, name: data.nama || user.email, role: appRole, divisions: appDivisions, divisi: appDivisi,
                      merangkapProduction: appRole !== 'owner' && data.apps?.custom_order?.merangkapProduction === true }

      const dataUser = await dataAuthReady

      // Fetch lokasiId + divisions fallback dari operational db (harmoni-custom-order)
      try {
        const opSnap = await getDoc(doc(db, 'users', snap.id))
        if (opSnap.exists()) {
          const op = opSnap.data()
          if (op.lokasiId) fresh.lokasiId = op.lokasiId
          if (op.lokasiNama) fresh.lokasiNama = op.lokasiNama
          if (op.lokasiTipe) fresh.lokasiTipe = op.lokasiTipe
          // Pakai divisions dari db sebagai fallback kalau portal tidak ada divisions (untuk CS)
          if (!fresh.divisions?.length && op.divisions?.length) fresh.divisions = op.divisions
        }
      } catch {}

      sessionStorage.setItem(`profile_${snap.id}`, JSON.stringify(fresh))

      // Salin nama & role ke users/{uid} di harmoni-custom-order (dipakai daftar staff / @mention).
      // Hak akses di Rules diambil dari klaim custom token, bukan dari dokumen ini.
      const roleDoc = { role: appRole, branch: data.branch || '', name: data.nama || user.email, email: data.email || user.email || '', divisi: appDivisi || '' }
      await setDoc(doc(db, 'users', snap.id), roleDoc, { merge: true }).catch(() => {})
      fresh.sesiAman = !!dataUser && !dataUser.isAnonymous

      // Data yang ditambahkan halaman ke profil (mis. izinHarga di Daftar Harga) jangan hilang saat profil diperbarui
      if (_profile?.izinHarga && !fresh.izinHarga) fresh.izinHarga = _profile.izinHarga
      _profile = fresh
      renderSidebar(fresh)
      // Pre-fetch divisions in background; re-render sidebar when done so dynamic divs appear
      getActiveDivisions().then(() => renderSidebar(fresh)).catch(() => {})

      if (!_notifInitialized) {
        _notifInitialized = true
        initNotifications(fresh)
      }

      // Only fire callback if optimistic render didn't already run it
      if (!_callbackFired) {
        _callbackFired = true
        callback(fresh)
      }
    } catch {
      if (!_callbackFired) {
        _callbackFired = true
        _profile = { id: user.uid, name: user.email, role: 'cs' }
        renderSidebar(_profile)
        callback(_profile)
      }
    }
  })
}

export function renderSidebar(profile) {
  setTimeout(() => perbaruiBadgeTagihan(profile).catch(() => {}), 50)
  pasangNavHp()   // bar atas + menu laci untuk layar HP
  const el = document.getElementById('sidebar')
  if (!el) return
  const page = location.pathname.split('/').pop()
  const params = new URLSearchParams(location.search)
  const activeDiv = params.get('div')

  // Divisi collapse state: expanded on knowledge.html, otherwise remember last state
  const onKnowledge = page === 'knowledge.html'
  const divisiOpen = onKnowledge
    ? true
    : localStorage.getItem('sidebar_divisi_open') !== 'false'

  const isDivisi = profile.role === 'divisi'
  const activeDivs = _divisions || _staticDivisions()

  // For divisi role: only show their own division in sidebar
  const divSaya = divisiSaya(profile)
  const sidebarDivs = isDivisi && divSaya.length
    ? activeDivs.filter(d => divSaya.includes(d.key))
    : activeDivs

  const divLinks = sidebarDivs.map(d => `
    <a href="knowledge.html?div=${d.key}" class="sidebar-link ${onKnowledge && activeDiv === d.key ? 'active' : ''}">
      <span class="icon">${d.icon}</span>${d.label}
    </a>`).join('')

  const roleLabel = { owner:'OWNER', manager:'MANAGER', cs:'CS', production:'PRODUKSI', data:'DATA', divisi:'PEMILIK DIVISI' }[profile.role] || (profile.role||'').toUpperCase()

  el.innerHTML = `
    <div class="sidebar-nav">
    <div class="sidebar-logo">
      <img src="img/logo-beige.png" alt="harmoni" style="width:110px;display:block;margin-bottom:4px">
      <div class="brand-sub">ORDER SYSTEM</div>
    </div>

    <div class="sidebar-section">
      <div class="sidebar-label">MENU</div>
      <a href="dashboard.html" class="sidebar-link ${page==='dashboard.html'?'active':''}">
        <span class="icon">📊</span>Dashboard
      </a>
    </div>

    <div class="sidebar-section">
      <div class="sidebar-label">PESANAN</div>
      ${isDivisi && divSaya.length ? `
      <a href="orders.html${divSaya.length === 1 ? '?div=' + divSaya[0] : ''}" class="sidebar-link ${page==='orders.html'?'active':''}">
        <span class="icon">📋</span>Order Divisi Saya
      </a>` : `
      <a href="orders.html" class="sidebar-link ${page==='orders.html'?'active':''}">
        <span class="icon">📋</span>Semua Order
      </a>`}
      ${['owner', 'manager', 'cs'].includes(profile.role) ? `
      <a href="tagihan.html" class="sidebar-link ${page==='tagihan.html'?'active':''}">
        <span class="icon">💳</span>Tagihan<span id="tagihanBadge" class="mention-badge" style="display:none;background:#ef4444"></span>
      </a>
      <a href="order-ulang.html" class="sidebar-link ${page==='order-ulang.html'?'active':''}">
        <span class="icon">🔁</span>Order Ulang
      </a>` : ''}
      ${!isDivisi && profile.role !== 'production' && profile.role !== 'data' ? `
      <a href="new-order.html" class="sidebar-link ${page==='new-order.html'?'active':''}">
        <span class="icon">＋</span>Order Baru
      </a>` : ''}
      ${(profile.role==='manager'||profile.role==='owner'||profile.role==='divisi') ? `
      <a href="orders.html?approval=promo" class="sidebar-link">
        <span class="icon">🔑</span>Approval Harga
      </a>` : ''}
    </div>

    <div class="sidebar-section">
      <button id="divisiToggle" onclick="sidebarToggleDivisi()" style="display:flex;align-items:center;justify-content:space-between;width:100%;background:none;border:none;cursor:pointer;padding:0 8px;margin-bottom:3px">
        <span class="sidebar-label" style="margin-bottom:0">DIVISI</span>
        <span id="divisiArrow" style="font-size:9px;color:var(--beige);opacity:.35;transition:transform .2s;transform:rotate(${divisiOpen?'90':'0'}deg)">▶</span>
      </button>
      <div id="divisiLinks" style="display:${divisiOpen?'':'none'}">
        ${divLinks}
      </div>
    </div>

    <div class="sidebar-section">
      <div class="sidebar-label">PRODUKSI</div>
      <a href="kalender.html" class="sidebar-link ${page==='kalender.html'?'active':''}">
        <span class="icon">📅</span>Kalender Produksi
      </a>
      ${!isDivisi || divSaya.includes('bordir') || divSaya.includes('papan-nama') ? `
      <a href="production-sheet.html" class="sidebar-link ${page==='production-sheet.html'?'active':''}">
        <span class="icon">🗂️</span>Papan Nama Sheet
      </a>` : ''}
      ${['owner', 'manager'].includes(profile.role) || (isDivisi && divSaya.includes('jersey')) ? `
      <a href="bonus-jersey.html" class="sidebar-link ${page==='bonus-jersey.html'?'active':''}">
        <span class="icon">👕</span>Hitung Baju Jersey
      </a>` : ''}
      ${['owner', 'cs', 'production'].includes(profile.role) ? `
      <a href="upah-penjahit.html" class="sidebar-link ${page==='upah-penjahit.html'?'active':''}">
        <span class="icon">🧵</span>Upah Penjahit
      </a>` : ''}
      ${isDivisi ? `
      <a href="laporan-chat.html" class="sidebar-link ${page==='laporan-chat.html'?'active':''}">
        <span class="icon">📊</span>Laporan Chat
      </a>` : ''}
    </div>

    ${!isDivisi && (profile.role === 'owner' || profile.role === 'manager' || profile.role === 'cs') ? `
    <div class="sidebar-section">
      <div class="sidebar-label">KOMUNIKASI</div>
      <a href="inbox.html" class="sidebar-link ${page==='inbox.html'?'active':''}">
        <span class="icon">💬</span>Chat Inbox
        <span id="inboxBadge" style="display:none;background:#ef4444;color:#fff;font-size:10px;font-weight:700;padding:1px 5px;border-radius:999px;min-width:16px;text-align:center">0</span>
        <span id="mentionBadge" title="Mention untuk Anda di Chat Internal" style="display:${_mentionCount > 0 ? '' : 'none'};background:#7c3aed" class="mention-badge">@${_mentionCount > 9 ? '9+' : _mentionCount}</span>
      </a>
      ${profile.role === 'owner' ? `
      <a href="audit-chat.html" class="sidebar-link ${page==='audit-chat.html'?'active':''}">
        <span class="icon">🚩</span>Audit Chat
      </a>
      <a href="cek-customer.html" class="sidebar-link ${page==='cek-customer.html'?'active':''}">
        <span class="icon">🎲</span>Cek Customer
      </a>
      <a href="arsip-wa.html" class="sidebar-link ${page==='arsip-wa.html'?'active':''}">
        <span class="icon">📱</span>Arsip WA
      </a>
      <a href="barang-dicari.html" class="sidebar-link ${page==='barang-dicari.html'?'active':''}">
        <span class="icon">🔎</span>Barang Dicari
      </a>` : ''}
      ${['owner', 'manager'].includes(profile.role) ? `
      <a href="laporan-chat.html" class="sidebar-link ${page==='laporan-chat.html'?'active':''}">
        <span class="icon">📊</span>Laporan Chat
      </a>` : ''}
    </div>` : ''}

    ${profile.role === 'owner' || isDivisi || ['manager', 'cs'].includes(profile.role) ? `
    <div class="sidebar-section">
      <div class="sidebar-label">KEUANGAN</div>
      ${['owner', 'manager', 'cs'].includes(profile.role) || isDivisi ? `
      <a href="kas-cabang.html" class="sidebar-link ${page==='kas-cabang.html'?'active':''}">
        <span class="icon">🧾</span>Kas Cabang
      </a>` : ''}
      ${isDivisi ? `
      <a href="hak-saya.html" class="sidebar-link ${page==='hak-saya.html'?'active':''}">
        <span class="icon">💰</span>Hak Saya
      </a>` : ''}
      ${['owner', 'manager', 'cs'].includes(profile.role) ? `
      <a href="laporan-harian.html" class="sidebar-link ${page==='laporan-harian.html'?'active':''}">
        <span class="icon">🧾</span>Laporan Harian
      </a>` : ''}
      ${['owner', 'manager', 'cs'].includes(profile.role) ? `
      <a href="komisi.html" class="sidebar-link ${page==='komisi.html'?'active':''}">
        <span class="icon">🏆</span>Target & Komisi
      </a>` : ''}
      ${['owner', 'manager'].includes(profile.role) ? `
      <a href="laporan-harga.html" class="sidebar-link ${page==='laporan-harga.html'?'active':''}">
        <span class="icon">🏷️</span>Laporan Harga
      </a>` : ''}
      ${profile.role === 'owner' ? `
      <a href="kewajiban-pemilik.html" class="sidebar-link ${page==='kewajiban-pemilik.html'?'active':''}">
        <span class="icon">🤝</span>Kewajiban Pemilik
      </a>
      <a href="cocokkan-mutasi.html" class="sidebar-link ${page==='cocokkan-mutasi.html'?'active':''}">
        <span class="icon">🔎</span>Cocokkan Mutasi
      </a>
      <a href="laba.html" class="sidebar-link ${page==='laba.html'?'active':''}">
        <span class="icon">💹</span>Laba & Komplain
      </a>
      <a href="analisa-penjualan.html" class="sidebar-link ${page==='analisa-penjualan.html'?'active':''}">
        <span class="icon">📈</span>Analisa Penjualan
      </a>` : ''}
      ${profile.role === 'owner' || isDivisi ? `
      <a href="laporan.html" class="sidebar-link ${page==='laporan.html'?'active':''}">
        <span class="icon">📊</span>${isDivisi ? 'Laporan Kewajiban' : 'Laporan Keuangan'}
      </a>` : ''}
      ${profile.role === 'owner' ? `
      <a href="crm.html" class="sidebar-link ${page==='crm.html'?'active':''}">
        <span class="icon">👥</span>CRM Pelanggan
      </a>` : ''}
    </div>` : ''}

    <div class="sidebar-section">
      <div class="sidebar-label">REFERENSI</div>
      <a href="cek-kain.html" class="sidebar-link ${page==='cek-kain.html'?'active':''}">
        <span class="icon">🎨</span>Cek Kain &amp; Kode Warna
      </a>
      <a href="knowledge.html" class="sidebar-link ${page==='knowledge.html'&&!activeDiv?'active':''}">
        <span class="icon">📖</span>Product Knowledge
      </a>
      ${profile.role === 'owner' ? `
      <a href="users.html" class="sidebar-link ${page==='users.html'?'active':''}">
        <span class="icon">⚙️</span>Kelola Pengguna
      </a>
      <a href="lokasi.html" class="sidebar-link ${page==='lokasi.html'?'active':''}">
        <span class="icon">🏪</span>Lokasi Harmoni
      </a>
      <a href="divisi.html" class="sidebar-link ${page==='divisi.html'?'active':''}">
        <span class="icon">🏷️</span>Kelola Divisi
      </a>
      <a href="supplier.html" class="sidebar-link ${page==='supplier.html'?'active':''}">
        <span class="icon">🏭</span>Kelola Vendor
      </a>
      <a href="settings.html" class="sidebar-link ${page==='settings.html'?'active':''}">
        <span class="icon">⚙️</span>Pengaturan & Backup
      </a>` : ''}
    </div>
    </div>

    <div id="pushSlot"></div>
    <div class="sidebar-user">
      <div class="avatar">${(profile.name||'U')[0].toUpperCase()}</div>
      <div style="flex:1;min-width:0">
        <div class="user-name">${profile.name}</div>
        ${profile.role === 'owner' ? '' : `<div class="user-role">${roleLabel}${profile.branch ? ' · ' + profile.branch : ''}</div>`}
        ${profile.role === 'owner' && profile.sesiAman !== undefined ? `<div class="user-role" title="Sesi data Custom Order">${profile.sesiAman ? '🔐 Sesi aman' : '⚠️ Sesi lama'}</div>` : ''}
      </div>
      <button id="notifBell" onclick="window.toggleNotifPanel()" title="Notifikasi" style="position:relative;background:none;border:none;cursor:pointer;color:#FFFBD5;font-size:15px;padding:4px;line-height:1;opacity:.6;flex-shrink:0">🔔<span id="notifBadge" style="display:none;position:absolute;top:-2px;right:-2px;background:#ef4444;color:#fff;border-radius:999px;font-size:9px;font-weight:700;padding:0 3px;min-width:13px;text-align:center;line-height:1.6">0</span></button>
      <button id="logoutBtn" title="Logout" style="background:none;border:none;cursor:pointer;opacity:.4;color:#FFFBD5;font-size:16px;padding:4px;line-height:1">⏻</button>
    </div>`

  pasangLipatSidebar(el)
  cekVersiBaru()
  const _slotPush = document.getElementById('pushSlot')
  import('./push.js?v=20261218a').then(m => m.pasangPanelPush(_slotPush, profile)).catch(e => console.warn('[push]', e))

  document.getElementById('logoutBtn')?.addEventListener('click', async () => {
    sessionStorage.clear()
    await Promise.all([signOut(auth), signOut(dataAuth).catch(() => {})])
    window.location.href = 'index.html'
  })
}

window.sidebarToggleDivisi = function() {
  const links = document.getElementById('divisiLinks')
  const arrow = document.getElementById('divisiArrow')
  if (!links) return
  const open = links.style.display === 'none'
  links.style.display = open ? '' : 'none'
  if (arrow) arrow.style.transform = open ? 'rotate(90deg)' : 'rotate(0deg)'
  localStorage.setItem('sidebar_divisi_open', open)
}

function injectNotifPanel() {
  if (document.getElementById('notifPanel')) return
  const panel = document.createElement('div')
  panel.id = 'notifPanel'
  panel.style.cssText = 'display:none;position:fixed;bottom:64px;left:10px;width:272px;background:#fff;border-radius:14px;box-shadow:0 8px 32px rgba(0,0,0,.18);z-index:2000;overflow:hidden;border:1px solid rgba(3,69,67,.1)'
  panel.innerHTML = `
    <div style="padding:12px 14px 10px;border-bottom:1px solid rgba(3,69,67,.07);display:flex;align-items:center;justify-content:space-between">
      <span style="font-size:13px;font-weight:700;color:#034543">🔔 Notifikasi</span>
      <button onclick="window.markNotifsRead()" style="font-size:11px;color:rgba(3,69,67,.4);background:none;border:none;cursor:pointer;font-family:inherit">Semua dibaca</button>
    </div>
    <div id="notifList" style="overflow-y:auto;max-height:360px">
      <div style="padding:24px;text-align:center;font-size:13px;color:rgba(3,69,67,.35)">Belum ada notifikasi</div>
    </div>`
  document.body.appendChild(panel)
  document.addEventListener('click', e => {
    if (!panel.contains(e.target) && !e.target.closest('#notifBell, .mobile-bell')) {
      panel.style.display = 'none'
    }
  }, true)
}

window.toggleNotifPanel = function() {
  const panel = document.getElementById('notifPanel')
  if (!panel) return
  const willOpen = panel.style.display === 'none'
  panel.style.display = willOpen ? '' : 'none'
  if (willOpen) window.markNotifsRead()
}

let _vendorUnreadCount = 0
let _customerUnreadCount = 0

window.markNotifsRead = function() {
  if (!_profile) return
  localStorage.setItem(`notifReadAt_${_profile.id}`, Date.now().toString())
  // Badge customer & vendor chat tidak hilang saat panel dibuka —
  // hanya hilang setelah chat-nya benar-benar dibuka (reset counter di order.html)
  const persist = _vendorUnreadCount + _customerUnreadCount
  const badge = document.getElementById('notifBadge')
  if (badge) {
    if (persist > 0) {
      badge.textContent = persist > 9 ? '9+' : String(persist)
      badge.style.display = ''
    } else {
      badge.style.display = 'none'
    }
  }
  document.querySelectorAll('#notifList .notif-item:not([data-vendor]):not([data-customer])').forEach(el => {
    el.style.background = 'transparent'
  })
}

window.goToOrderFromNotif = function(orderId) {
  document.getElementById('notifPanel').style.display = 'none'
  window.location.href = `order.html?id=${orderId}`
}

function initNotifications(profile) {
  injectNotifPanel()
  const getLastRead = () => parseInt(localStorage.getItem(`notifReadAt_${profile.id}`) || '0')

  // Mention badge — subscribe to user_mentions/{uid}
  dataAuthReady.then(() => {
    onSnapshot(doc(db, 'user_mentions', profile.id), snap => {
      _mentionCount = snap.exists() ? (snap.data().unreadMentions || 0) : 0
      const badge = document.getElementById('mentionBadge')
      if (badge) {
        badge.textContent = '@' + (_mentionCount > 9 ? '9+' : String(_mentionCount))
        badge.style.display = _mentionCount > 0 ? '' : 'none'
      }
    }, () => {})

    // Inbox thread badge — unread dari chat_threads + consultations
    if (profile.role === 'owner' || profile.role === 'manager' || profile.role === 'cs') {
      let _chatUnread = 0
      let _consultUnread = 0
      let _orderUnread = 0
      const _updateInboxBadge = () => {
        const total = _chatUnread + _consultUnread + _orderUnread
        const badge = document.getElementById('inboxBadge')
        if (badge) {
          badge.textContent = total > 9 ? '9+' : String(total)
          badge.style.display = total > 0 ? '' : 'none'
        }
      }
      // Filter per-lokasi untuk CS cabang/titik + manager cabang.
      // CS pusat & owner: lihat semua thread. Thread tidak punya divisi jadi CS pusat
      // dengan assign divisi tetap lihat semua thread inbox (untuk chat pra-order).
      const filterThreadByLokasi = (docs) => {
        const isBranchStaff = (profile.role === 'manager' || profile.role === 'cs')
          && profile.lokasiId
          && profile.lokasiTipe && profile.lokasiTipe !== 'pusat'
        if (!isBranchStaff) return docs.length
        return docs.filter(d => {
          const t = d.data()
          return !t.lokasiId || t.lokasiId === profile.lokasiId
        }).length
      }
      onSnapshot(query(collection(db, 'chat_threads'), where('unreadCount', '>', 0)), snap => {
        _chatUnread = filterThreadByLokasi(snap.docs)
        _updateInboxBadge()
      }, () => {})
      // Chat customer lewat link chat order (ditampilkan juga di Chat Inbox)
      onSnapshot(ordersQuery(profile, where('unreadCustomerChat', '>', 0)), snap => {
        _orderUnread = snap.docs.filter(d => canSeeOrder(d.data(), profile)).length
        _updateInboxBadge()
      }, () => {})
      onSnapshot(query(collection(db, 'consultations'), where('unreadCount', '>', 0)), snap => {
        _consultUnread = filterThreadByLokasi(snap.docs)
        _updateInboxBadge()
      }, () => {})
    }
  })

  // Tunggu dataAuth (harmoni-custom-order anon login) selesai sebelum query Firestore
  dataAuthReady.then(() => {
    let _vendorOrders = []
    let _customerOrders = []
    let _lastNotifItems = []
    let _lastReadAt = getLastRead()

    const updateBadge = () => {
      const lastReadAt = getLastRead()
      const mainUnread = _lastNotifItems.reduce((sum, n) => {
        if (n.type === 'mention') {
          const ts = n.createdAt?.seconds ? n.createdAt.seconds * 1000 : 0
          return sum + (ts > lastReadAt ? 1 : 0)
        }
        return sum + (n._unreadCount > 0 ? 1 : 0)
      }, 0)
      const total = mainUnread + _vendorUnreadCount + _customerUnreadCount
      const badge = document.getElementById('notifBadge')
      if (badge) {
        badge.textContent = total > 9 ? '9+' : String(total)
        badge.style.display = total > 0 ? '' : 'none'
      }
    }

    const renderPanel = () => {
      const list = document.getElementById('notifList')
      if (!list) return
      const lastReadAt = getLastRead()

      const customerItems = _customerOrders.map(o => ({
        _isCustomer: true,
        orderId: o.id,
        orderNumber: o.orderNumber || '—',
        customerName: o.customerName || 'Customer',
        unreadCount: o.unreadCustomerChat || 0,
        updatedAt: o.lastCustomerMsgAt || o.updatedAt,
      }))

      const vendorItems = _vendorOrders.map(o => ({
        _isVendor: true,
        orderId: o.id,
        orderNumber: o.orderNumber || '—',
        unreadCount: o.unreadSupplierChat || 0,
        updatedAt: o.updatedAt,
      }))

      const allItems = [...customerItems, ...vendorItems, ..._lastNotifItems]
      if (!allItems.length) {
        list.innerHTML = '<div style="padding:24px;text-align:center;font-size:13px;color:rgba(3,69,67,.35)">Belum ada notifikasi</div>'
        return
      }

      list.innerHTML = allItems.slice(0, 20).map(n => {
        if (n._isCustomer) {
          return `<div class="notif-item" data-customer="1" onclick="window.goToOrderFromNotif('${n.orderId}')"
            style="padding:11px 14px;border-bottom:1px solid rgba(3,69,67,.05);cursor:pointer;background:rgba(239,68,68,.06)"
            onmouseover="this.style.background='rgba(3,69,67,.08)'"
            onmouseout="this.style.background='rgba(239,68,68,.06)'">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:2px">
              <span style="font-size:11px;font-weight:700;color:#034543">💬 ${n.orderNumber}
                <span style="background:#ef4444;color:#fff;font-size:10px;font-weight:700;padding:1px 6px;border-radius:999px;margin-left:4px">${n.unreadCount} baru</span>
              </span>
              <span style="font-size:10px;color:rgba(3,69,67,.35)">${timeAgo(n.updatedAt)}</span>
            </div>
            <div style="font-size:12px;color:rgba(3,69,67,.6);line-height:1.4"><span style="font-weight:600">${escN(n.customerName)}</span> menunggu balasan — klik untuk balas</div>
          </div>`
        }
        if (n._isVendor) {
          return `<div class="notif-item" data-vendor="1" onclick="window.goToOrderFromNotif('${n.orderId}')"
            style="padding:11px 14px;border-bottom:1px solid rgba(3,69,67,.05);cursor:pointer;background:rgba(217,119,6,.06)"
            onmouseover="this.style.background='rgba(3,69,67,.08)'"
            onmouseout="this.style.background='rgba(217,119,6,.06)'">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:2px">
              <span style="font-size:11px;font-weight:700;color:#034543">📦 ${n.orderNumber}
                <span style="background:#d97706;color:#fff;font-size:10px;font-weight:700;padding:1px 6px;border-radius:999px;margin-left:4px">${n.unreadCount} baru</span>
              </span>
              <span style="font-size:10px;color:rgba(3,69,67,.35)">${timeAgo(n.updatedAt)}</span>
            </div>
            <div style="font-size:12px;color:rgba(3,69,67,.6);line-height:1.4">Pesan baru dari vendor — klik untuk buka order</div>
          </div>`
        }

        const ts = n.createdAt?.seconds ? n.createdAt.seconds * 1000 : 0
        const isMention = n.type === 'mention'
        const isUnread = isMention ? ts > lastReadAt : n._unreadCount > 0
        const isApproval = n.type === 'price_approval'
        const approvalBadge = isApproval
          ? (n.priceApprovalTier === 'admin'
              ? `<span style="font-size:10px;font-weight:700;background:#fee2e2;color:#991b1b;padding:1px 5px;border-radius:4px;margin-right:4px">🔒 Admin</span>`
              : `<span style="font-size:10px;font-weight:700;background:#fef3c7;color:#92400e;padding:1px 5px;border-radius:4px;margin-right:4px">💰 Promo</span>`)
          : ''
        const tipeBadge = n.type === 'perubahan_item' ? `<span style="font-size:10px;font-weight:700;background:#fee2e2;color:#b91c1c;padding:1px 5px;border-radius:4px;margin-right:4px">⚠️ Diubah</span>`
          : n.type === 'status' ? `<span style="font-size:10px;font-weight:700;background:#dcfce7;color:#166534;padding:1px 5px;border-radius:4px;margin-right:4px">📦 Status</span>` : ''
        const label = isMention
          ? `<span style="font-size:10px;font-weight:700;background:#fef3c7;color:#92400e;padding:1px 5px;border-radius:4px;margin-right:4px">@mention</span>${n.orderNumber || ''}`
          : `${approvalBadge}${tipeBadge}${n.orderNumber || '—'}`
        const countBadge = (!isMention && !isApproval && n._unreadCount > 0)
          ? `<span style="background:#ef4444;color:#fff;font-size:10px;font-weight:700;padding:1px 6px;border-radius:999px;margin-left:4px">${n._unreadCount} baru</span>`
          : ''

        return `<div class="notif-item" onclick="window.goToOrderFromNotif('${n.orderId || ''}')"
          style="padding:11px 14px;border-bottom:1px solid rgba(3,69,67,.05);cursor:pointer;background:${isUnread ? 'rgba(3,69,67,.04)' : 'transparent'}"
          onmouseover="this.style.background='rgba(3,69,67,.08)'"
          onmouseout="this.style.background='${isUnread ? 'rgba(3,69,67,.04)' : 'transparent'}'">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:2px">
            <span style="font-size:11px;font-weight:700;color:#034543">${isMention ? '💬' : isApproval ? '🔔' : '🔔'} ${label}${countBadge}</span>
            <span style="font-size:10px;color:rgba(3,69,67,.35)">${timeAgo(n.createdAt)}</span>
          </div>
          <div style="font-size:12px;color:rgba(3,69,67,.6);line-height:1.4"><span style="font-weight:600">${escN(n.fromName)}</span>: ${escN(n.preview || '')}</div>
        </div>`
      }).join('')
    }

    // Vendor chat unread listener — pakai canSeeOrder untuk konsistensi
    onSnapshot(ordersQuery(profile, where('unreadSupplierChat', '>', 0)), snap => {
      const orders = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(o => canSeeOrder(o, profile))
      _vendorOrders = orders
      _vendorUnreadCount = orders.length
      updateBadge()
      renderPanel()
    }, () => {})

    // Customer chat unread listener — pesan customer belum dibalas tampil di 🔔 semua halaman
    onSnapshot(ordersQuery(profile, where('unreadCustomerChat', '>', 0)), snap => {
      const orders = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(o => canSeeOrder(o, profile))
      _customerOrders = orders
      _customerUnreadCount = orders.length
      updateBadge()
      renderPanel()
    }, () => {})

    // Internal notifications listener
    // Pemilik Divisi hanya boleh membaca notifikasi divisinya + mention untuk dirinya
    // (dikunci di Firestore Rules), jadi pakai dua query lalu digabung.
    const isDivisiRole = profile.role === 'divisi'
    const qList = isDivisiRole
      ? [...divisiSaya(profile).concat(divisiSaya(profile).length ? [] : ['-']).map(dv => query(collection(db, 'notifications'), where('division', '==', dv), orderBy('createdAt', 'desc'), limit(30))),
         query(collection(db, 'notifications'), where('targetUid', '==', profile.id), limit(30))]
      : [query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(30))]
    const hasilNotif = qList.map(() => [])
    const onNotif = (idx, snap) => {
      hasilNotif[idx] = snap.docs
      const unik = new Map()
      hasilNotif.flat().forEach(d => unik.set(d.id, d))
      const docs = [...unik.values()].sort((a, b) => (b.data().createdAt?.seconds || 0) - (a.data().createdAt?.seconds || 0)).slice(0, 30)
      prosesNotif({ docs })
    }
    qList.forEach((q, idx) => onSnapshot(q, snap => onNotif(idx, snap), () => {}))
    function prosesNotif(snap) {
      let notifs = snap.docs.map(d => ({ id: d.id, ...d.data() }))

      notifs = notifs.filter(n => {
        if (n.fromUid === profile.id) return false
        if (n.type === 'mention') return n.targetUid === profile.id
        // Untuk internal_chat & price_approval — cek apakah profile bisa lihat order-nya
        // (canSeeOrder butuh `division` + `lokasiId`, keduanya di-set saat notif dibuat)
        const canSee = canSeeOrder({ division: n.division, lokasiId: n.lokasiId }, profile)
        if (n.type === 'price_approval') {
          // Hanya yang bisa approve yang dapat notif — owner semua tier, manager promo saja
          if (profile.role === 'owner') return canSee
          if (profile.role === 'manager' && n.priceApprovalTier === 'promo') return canSee
          if (profile.role === 'divisi' && ['promo', 'admin'].includes(n.priceApprovalTier)) return canSee
          return false
        }
        return canSee
      })

      const lastReadAt = getLastRead()
      const mentions = notifs.filter(n => n.type === 'mention')
      const chatNotifs = notifs.filter(n => n.type !== 'mention')

      const orderMap = {}
      chatNotifs.forEach(n => {
        const key = n.orderId || '_no_order'
        if (!orderMap[key]) orderMap[key] = []
        orderMap[key].push(n)
      })
      const grouped = Object.values(orderMap).map(msgs => {
        const latest = msgs[0]
        const unreadInOrder = msgs.filter(n => {
          const ts = n.createdAt?.seconds ? n.createdAt.seconds * 1000 : 0
          return ts > lastReadAt
        }).length
        return { ...latest, _unreadCount: unreadInOrder, _totalCount: msgs.length }
      }).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))

      _lastNotifItems = [...mentions, ...grouped]
      updateBadge()
      renderPanel()
    }
  }) // dataAuthReady.then
}


// ── Pengingat tagihan: jumlah nota belum lunas yang perlu di-follow up (badge menu + banner dashboard) ──
// Dihitung paling sering 10 menit sekali per user (disimpan di sessionStorage) supaya tidak membaca semua order tiap halaman.
export async function perbaruiBadgeTagihan(profile, paksa = false) {
  if (!profile || !['owner', 'manager', 'cs'].includes(profile.role)) return
  const kunci = 'tagihan_badge_' + profile.id
  let n = null
  try { const c = JSON.parse(sessionStorage.getItem(kunci) || 'null'); if (!paksa && c && Date.now() - c.t < 10 * 60 * 1000) n = c.n } catch {}
  if (n === null) {
    try {
      await dataAuthReady
      const { statusTagihan } = await import('./tagihan.js?v=20261108a')
      const sn = await getDocs(ordersQuery(profile))
      n = sn.docs.map(d => ({ id: d.id, ...d.data() })).filter(o => canSeeOrder(o, profile)).filter(o => statusTagihan(o)?.perlu).length
      sessionStorage.setItem(kunci, JSON.stringify({ n, t: Date.now() }))
    } catch { return }
  }
  const b = document.getElementById('tagihanBadge')
  if (b) { b.textContent = n > 99 ? '99+' : n; b.style.display = n ? '' : 'none' }
  const page = location.pathname.split('/').pop() || 'dashboard.html'
  if (n && page === 'dashboard.html' && !document.getElementById('bannerTagihan')) {
    const main = document.querySelector('.main')
    if (main) main.insertAdjacentHTML('afterbegin', `<a id="bannerTagihan" href="tagihan.html" style="display:flex;align-items:center;justify-content:space-between;gap:10px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;border-radius:12px;padding:12px 16px;margin-bottom:16px;text-decoration:none;font-size:13px;font-weight:700">
      <span>💳 ${n} nota belum lunas perlu di-follow up — hubungi pemesan atau cek ulang pembayarannya</span><span>Buka Tagihan →</span></a>`)
  }
}


// ── Sidebar: tiap bagian (PESANAN, PRODUKSI, KEUANGAN, …) bisa dibuka/tutup; diingat per perangkat.
// Bagian yang berisi halaman aktif selalu terbuka.
function pasangLipatSidebar(el) {
  let tutup = {}
  try { tutup = JSON.parse(localStorage.getItem('sidebar_tutup') || '{}') } catch {}
  el.querySelectorAll('.sidebar-section').forEach(sec => {
    const label = sec.querySelector(':scope > .sidebar-label')
    if (!label) return // DIVISI punya tombol sendiri
    const nama = label.textContent.trim()
    const isi = [...sec.children].filter(c => c !== label)
    if (!isi.length) return
    const panah = document.createElement('span')
    panah.textContent = '▶'
    panah.style.cssText = 'float:right;font-size:8px;transition:transform .2s'
    label.appendChild(panah)
    label.style.cursor = 'pointer'
    label.setAttribute('role', 'button')
    const aktif = !!sec.querySelector('.sidebar-link.active')
    const atur = buka => { isi.forEach(c => { c.style.display = buka ? '' : 'none' }); panah.style.transform = `rotate(${buka ? 90 : 0}deg)` }
    atur(aktif || !tutup[nama])
    label.addEventListener('click', () => {
      const buka = isi[0].style.display === 'none'
      atur(buka)
      tutup[nama] = !buka
      try { localStorage.setItem('sidebar_tutup', JSON.stringify(tutup)) } catch {}
    })
  })
}

// ── Versi baru aplikasi: Safari kadang memakai halaman/skrip lama dari cache. Cek tanda versi
// (ETag) halaman ini & auth.js langsung ke server; kalau berubah sejak terakhir dibuka → muat ulang sekali.
async function cekVersiBaru() {
  try {
    const kunci = 'versi_' + location.pathname
    const terakhir = Number(sessionStorage.getItem('versi_cek_' + location.pathname) || 0)
    if (Date.now() - terakhir < 120000) return
    sessionStorage.setItem('versi_cek_' + location.pathname, String(Date.now()))
    const urls = [location.pathname, new URL('./js/auth.js', location.href).pathname]
    const tanda = (await Promise.all(urls.map(u => fetch(u, { method: 'HEAD', cache: 'no-store' })
      .then(r => r.headers.get('etag') || r.headers.get('last-modified') || '').catch(() => '')))).join('|')
    if (!tanda.replace(/\|/g, '')) return
    const lama = localStorage.getItem(kunci)
    localStorage.setItem(kunci, tanda)
    if (lama && lama !== tanda) location.reload()
  } catch {}
}

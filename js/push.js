// Notifikasi push chat customer (Firebase Cloud Messaging, gratis — bukan WA).
// Token perangkat didaftarkan lewat Worker /push-register; Worker mengambil role dari Portal,
// jadi daftar penerima tidak bisa dipalsukan dari browser.
import { auth, dataApp } from './config.js'
import { getMessaging, getToken, deleteToken, isSupported } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging.js'

const WORKER_URL = 'https://harmoni-order-api.adhiitmuh.workers.dev'
export const PUSH_ROLES = ['owner', 'cs', 'manager', 'divisi', 'data']
const K_TOKEN = 'co_push_token', K_AT = 'co_push_at'

const simpan = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch {} }
const baca = k => { try { return localStorage.getItem(k) } catch { return null } }

export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
export const terpasangDiLayar = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true

export async function statusPush() {
  if (!('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) {
    return isIOS() && !terpasangDiLayar() ? 'ios-belum-dipasang' : 'tidak-didukung'
  }
  if (!(await isSupported().catch(() => false))) return 'tidak-didukung'
  if (Notification.permission === 'denied') return 'diblokir'
  if (Notification.permission === 'granted' && baca(K_TOKEN)) return 'aktif'
  return 'belum'
}

async function ambilToken() {
  const reg = await navigator.serviceWorker.register('/custom-order-harmoni/sw.js')
  await navigator.serviceWorker.ready
  return getToken(getMessaging(dataApp), { serviceWorkerRegistration: reg })
}

function namaPerangkat() {
  const ua = navigator.userAgent
  const os = /Android/.test(ua) ? 'Android' : isIOS() ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Perangkat'
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ''
  return `${os}${br ? ' · ' + br : ''}${terpasangDiLayar() ? ' (aplikasi)' : ''}`
}

async function panggil(path, body) {
  const user = auth.currentUser
  if (!user) throw new Error('Belum login')
  const res = await fetch(WORKER_URL + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify(body || {}),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Gagal (${res.status})`)
  return data
}

async function daftar(token) {
  await panggil('/push-register', { fcmToken: token, perangkat: namaPerangkat() })
  simpan(K_TOKEN, token); simpan(K_AT, String(Date.now()))
}

export async function aktifkanPush() {
  const izin = await Notification.requestPermission()
  if (izin !== 'granted') throw new Error(izin === 'denied' ? 'Notifikasi diblokir di browser' : 'Izin notifikasi belum diberikan')
  const token = await ambilToken()
  if (!token) throw new Error('Gagal mendapatkan token perangkat')
  await daftar(token)
}

// Dipanggil diam-diam saat aplikasi dibuka: token bisa berganti, daftarkan ulang maks. sekali sehari
export async function segarkanPush() {
  if ((await statusPush()) !== 'aktif') return
  const token = await ambilToken().catch(() => null)
  if (!token) return
  const lama = baca(K_TOKEN), at = +(baca(K_AT) || 0)
  if (token !== lama || Date.now() - at > 24 * 3600 * 1000) await daftar(token).catch(() => {})
}

export async function matikanPush() {
  const token = baca(K_TOKEN)
  if (token) await panggil('/push-unregister', { fcmToken: token }).catch(() => {})
  await deleteToken(getMessaging(dataApp)).catch(() => {})
  simpan(K_TOKEN, null); simpan(K_AT, null)
}

export const tesPush = () => panggil('/push-test')

// Kotak kecil di sidebar
export async function pasangPanelPush(el, profile) {
  if (!el || !el.isConnected || el.dataset.pushPasang || !profile || !PUSH_ROLES.includes(profile.role)) return
  el.dataset.pushPasang = '1'
  const gaya = 'margin:8px 12px;padding:9px 10px;border-radius:10px;background:rgba(255,251,213,.10);color:#FFFBD5;font-size:12px;line-height:1.4'
  const tombol = 'background:#FFFBD5;color:#034543;border:none;border-radius:7px;padding:5px 9px;font-size:12px;font-weight:700;cursor:pointer;margin:6px 6px 0 0'
  const tombol2 = 'background:none;color:#FFFBD5;border:1px solid rgba(255,251,213,.4);border-radius:7px;padding:4px 8px;font-size:11px;cursor:pointer;margin:6px 6px 0 0'
  const render = async (pesan) => {
    const st = await statusPush()
    let html = ''
    if (st === 'aktif') html = `🔔 <b>Notifikasi chat aktif</b> di perangkat ini<br><button data-p="tes" style="${tombol2}">Tes</button><button data-p="mati" style="${tombol2}">Matikan</button>`
    else if (st === 'belum') html = `🔕 Notifikasi chat customer belum aktif di perangkat ini<br><button data-p="aktif" style="${tombol}">🔔 Aktifkan</button>`
    else if (st === 'diblokir') html = `🚫 Notifikasi diblokir browser. Izinkan lewat ikon 🔒 di samping alamat web, lalu muat ulang.`
    else if (st === 'ios-belum-dipasang') html = `📲 Untuk notifikasi di iPhone: Safari → Bagikan → <b>Tambah ke Layar Utama</b>, lalu buka dari ikon itu.`
    else { el.innerHTML = ''; el.removeAttribute('style'); return }
    el.setAttribute('style', gaya)
    el.innerHTML = html + (pesan ? `<div style="margin-top:6px;opacity:.9">${pesan}</div>` : '')
  }
  el.addEventListener('click', async e => {
    const b = e.target.closest('[data-p]'); if (!b) return
    b.disabled = true
    try {
      if (b.dataset.p === 'aktif') { await aktifkanPush(); await render('✅ Aktif. Tekan Tes untuk mencoba.') }
      else if (b.dataset.p === 'tes') { const h = await tesPush(); await render(h.terkirim ? '📨 Notifikasi tes dikirim.' : '⚠️ Tes gagal: ' + (h.galat || 'perangkat tidak terdaftar')) }
      else if (b.dataset.p === 'mati') { await matikanPush(); await render('Notifikasi dimatikan.') }
    } catch (err) { await render('⚠️ ' + (err.message || err)) }
  })
  await render()
  segarkanPush().catch(() => {})
}

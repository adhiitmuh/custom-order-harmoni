# Harmoni Custom Order

Web app custom order PT Citra Harmonis (Makassar). Ready stock ada di Olsera (terpisah).
Live: `https://adhiitmuh.github.io/custom-order-harmoni/` · Firebase project data `harmoni-custom-order`.
Aturan kerja lintas app (push ke main, rules via CI, tanpa WA otomatis, data Owner hanya Owner, Bahasa Indonesia "Bapak", HP/tablet/komputer): lihat `harmoni-indonesia/CLAUDE.md`.
Detail lama (rencana bot WA, Fonnte/WA Cloud API, strategi token Claude) sudah dihapus — ada di riwayat git bila perlu.

## Stack & login
- HTML + Vanilla JS (ES modules, tanpa bundler), Firestore, Storage, GitHub Pages. Worker Cloudflare `api/create-order.js` (`harmoni-order-api.adhiitmuh.workers.dev`).
- Staff login di **Portal** (`harmoni-indonesia`) → `js/auth.js` tukar ID token ke Worker `/custom-token` → custom token (uid Portal, klaim `staff`, `role`, `divisi`). Rules membaca **klaim token**, bukan dokumen `users`. Role baru berlaku setelah reload.
- `requireAuth(cb)` menunggu `firestoreReady` (maks 8 dtk) — tanpa ini query pertama "insufficient permissions".
- Rules: `isStaffAuth()` (klaim staff) untuk koleksi sensitif; `isAuth()` termasuk anonymous (customer `chat.html`, supplier `supplier-view.html`). `chat.html` standalone (config sendiri) dan **tidak membaca dokumen order** — status dari `public_order_info`.
- Deploy: push `api/**` → workflow Worker; push `firestore.rules`/`storage.rules` → workflow Rules. Jangan edit rules di Console.

## Aturan penting
- **WA hanya manual**: tombol membuka `api.whatsapp.com/send?...` (bukan `wa.me` — emoji rusak). Tidak ada Fonnte/kirim otomatis; jangan klaim "WA terkirim". Sisa kode Fonnte/bot di Worker tidak dikembangkan.
- **Nomor WA customer hanya Owner — dikunci di database** (`js/kontak.js`): order menyimpan `pelangganId` (acak) + `kontakSamar` (0812••••890), TIDAK `customerContact` (rules menolak field itu). Nomor asli di `kontak_pelanggan/{pelangganId}` (baca Owner saja), indeks `pelanggan_idx/{sha256}` (tanpa rules); keduanya hanya ditulis Worker `/pelanggan/kunci` (admin ketik nomor; `buat:false` = cek customer lama), `/pelanggan/ubah` (Owner), `/pelanggan/migrasi` (tombol Owner di Pengaturan, per potongan sampai `selesai`). Nomor tidak valid order lama → `kontak_order_lama` (Owner).
  - Order Baru: nomor diketik → layar "Cek nomor ke customer" (dibacakan ulang) → disimpan; setelah itu admin hanya melihat samaran. Saran nama customer lama menampilkan samaran, dipilih = pakai `pelangganId`.
  - Halaman yang butuh nomor memanggil `isiKontakOwner(profile, orders)`: Owner → `o.customerContact` diisi di memori; role lain → field lama dibuang. Pengelompokan customer pakai `kunciPelanggan(o)`; `customer_followup/{pelangganId}`.
  - Nomor HP yang ditulis di isi chat (chat customer, chat supplier, Inbox) disamarkan untuk selain Owner lewat `samarkanTeks` (tampilan saja).
  - Tombol WA ke customer untuk non-Owner membuka WhatsApp tanpa nomor (diteruskan lewat WA toko) sampai Inbox WA (balas dari web lewat nomor toko) selesai.
  - Produksi: nama customer tampil (keputusan Owner Jan 2027 — nama instansi toh terlihat di desain); nomor & baris kontak tidak. Daftar Order/Dashboard/Kalender menampilkan `labelKerja(o)` (kode pendek BRD-0329 · barang ×qty · ⏰ tenggat) untuk semua role. Chat customer: produksi divisi order itu boleh baca & balas ("🎨 Tim Desain"); produksi divisi lain tidak melihat panel chat.
- Invoice, kwitansi & teks WA invoice mencantumkan identitas usaha (`js/identitas.js`, `settings/identitas_usaha` diatur Owner di Pengaturan; default Harmoni Indonesia — CV Ghameera Harmonis Utama); urutan kontak: `lokasi[lokasiId]` {alamat, telepon} (cabang/titik) → `teleponDivisi[divisi]` → alamat/telepon utama.
- Modal/profit tidak pernah tampil di invoice/halaman customer; `price_list` diblokir untuk anonymous (customer pakai `price_list_public`).
- **Semua uang masuk wajib foto bukti** (termasuk tunai; DP di order baru kecuali marketplace). Setoran tunai di Tutup Kasir wajib bukti. Naik DP hanya lewat "+ Tambah Pembayaran", bukan edit order.
- **Teks dari customer/staf wajib di-escape** sebelum masuk `innerHTML` (`esc` di `js/utils.js` untuk halaman baru; halaman lama punya `esc`/`escH`/`escN` lokal); id ke handler lewat `data-` atribut, bukan string `onclick`.
- Koleksi publik (`public_order_info`, `supplier_tokens`, `consultations`) hanya `get` per token, tidak bisa `list`. Pesan customer di `chat_messages` wajib `senderRole:'customer'` & `senderId==token`.
- `depositPaid` diubah dengan `increment()` (aman bila dua orang mencatat bersamaan). Status order tidak maju selama `priceApprovalStatus` pending/rejected (rules + UI).
- Tanggal selalu WITA (`tglLokal()`), jangan `toISOString().split('T')[0]` (UTC).
- Upload foto selalu lewat `compressImage()` (`js/image.js`). Tempel/seret file: `js/tempel-file.js`.
- Sort di JS bila perlu, hindari query butuh composite index. Filter halaman disimpan di `sessionStorage` (`orders_filters`, dst).
- `knowledge.html` `flushInlineSave` membuang item tanpa Nama. Safari tidak memicu `change` pada kolom angka terformat → simpan saat mengetik.
- Navigasi pakai `<a href>` (bisa buka tab baru). Tampilan HP: `js/mobile-nav.js` (laci ☰).

## Role & visibilitas (`canSeeOrder` di js/auth.js — satu-satunya sumber aturan)
| Role | Order yang terlihat |
|---|---|
| owner, data | semua |
| production | divisi yang di-assign (`users.divisions[]`) |
| divisi (pemilik divisi) | divisi miliknya (`users.divisi`) |
| manager (Kepala Cabang) | lokasinya (`users.lokasiId`) |
| cs pusat + divisi | divisi itu di semua lokasi |
| cs pusat tanpa divisi | semua |
| cs cabang/titik | lokasinya saja (divisi diabaikan — jangan isi `divisions[]`) |
Approval harga: promo = manager/owner, admin = owner. Kelola user/supplier/pengaturan = owner. Akun dibuat/dihapus di Portal (bukan di sini).
PIN Kepala Cabang (approve edit/void): hash di `pin_kepala/{uid}` (rules tertutup), diatur Owner lewat Users → "🔑 Atur PIN" (Worker `/set-pin`), dicek Worker `/cek-pin`. PIN lama polos di `users.pin` masih diterima sampai diatur ulang.

## Divisi & order
- 11 divisi di `js/utils.js` (`DIVISION_META`) + dinamis di `divisions/{key}` {label, code, icon, produksiUnit, pemilik (nama orang), aktif, orderIndex}: bordir BRD, butik BTK, jersey JRS, jilbab JLB, sablon SBL, konveksi KNV, medali-pin MPL, papan-nama PPN, pin-fiber PFB, sewa-kostum SKT, tailor TLR.
- No. order `HRM-{CODE}-{YEAR}-{0001}`, counter per tahun `order_counters/{division}_{tahun WITA}` (2026 lanjut dari counter lama `order_counters/{division}`); web via transaction, Worker via commit ber-precondition (aman dobel). Rules: counter hanya naik +1.
- Order non-draft wajib ≥1 item dengan qty & harga > 0. Order dari Inbox/bot masuk `pending-approval` (tier admin) dan DP dicatat di catatan, bukan `depositPaid`. Owner bisa pindah divisi (alasan + riwayat, nomor tetap).
- Status (`STATUS_LABEL`): pending · pending-approval · in-progress · quality-check · done · delivered · cancelled. Produksi tertahan selama harga belum disetujui.
- Harga bertingkat di `price_list/{division}.items[]` {name, priceNormal/Promo/Admin/Modal, unit, note, variants[], nama lain}: Normal langsung OK, Promo/Admin perlu approval, di bawah Admin diblokir. Approval **per item** (setujui/tolak + alasan, "Sama dgn…" ganti ke item daftar harga). Item mirip daftar harga wajib dipilih atau diberi alasan beda. Izin isi harga per orang + batas tanggal (`settings/izin_harga`, Worker `/price-list-save`): pengisi mengubah Modal langsung; harga jual item yang sudah dicek jadi usulan (`price_list_usulan`) yang disetujui Owner atau Pemilik Divisi divisi itu.
- `hargaModal` order otomatis dari daftar harga (termasuk varian) — wajib untuk laporan/laba.
- Marketplace (Shopee/Tokopedia/TikTok): no. pesanan wajib & anti dobel, lunas otomatis, tidak masuk tagihan, omzet dipisah.
- Papan nama: `orderItems[].namaCustom` / daftar nama (`js/namaPapan.js`, "NAMA x2"), wajib cocok qty, OCR dari foto (`js/ocrNama.js`, Tesseract di perangkat) → Papan Nama Sheet.
- Jersey/Tailor: penjahit per order (`js/penjahit.js`; `tailorPayments` hanya Owner), upah per pcs `upah_jahit`, pengajuan & bukti transfer di Upah Penjahit.
- Stok jadi YH per item: catatan `ambilStokYH`/`returStokYH` dicocokkan ke baris lewat nama+varian (`catatanYHItem`), idx hanya cadangan. Owner bisa **🗑️ Batalkan ambil** (salah/dobel ambil): Worker `/yh/batal-ambil` hapus `keluar/co_…` + kembalikan stok; dicatat di `koreksiStokYH`.
- Konveksi: biaya kain, upah & bahan pendukung aktual dari Sistem Produksi YH (Worker) masuk modal & laba.

## Koleksi utama (selain di atas)
- `orders` — orderNumber, division, customerName, pelangganId, kontakSamar (nomor asli: kontak_pelanggan, Owner), orderDate, dueDate, status, progressPercentage, totalPrice, depositPaid, hargaModal, orderItems[], designFiles[], chatToken, sumberOrder, lokasiId/Nama/Tipe, produksiUnit, priceApproval*, paymentProofs, tagih/tagihRiwayat, supplierAssignments[], tailors[], unreadCustomerChat, internalChatLastAt, lastReadInternalChat{uid:ts}. Sub: `internal_chat`, `progress_updates`.
- `pembayaran` — satu dokumen per uang masuk {orderId, jumlah, metode ('cash'|'qris'|'transfer_xxx'), rekeningNo, jenis (dp|cicilan|pelunasan|lunas|koreksi), bukti, lokasi, oleh, at}; hanya Owner bisa ubah/hapus. DP turun → pilih pembayaran asal: koreksi menyalin metode/rekening/lokasi/pegang + `koreksiDari`, `koreksiTgl`, `salahInput` (true = salah ketik, tanpa uang keluar; asal hari sebelumnya tidak mengubah laci hari ini). Kwitansi & Uang di Tangan menettokan koreksi ke pembayaran asal. Helper `js/pembayaran.js`.
- Tunai: `pembayaran.pegang` = 'laci' (masuk laci, dihitung Tutup Kasir) | 'staf' (dipegang pencatat, di luar toko). `setor_tunai` {lokasiId, tgl, cara laci|rekening (bukti wajib, caraSetor setor_tunai|transfer)|owner (status menunggu → Owner konfirmasi), pembayaranIds[], pemegangUid/Nama, jumlah} — Kas Cabang tab 💵 Uang di Tangan; cara laci menambah "seharusnya di laci" Tutup Kasir hari itu. Setoran Tutup Kasir punya `cara` setor_tunai|transfer.
- `laporan_harian/{lokasi}_{tgl}` — uang masuk per lokasi + `tunaiLaci`/`tunaiStaf` hari itu (dokumen lama punya `setorTunai`/`sisaTunai`); "sudah dicek" Owner → terkunci. Setoran tunai lewat Tutup Kasir / Uang di Tangan.
- `tutup_kasir_cabang/{lokasi}_{tgl}` (Olsera + CO, setoran + bukti, status menunggu/diterima) & `kas_cabang` (kas keluar/masuk) — disetujui Owner / Kepala Cabang / pemilik cabang; batas di `settings/kas_cabang`.
- `customer_followup/{pelangganId}` (Order Ulang; data lama id = nomor WA sampai dipindah), `setoran_pemilik` (Kewajiban Antar Pemilik, Owner; transfer wajib foto bukti, mengurangi tunggakan bulan terlama dulu; `diterima` {oleh, olehUid, at} diisi pemilik divisi lewat Worker `/hak-saya/terima`). Rumus satu tempat: `js/kewajiban.js` (tanpa import selain `js/pembayaran-dasar.js`) — dipakai kewajiban-pemilik.html dan Worker `/hak-saya` (halaman 💰 Hak Saya untuk role divisi, tanpa nama/kontak customer). Workflow Worker hanya jalan bila `api/**` berubah — setelah mengubah kedua file itu, sentuh juga `api/` (mis. komentar) atau jalankan workflow Deploy Worker manual (token git laptop tidak boleh mengubah file workflow), `penjahit`, `pengajuan_upah`, `upah_jahit`.
- `lokasi/{id}` {nama, tipe pusat|cabang|titik, pj, divisiPemilik, pemilikNama, komisiPersen (titik), aktif}. Form Lokasi memilih **pemilik cabang per orang** (nama pemilik di Kelola Divisi); yang disimpan `divisiPemilik` = salah satu divisi orang itu (dipakai jalur chat, Kas Cabang, laporan) + `pemilikNama`.
- Aturan uang (Owner, Jan 2027): pusat → customer bayar langsung ke rekening pemilik divisi (tunai diarahkan ke divisinya), kecuali Papan Nama US & KL lewat rekening pusat (modal diteruskan); cabang → rekening pemilik cabang, modal diteruskan ke pemilik divisi. `penerima()` di `js/kewajiban.js` mengabaikan `divisiPemilik` untuk lokasi `pusat`. Pengaturan → 🗺️ **Peta pembayaran** = tempat mengatur rekening: `payment_info.peta` {[lokasiId]: {_: [noRek…] lokasi, [divisi]: [noRek…]}} dan `payment_info.modalKe` {[divisi]: [noRek…] pemilik divisi} (boleh banyak rekening; nilai lama satu string tetap dibaca); `banksCustomer`/`banksPemilikDivisi` (js/pembayaran-dasar.js) memakai peta bila lokasi/divisi itu sudah diatur, selain itu pengaturan lama per rekening (centang lokasi/divisi, kini di bagian "Pengaturan lama" form rekening). Rekening baru tanpa centang = hanya terdaftar.
- `suppliers` (kontak hanya Owner) + `supplier_tokens/{token}` — Lempar ke Supplier: CS ajukan per item → manager/owner approve → link token (tanpa harga/kontak/nama customer). `supplier-view.html` membaca data lewat Worker `/supplier-order?token=` (nomor HP di catatan disamarkan); sesi anonim tidak bisa `get` order.
- Chat: `chat_messages/{chatToken}/messages` (customer↔staff, type customer|staff|system|progress), `public_order_info/{chatToken}`, `feedback/{chatToken}`, `chat_threads` + `consultations` (Inbox), `notifications`, `user_mentions/{uid}`.
- `settings/*`: `payment_info` {banks[{bankName, accountNumber, accountHolder, isActive, divisions[], lokasiIds[]}], qris[], cashActive} (lookup: divisi+lokasi → divisi → lokasi → apa saja), `monthly_target`, `komisi`, `kapasitas`, `pemilik_divisi`, `divisi_wa` (WA divisi, staf saja), `izin_harga`, `kas_cabang`, `pengajuan_upah`.

## Halaman
Order: dashboard, orders (tab divisi), new-order, order (detail, approval, pembayaran, progress, chat internal, kabari WA manual, kwitansi), order-ulang, kalender, production-sheet (Papan Nama Sheet), crm, inbox, audit-chat.
Uang: tagihan (follow up belum lunas), laporan-harian, kas-cabang (Tutup Kasir), cocokkan-mutasi (`js/mutasi.js`, PDF/CSV rekening koran), laporan (keuangan, multi-divisi), laba (laba & komplain), analisa-penjualan (Owner: tren bulan vs tahun lalu, per divisi, item paling laku + bulan ramai, musim per divisi/item, per lokasi/CS/sumber, customer & langganan, deadline), kewajiban-pemilik, komisi (target & komisi CS), upah-penjahit, kwitansi, laporan-harga.
Master: knowledge (daftar harga & product knowledge), divisi, lokasi, supplier, users, settings.
Publik (tanpa login staf): chat.html (customer), supplier-view.html, katalog-kain.html (katalog kain YH tanpa stok, cari warna dari foto `?foto=1`, pilih warna → WA).

## Progres
- Update progres (order.html `saveProgress`) **wajib foto** + keterangan; foto ikut ke chat customer (`type:'progress'`). Menulis `orders.lastProgressAt`. Dashboard: order `in-progress`/`quality-check` (bukan marketplace) > 3 hari tanpa update (`lastProgressAt` → `statusChangedAt` → `createdAt`) ditampilkan sebagai pengingat. Progres dari YH (Worker `/yh/progress`) tidak mengisi `lastProgressAt` — tetap perlu update berfoto di Custom Order.
- Ejaan tampilan: "progres" (baku), bukan "progress".
- **Kontak diblokir saat kirim** (`hasContactInfo`): chat customer (staf & customer, termasuk edit), Inbox, chat vendor (staf & vendor, termasuk edit), catatan progres (staf: tambah & edit; vendor). Penyamaran tampilan (`samarkanTeks` / `samarHp` di supplier-view) tetap sebagai lapis kedua. Vendor melihat nama admin ("Tim Harmoni — Nama"). Pengecualian untuk staf: nomor resmi Harmoni boleh dikirim — `hasContactInfo(teks, await nomorResmi())` (`js/identitas.js`: telepon usaha/divisi/cabang di Identitas usaha, WA divisi, `settings/wa_meta.putih`, rekening `payment_info`).

## Notifikasi push (gratis, bukan WA)
- FCM web push. `js/push.js` (panel di sidebar `#pushSlot`: Aktifkan/Tes/Matikan; token disegarkan maks 1×/hari). `sw.js` menangani `push` + `notificationclick` (buka `order.html?id=…#chat` / inbox). `manifest.json` (wajib untuk iPhone: Tambah ke Layar Utama).
- Token perangkat **hanya ditulis Worker** (`/push-register`, `/push-unregister`, `/push-test`) ke `push_tokens/{sha256}`; role/divisi/lokasi diambil dari Portal (tidak bisa dipalsukan). Tanpa rules = tertutup untuk browser.
- `chat.html` memanggil `/push-chat {token}` setelah customer kirim pesan; Worker membaca pesan terakhir dari Firestore (harus `senderRole:'customer'`, < 5 menit, dedupe `push_state/{token}`), lalu kirim ke staf yang boleh melihat order (`pushBolehLihat`, selaras `canSeeOrder`; produksi tidak; konsultasi → owner/data/CS pusat). Token mati (404/UNREGISTERED) dihapus.
- Butuh "Firebase Cloud Messaging API (V1)" aktif di project `harmoni-custom-order`; memakai service account Worker yang sama (scope firebase.messaging).

## Jalur balas chat customer (`js/jalurChat.js` = Worker `jalurChatW`/`penjawabCocok`)
- Lewat **pusat**: divisi dengan `divisions.chatPusatKeDivisi` (default jersey, konveksi, sablon, medali-pin, pin-fiber; diatur di Kelola Divisi) → admin divisi; lainnya (mis. papan-nama) → CS pusat.
- Lewat **cabang milik pemilik divisi** (`lokasi.divisiPemilik` = divisi itu, atau nama `pemilik` kedua divisi sama) → admin divisi. **Cabang milik orang lain** → CS/Kepala Cabang lokasi itu (margin cabang).
- Admin divisi = role `divisi` pemilik divisi itu, atau CS merangkap divisi itu. Owner selalu boleh.
- `order.milikDivisi` (diisi saat order dibuat di new-order & Worker; dihitung ulang saat Owner pindah divisi; hanya Owner bisa ubah — rules): order yang jalurnya ke admin divisi = **milik pemilik divisi**. Laporan: dihitung internal (tanpa kewajiban modal) & dipisah dari omzet lokasi. Kewajiban Antar Pemilik: bila uang diterima pihak lain, **seluruh** pembayaran wajib diteruskan ke pemilik divisi. Order lama (tanpa field) tidak berubah.
- order.html: banner "Yang membalas customer", kolom balas disembunyikan bagi yang bukan penjawab; inbox.html: konsultasi berdivisi ikut aturan pusat. Push & pengingat hanya ke penjawab (+Owner). Balasan di luar jalur → `chat_flags/{token}_{msgId}_jalur`.

## Link chat dari WA toko (`mulai-chat.html`, `js/linkChat.js`) — Des 2026
- Customer yang chat ke WA toko diarahkan lewat **Pesan Sambutan WA Business** (dipasang manual oleh toko — sistem tidak mengirim WA) ke `mulai-chat.html?d=<divisi>[&l=<lokasiId>]` → isi nama → Worker `POST /mulai-chat` membuat `consultations/{token}` {division, lokasiId, lokasiNama, sumber:'link-wa'} → redirect `chat.html?t=`. `GET /mulai-chat` = info divisi/lokasi (aktif saja). Anti-spam: isian jebakan `web`, nama tanpa nomor/link, maks 5 per jam per IP (`rate_mulai_chat/{hashIP}_{jam}`, hanya Worker). Token terakhir disimpan di localStorage → "Lanjutkan chat sebelumnya".
- **Link chat umum** `mulai-chat.html` (tanpa `?d=`, mis. dari website): customer memilih kebutuhan dari daftar divisi aktif (Worker `GET /mulai-chat` tanpa `d`) atau "Belum tahu" = `d=umum` → konsultasi tanpa divisi → CS pusat (jalurChat). `?l=` tetap bisa ditambahkan.
- Link & pesan sambutan: Kelola Divisi → 🔗 Link chat (WA pusat/divisi) dan Lokasi → 🔗 Link chat (cabang/titik, pilih divisi; menampilkan siapa penjawabnya via `jalurChat`).
- Konsultasi dengan `lokasiId` ikut jalur cabang: Inbox (lokMap dari `lokasi/{id}`), push `/push-chat`, `chat_status`.

## Pemantau chat (cron Worker `*/5 * * * *`, `runChatMonitor`)
- `chat_status/{token}` (dibuat saat customer chat lewat `/push-chat`, atau staf kirim pesan → `/chat-aktif`): menunggu/menungguSejak/eskalasi/lastScanAt/admin terakhir. `chat_respon` = 1 baris per balasan (staff, detik, `bulan` WITA). Keduanya hanya Worker, dibaca Owner.
- Kata mencurigakan dicek server (`POLA_CURIGA`) → `chat_flags/{token}_{msgId}` (id sama dengan yang ditulis order.html/inbox.html → tidak dobel; `sumber:'server'`).
- Pengingat: ≥ batas menit → push ke staf yang berhak; ≥ 3× batas → Owner. Hanya jam kerja WITA; chat di luar jam dihitung mulai jam buka. `settings/chat_monitor {batasMenit, jamMulai, jamSelesai}`.
- `laporan-chat.html`: Owner semua (+ konsultasi tanpa order, pengaturan); Pemilik Divisi hanya divisinya, Kepala Cabang hanya lokasinya (rules `bacaLaporanChat`, query per `division`/`lokasiId`). `chat_flags` menyimpan `division`+`lokasiId` (flag lama tanpa field = hanya Owner).

## Worker (`api/create-order.js`)
`/custom-token`, `/cek-pin`, `/set-pin` (Owner), `/pelanggan/kunci`·`/pelanggan/ubah`·`/pelanggan/migrasi`, `/supplier-order`, `/price-list-save`, `/create-order`, `/create-order-from-chat`, `/get-order`, `/update-status`, `/notify-cs` (increment `unreadCustomerChat`), `/send-chat-reply`, `/start-consultation`, `/knowledge`, `/qris-img`, `/backup`·`/backups`·`/trigger-backup`, `/trigger-deadline-check`, endpoint order Konveksi untuk YH (`/yh/orders` ikut `designFiles`, `notes`, item varian/ukuran/namaCustom/notes — tanpa harga/kontak, HP disamarkan; peran YH `penjahit` hanya boleh endpoint baca: `authYh(req, env, true)`). Secrets lewat `wrangler secret put` — jangan pernah ditempel di chat/commit.

## Model bisnis
- Divisi = usaha mandiri anggota keluarga (pemilik di `divisions.pemilik`); menentukan `priceModal`. Pusat/Cabang/Titik = titik terima order & pembayaran.
- Lokasi wajib bayar divisi sebesar `hargaModal`; margin lokasi = harga jual − modal. Lokasi milik divisi yang sama (`lokasi.divisiPemilik`) = kewajiban internal ("bayar ke diri sendiri"). Titik dapat komisi `komisiPersen`.
- Laporan Owner: omzet per lokasi & divisi, metode bayar, kewajiban per pemilik + rekening, internal vs eksternal, margin, laba per order.

## 🎲 Cek Customer (khusus Owner) — `cek-customer.html`
Mencegah order diambil admin & dikerjakan di luar. Membaca `chat_status` (jenis konsultasi) + `consultations` (status `converted` = jadi order) + `chat_respon` (staf yang membalas) + `orders` status `cancelled`.
Tabel per admin (% jadi order, ⚠️ bila ≥5 chat & < 60% rata-rata, order batal, hasil cek "di luar"); daftar cek acak mingguan (benih = minggu, "Acak ulang" menggeser; chat < 3 hari dilewati).
Hasil cek disimpan di `audit_cek/{k_<token>|o_<orderId>}` `{hasil: wajar|lain|luar|jadi|kontak, catatan, admin[], oleh, at}` — rules: hanya Owner.
`inbox.html?t=<token>` membuka percakapan itu langsung.

## 📱 Arsip WA (WhatsApp coexistence) — `arsip-wa.html`, khusus Owner
Tujuan: audit chat admin. Nomor WA toko tetap dipakai di aplikasi WA Business/WA Web (Chrome — **WhatsApp for Windows tidak didukung**, maks 4 perangkat tertaut);
Meta mengirim salinan ke Worker. **Worker tidak pernah mengirim WA** (aturan "tanpa WA otomatis" tetap berlaku).
- Worker: `GET/POST /wa/webhook` (verifikasi `WA_VERIFY_TOKEN`; POST wajib `X-Hub-Signature-256` HMAC `WA_APP_SECRET`, diproses di `ctx.waitUntil`),
  `POST /wa/sambung` (Owner; tukar kode Embedded Signup → token bisnis di `wa_rahasia/{wabaId}`, `subscribed_apps`, cari pnid bila tidak dikirim, `smb_app_data` kontak & history **sekali**),
  `POST /wa/sinkron` (ulang sinkron yang gagal), `GET /wa/status`, `GET /wa/media?id=` (Owner; R2 `BACKUP_BUCKET` `wa-media/…`, atau unduh dari Meta saat dibuka).
- Field webhook: `messages`, `smb_message_echoes` (balasan dari HP/WA Web), `history` (6 bln, fase/chunk, media riwayat ≤14 hari), `smb_app_state_sync` (nama kontak), `account_update` → `wa_log`.
- Data: `wa_pesan/m<sha256(wamid)[:40]>` {chatId, arah masuk/keluar, sumber langsung/aplikasi/riwayat, tipe, teks, media, atMs, flag/adaFlag, ttd, diedit/teksEdit, ditarik/ditarikOleh};
  `wa_chat/{pnid}_{customer}` ringkasan (max/min transform: lastAtMs, lastMasukMs, lastKeluarMs, pertamaMs, flagMs, ditarikMs — idempoten saat webhook diulang);
  `wa_nomor/{pnid}` (label, riwayatProgress, kontakReq/riwayatReq). Satu dokumen ditulis sekali per commit (`waGabungTulis`).
- Tanda bahaya hanya untuk pesan KELUAR: `cekCuriga` + rekening/e-wallet/tunai; angka di `settings/wa_meta.putih` (rekening & nomor resmi) dikecualikan.
  Tanda tangan admin "… - Nama" disimpan di `ttd` (echo Meta tidak menyebut perangkat/admin mana yang mengirim).
- `settings/wa_meta` {appId, configId, putih[]}. Rules: wa_* baca Owner; Owner hanya boleh menulis ditinjau/label; `wa_rahasia` tertutup.
- Cek Customer ikut memakai `wa_chat` (chat WA yang nomornya tidak ada di `orders.customerContact`). Backup R2 hanya membersihkan prefix `backup-`.
- `privasi.html` = Kebijakan Privasi publik (URL untuk aplikasi Meta).

## 🔎 Barang Dicari (khusus Owner) — `barang-dicari.html`
Laporan per bulan: barang yang ditanyakan customer. Sumber: `wa_pesan` arah `masuk` (rentang `atMs`, arah difilter di klien) + pesan `senderRole:'customer'`
di `chat_messages/{token}/messages` untuk `consultations` (createdAt bulan ini − 30 hari). Dicocokkan (kata utuh, tanpa huruf besar/kecil) dengan
`settings/barang_dicari.kelompok [{nama, kata[]}]` — awalnya dari inti nama item `price_list/*` (≤2 kata sebelum angka), diedit Owner sebagai teks "Nama: kata1, kata2".
Dihitung per customer; "jadi order" = konsultasi `converted`/`orderId`, atau nomor WA yang ada di `orders.customerContact` sejak (tanya − 1 hari).
Bandingkan bulan lalu, ⚠️ bila ≥5 penanya & % jadi < 60% rata-rata, daftar kata/bigram sering muncul di pesan yang tidak cocok (calon barang baru), ekspor Excel.

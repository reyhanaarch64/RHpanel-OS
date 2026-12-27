# RHpanel — Developer Options & System Administration Roadmap

> **Dokumen:** implementation roadmap dan kontrak teknis untuk AI coding agents
> **Target basis:** RHpanel 2.0.1
> **Status:** rencana implementasi
> **Bahasa implementasi:** mengikuti stack dan konvensi proyek yang sudah ada
> **Prioritas:** fase 1 harus selesai dan usable sebelum fase lanjutan dikerjakan

---

## 0. Instruksi untuk AI Agents

Dokumen ini adalah sumber requirement untuk penambahan **Pengaturan**, **Opsi Pengembang**, dan **Network & Firewall** ke RHpanel.

Agent wajib:

1. Membaca repository aktual sebelum mengubah kode. ZIP RHpanel 2.0.1 yang menjadi dasar dokumen ini adalah snapshot, bukan jaminan bahwa working tree masih identik.
2. Memeriksa `README.md`, `index.js`, `server/config.js`, middleware autentikasi, route yang sudah ada, struktur frontend, sistem i18n, dan test yang relevan.
3. Mempertahankan pola CommonJS, Express, dependency injection pada route, frontend vanilla JavaScript, CSS modular, dan katalog bahasa yang digunakan proyek.
4. Tidak mengasumsikan framework, database, service manager, firewall backend, maupun package baru tersedia.
5. Mengimplementasikan hanya fase yang diminta. Jangan mulai fase lanjutan sebelum fase sebelumnya lulus acceptance criteria.
6. Tidak mengganti atau merombak fitur yang sudah ada kecuali benar-benar diperlukan dan perubahan tersebut dijelaskan.
7. Menulis test untuk perilaku baru dan menjalankan test yang relevan.
8. Tidak mengklaim fitur selesai jika hanya UI mockup, endpoint placeholder, atau simulasi tanpa operasi sistem yang nyata.
9. Jika environment tidak mendukung suatu operasi, tampilkan status unsupported dengan alasan yang jelas. Jangan berpura-pura berhasil.
10. Jika menemukan konflik antara dokumen ini dan kondisi repository terbaru, laporkan konflik sebelum melakukan perubahan destruktif. Pertahankan kompatibilitas dengan implementasi aktual.

### Definisi selesai

Sebuah fitur dianggap selesai jika:
- UI terhubung ke API nyata.
- API melakukan validasi input dan otorisasi.
- Operasi sistem memakai mekanisme yang sesuai dan tidak menyusun shell command dari input mentah pengguna.
- Error OS diterjemahkan menjadi respons yang dapat dipahami.
- Ada test untuk jalur sukses, kegagalan, dan kondisi tidak didukung.
- Dokumentasi penggunaan dan batasannya tersedia.
- Tidak merusak fitur lama.

---

## 1. Tujuan Produk

Menambahkan area **Pengaturan** pada RHpanel. Di dalamnya terdapat menu **Sistem** dan mekanisme tersembunyi untuk mengaktifkan **Opsi Pengembang**, terinspirasi dari Developer Options Android.

Opsi Pengembang ditujukan untuk kontrol lanjutan terhadap Linux host tempat RHpanel berjalan. Ini bukan sekadar kumpulan shortcut ke aplikasi bawaan, melainkan antarmuka administrasi sistem yang menggunakan hak akses proses RHpanel dan kemampuan OS yang benar-benar tersedia.

Prioritas produk:

1. Pengguna dapat mengetahui apakah RHpanel berjalan sebagai root.
2. Pengguna dapat membuka Opsi Pengembang melalui gesture tujuh kali ketuk pada informasi Hostname.
3. Jika root tersedia, Opsi Pengembang dapat diaktifkan.
4. Jika root tidak tersedia, aktivasi ditolak dengan penjelasan yang tepat.
5. Fase pertama menyediakan Network & Firewall yang benar-benar berfungsi.
6. Operasi jaringan berisiko tinggi dilindungi preview, konfirmasi, backup, dan rollback otomatis.
7. Fitur administrasi sistem lainnya ditambahkan secara bertahap.

### Bukan tujuan

- Mengubah RHpanel menjadi pengganti seluruh tool administrasi Linux.
- Menyediakan arbitrary root shell melalui API.
- Menjanjikan kompatibilitas universal untuk semua distro, kernel, container, VPS provider, atau firewall backend.
- Mengelola firewall host lain atau firewall provider cloud dari dalam RHpanel.
- Menganggap UID 0 selalu berarti kontrol penuh terhadap host.

---

## 2. Kondisi Basis RHpanel 2.0.1

Berdasarkan snapshot proyek yang diberikan:

- Backend menggunakan Node.js dan Express, dengan CommonJS.
- `index.js` merupakan composition root yang mendaftarkan middleware dan route serta menginjeksikan dependency.
- API berada di bawah `/api` dan melewati middleware autentikasi.
- Frontend menggunakan vanilla JavaScript, CSS modular, dan HTML.
- Terjemahan sistem memakai `public/lang/list.json` serta file `.lang`.
- RHpanel OS memiliki launcher dengan aplikasi bawaan:
  - File manager
  - Terminal
  - Processes
  - Packages
  - App manager
- Process manager sudah membaca proses host melalui `/proc` dan menyediakan aksi signal dengan perlindungan PID tertentu.
- Konfigurasi panel memiliki `scope = user|full`. Mode `full` tetap mengikuti UID dan Linux capabilities proses.
- Package backend aplikasi `.rpk` dapat berjalan dalam Bubblewrap sandbox dan akses jaringan dikontrol permission package.
- Default bind panel adalah `127.0.0.1`; dokumentasi menyarankan SSH tunnel atau reverse proxy HTTPS.
- Tidak ditemukan menu Pengaturan/Sistem yang sudah menjadi implementasi utama dalam snapshot. Agent harus memeriksa repository terbaru sebelum menyimpulkan hal yang sama.

### Implikasi arsitektur

- Jangan membuat ulang File Manager, Terminal, Processes, Packages, atau App Manager di Opsi Pengembang.
- Opsi Pengembang harus menjadi area Pengaturan tersendiri.
- Pemeriksaan privilege harus dilakukan backend.
- Operasi sistem harus dipisahkan dari route HTTP agar bisa diuji tanpa harus menjalankan firewall sungguhan.
- Jangan menganggap mode `scope = full` sama dengan root.
- Jangan menganggap proses panel yang berjalan dalam container memiliki kendali terhadap host.

---

## 3. Terminologi dan Model Akses

### 3.1 Root status

Backend minimal harus membedakan:

| Status | Makna |
|---|---|
| `root` | Effective UID proses adalah 0 |
| `non_root` | Effective UID proses bukan 0 |
| `restricted_root` | UID 0, tetapi capability, namespace, container, atau batas OS membuat kontrol tertentu tidak tersedia |
| `unknown` | Pemeriksaan tidak dapat diselesaikan |

Pemeriksaan awal di Linux dapat memakai `process.getuid()` dan `process.geteuid()`. Effective UID menjadi indikator utama hak akses proses saat ini. Hasil tersebut **bukan** bukti bahwa semua operasi host tersedia.

Capability dan dukungan operasi harus diperiksa secara terpisah. Hindari klaim “full root access” hanya berdasarkan UID.

### 3.2 Developer Options enabled

Status Opsi Pengembang adalah preferensi UI/fitur, bukan mekanisme otorisasi.

Kontrak wajib:
- Status aktivasi boleh disimpan secara persisten pada konfigurasi/data RHpanel.
- Status tidak boleh menjadi bukti otorisasi.
- Setiap API sensitif wajib memeriksa privilege dan kemampuan operasi saat request dijalankan.
- Jika privilege berubah atau operasi tidak lagi tersedia, API harus menolak operasi tersebut.
- UI harus dapat menampilkan bahwa opsi aktif tetapi sebagian kemampuan tidak tersedia.

### 3.3 Firewall direction

- **Inbound:** koneksi yang ditujukan ke host RHpanel/Linux.
- **Outbound:** koneksi yang dibuat host menuju tujuan lain.
- **Forwarded:** paket yang diteruskan host ke mesin/jaringan lain. Ini bukan inbound atau outbound lokal dan tidak termasuk scope fase pertama kecuali direncanakan terpisah.

Jangan mencampur chain `input`, `output`, dan `forward` dalam label UI.

---

## 4. Roadmap dan Urutan Fase

| Fase | Cakupan | Prioritas | Status |
|---|---|---|---|
| 0 | Discovery, desain teknis, dan fondasi | Wajib | Selesai |
| 1 | Pengaturan, Developer Options, Network & Firewall | **Implementasikan pertama** | Selesai |
| 2 | System Services | Menyusul | Selesai |
| 3 | System Diagnostics & Monitoring | Menyusul | Selesai |
| 4 | Kernel & System Configuration | Menyusul | Selesai |
| 5 | Environment, Runtime & Scheduled Tasks | Menyusul | Selesai |
| 6 | Filesystem, Users & Permissions | Menyusul | Selesai |
| 7 | Advanced Controls & Hardening | Opsional/bertahap | Belum dikerjakan |

Status diperbarui 27 Desember 2026. Fase 2 lulus 95 test; validasi pada host systemd mencakup status, daftar service, detail, dan journal secara read-only. Aksi yang mengubah service tidak dijalankan pada host; perilakunya diuji dengan mock `systemctl`.

Fase 3 lulus dalam suite 102 test. Validasi host dilakukan read-only untuk snapshot CPU, memory/swap, load, disk/inode dan I/O, network, listening ports, failed services, serta log kernel/boot/event. Snapshot polling 15 detik; tidak ada service atau konfigurasi host yang diubah.

Fase 4 lulus dalam suite 111 test. Validasi host read-only berhasil untuk kernel, allowlist sysctl, process limits, swap, modul kernel, hostname, dan timezone/sinkronisasi. Test perubahan memakai fixture/mock; tidak ada konfigurasi host yang diubah saat validasi.

Fase 5 lulus dalam suite 118 test. Inspector menampilkan environment dengan redaksi secret, PATH, inventory runtime/compiler dan shared libraries, crontab pengguna RHpanel, serta systemd timers. Test mutasi cron memakai mock untuk validasi, preview, konfirmasi pemilik, stale check, dan audit; tidak ada crontab host yang diubah.

Fase 6 lulus dalam suite 130 test. Validasi host filesystem dilakukan read-only untuk mount, kapasitas/inode, akun/grup, permission, dan ketersediaan quota/ACL; pada host validasi, tool quota dan ACL tidak tersedia sehingga bagian tersebut dilaporkan unavailable. Mutasi mount dan ACL diuji memakai fixture/process runner mock; tidak ada mount, ACL, atau `/etc/fstab` host yang diubah.

**Instruksi prioritas:** fase 0 dan fase 1 merupakan satu deliverable awal. Fase 2 dan seterusnya tidak boleh menghambat penyelesaian fase 1.

---

# FASE 0 — Discovery dan Fondasi

## 5. Repository Discovery

Sebelum coding, agent harus memeriksa:

- `README.md` dan `CHANGELOG.md`.
- `index.js` untuk pola registrasi route dan dependency injection.
- `server/config.js` untuk konfigurasi dan lokasi penyimpanan.
- `server/middleware/auth.js` untuk kontrak autentikasi API.
- `server/lib/errors.js` untuk pola error.
- `server/routes/processes.js` sebagai referensi route sistem yang ada.
- `public/index.html` dan `public/app.js`.
- `public/js/core/` untuk state, event, runtime, dan i18n.
- `public/js/os/` untuk integrasi RHpanel OS.
- `public/css/core/` dan `public/css/os/`.
- `public/lang/list.json`, `public/lang/id_ID.lang`, dan `public/lang/en_US.lang`.
- Test yang sudah ada serta script package manager proyek.

Agent harus membuat ringkasan singkat:
1. File yang akan ditambah.
2. File yang akan diubah.
3. API baru.
4. Dependensi OS yang dibutuhkan.
5. Risiko kompatibilitas.
6. Cara test tanpa mengubah firewall host.

## 6. Fondasi Backend

Buat pemisahan tanggung jawab. Nama folder boleh menyesuaikan konvensi repository aktual, tetapi tanggung jawab berikut wajib dipisahkan:

```text
server/
  routes/
    settings.js
    developer.js
    firewall.js
  services/
    system/
      privilege.js
      capabilities.js
      firewall/
        index.js
        nftables.js
        state.js
        validator.js
        rollback.js
        audit.js
  lib/
    ...
```

Struktur di atas adalah target konseptual, bukan perintah untuk membuat file kosong. Jangan membuat modul yang belum dipakai.

### Kontrak modul

- `privilege.js`: mendeteksi UID/EUID dan konteks privilege.
- `capabilities.js`: mendeteksi capability/limitasi yang relevan.
- `firewall/index.js`: facade/provider firewall.
- `firewall/nftables.js`: adapter khusus nftables.
- `firewall/state.js`: membaca dan menormalkan ruleset yang dikelola RHpanel.
- `firewall/validator.js`: validasi dan pemeriksaan konflik.
- `firewall/rollback.js`: backup, timer rollback, konfirmasi, dan pemulihan.
- `firewall/audit.js`: pencatatan operasi.
- Route hanya menangani HTTP, autentikasi yang sudah disediakan middleware, validasi request, pemanggilan service, dan response.

Jangan menaruh seluruh logic firewall di route atau frontend.

### Prinsip eksekusi proses

- Jangan memakai `exec()` dengan string command yang mengandung input pengguna.
- Gunakan `spawn()`/API proses dengan executable tetap dan array argumen.
- Validasi setiap argumen sebelum diteruskan ke proses OS.
- Jangan menerima arbitrary command, path binary, nama chain, atau potongan ruleset mentah dari frontend.
- Batasi ukuran output dan durasi proses.
- Tangani timeout, exit code, stderr, dan proses yang gagal dimulai.
- Jangan membocorkan secret atau data sensitif dalam log.

---

# FASE 1 — Pengaturan, Opsi Pengembang, Network & Firewall

## 7. Pengaturan dan Sistem

Tambahkan entry **Pengaturan** pada navigasi RHpanel yang sesuai dengan pola UI aktual. Di dalamnya, buat kategori **Sistem**.

Informasi Sistem minimal:
- Hostname.
- Operating system/distribution jika dapat dideteksi.
- Kernel release.
- Arsitektur.
- Uptime.
- Status privilege RHpanel.

Informasi harus berasal dari backend. Jika suatu informasi tidak tersedia, tampilkan `Tidak tersedia`, bukan nilai tebakan.

### 7.1 Gesture aktivasi

Pada halaman Sistem, informasi Hostname dapat diketuk tujuh kali untuk memulai aktivasi Opsi Pengembang.

Kontrak perilaku:
1. Hitung tujuh ketukan pada elemen Hostname.
2. Ketukan harus berada dalam jendela waktu yang wajar; rekomendasi awal 3 detik untuk menyelesaikan tujuh ketukan.
3. Reset hitungan jika jeda terlalu lama atau halaman ditinggalkan.
4. Setelah ketukan ketujuh, frontend meminta status privilege dari backend.
5. Backend menjadi sumber kebenaran.
6. Jangan mengaktifkan fitur hanya berdasarkan hitungan frontend.

Hasil:
- Jika root dan kemampuan dasar tersedia: tampilkan toast **“Opsi pengembang telah diaktifkan”** dan tampilkan menu Opsi Pengembang.
- Jika non-root: tampilkan toast/dialog **“Akses root diperlukan”** dengan keterangan RHpanel harus dijalankan dengan hak akses root.
- Jika UID 0 tetapi restricted: tampilkan **“Akses sistem terbatas”** dan jelaskan bahwa beberapa fitur mungkin tidak tersedia.
- Jika pemeriksaan gagal: tampilkan **“Tidak dapat memeriksa hak akses sistem”** dan alasan yang aman untuk ditampilkan.

Teks boleh dilokalkan melalui katalog i18n.

### 7.2 Persistensi dan deaktivasi

- Simpan status Developer Options pada penyimpanan konfigurasi RHpanel yang sesuai dengan pola proyek.
- Status tetap ada setelah reload/restart.
- Jika root tidak lagi tersedia, jangan tampilkan fitur seolah-olah dapat dipakai.
- Sediakan cara menonaktifkan Opsi Pengembang melalui Pengaturan.
- Menonaktifkan menu tidak boleh mengubah konfigurasi sistem yang telah diterapkan.

### 7.3 Menu Opsi Pengembang

Fase 1 hanya perlu menampilkan kategori yang sudah dikerjakan:
- Network & Security
  - Firewall
  - Inbound Rules
  - Outbound Rules
  - Firewall Status
  - Connection/Listening Ports overview jika didukung

Kategori fase berikutnya boleh ditampilkan sebagai roadmap/disabled state hanya jika jelas diberi label **Belum tersedia**. Jangan membuat tombol palsu.

---

## 8. Network & Firewall — Scope Fase 1

### 8.1 Firewall backend

Target awal: **nftables** pada Linux.

Alasan:
- Memiliki interface administrasi yang modern.
- Mendukung IPv4 dan IPv6 melalui family `inet`.
- Dapat mengelola chain input/output dan set untuk IP.
- Mendukung transaksi ruleset melalui batch, sehingga beberapa perubahan dapat diterapkan secara atomik.

Kontrak kompatibilitas:
- Deteksi apakah `nft` tersedia.
- Deteksi apakah proses memiliki hak yang diperlukan.
- Deteksi apakah nftables/kernel mendukung operasi yang dibutuhkan.
- Jika tidak tersedia, tampilkan status `unsupported`/`unavailable`.
- Jangan otomatis memasang paket firewall.
- Jangan diam-diam berpindah ke iptables.
- Provider tambahan (misalnya iptables) hanya boleh ditambahkan dalam fase terpisah dengan adapter dan test sendiri.

### 8.2 Jangan mengambil alih firewall yang sudah ada

Ini persyaratan kritis.

RHpanel tidak boleh:
- Menghapus seluruh ruleset nftables milik sistem.
- Mengganti ruleset firewall provider lain tanpa persetujuan eksplisit.
- Menghapus chain atau table yang tidak dibuat/dikelola RHpanel.
- Mengubah default policy global secara diam-diam.
- Menganggap ruleset kosong berarti aman untuk diinisialisasi tanpa pemeriksaan.

Desain yang disarankan:
- Gunakan table khusus RHpanel, misalnya `inet rhpanel`.
- Buat chain yang sesuai dan hook dengan priority yang terdokumentasi.
- Pastikan posisi dan interaksi dengan chain firewall lain dipahami.
- Ruleset RHpanel harus bisa dihapus tanpa merusak table milik pihak lain.
- Jika ruleset yang ada berpotensi konflik atau membuat hasil tidak deterministik, blokir perubahan dan tampilkan penjelasan.

Penting: urutan hook dan verdict pada nftables dapat memengaruhi apakah rule dari chain lain masih diproses. Implementasi harus diuji terhadap ruleset aktual; jangan menjanjikan bahwa table RHpanel selalu dapat meng-override semua firewall lain.

### 8.3 Inbound Firewall

Fungsi:
- Melihat status inbound filtering RHpanel.
- Menambah rule allow/block untuk source IP atau CIDR.
- Mengatur protocol TCP/UDP/ICMP bila didukung.
- Mengatur destination port/range untuk TCP/UDP.
- Menghapus atau menonaktifkan rule yang dikelola RHpanel.
- Melihat daftar rule dan deskripsinya.

Field rule konseptual:

```json
{
  "direction": "inbound",
  "action": "drop",
  "source": "203.0.113.10/32",
  "protocol": "tcp",
  "destinationPorts": [22],
  "enabled": true,
  "description": "Block suspicious source"
}
```

Validasi:
- IP/CIDR harus valid.
- Bedakan IPv4 dan IPv6.
- Protocol harus enum yang diizinkan.
- Port harus integer 1–65535.
- Port range harus valid dan dibatasi.
- Field yang tidak relevan untuk protocol tertentu harus ditolak atau diabaikan secara eksplisit.
- Jangan menerima string ruleset mentah.

### 8.4 Outbound Firewall

Fungsi:
- Menambah rule allow/block berdasarkan destination IP/CIDR.
- Memilih protocol.
- Memilih destination port/range.
- Mengelola rule per tujuan.
- Melihat status outbound filtering RHpanel.

Contoh rule:

```json
{
  "direction": "outbound",
  "action": "drop",
  "destination": "203.0.113.10/32",
  "protocol": "tcp",
  "destinationPorts": [443],
  "enabled": true,
  "description": "Block destination"
}
```

**Domain blocking bukan fitur native nftables.**

Domain harus diperlakukan sebagai fitur lanjutan dengan keterbatasan yang dijelaskan. Jangan membuat UI “block domain” yang hanya melakukan lookup satu kali lalu mengklaim pemblokiran domain menyeluruh.

Kemungkinan pendekatan lanjutan:
- DNS resolver filtering.
- Domain-to-IP set yang diperbarui berkala.
- Egress proxy/filtering untuk protokol yang didukung.

Risiko domain-to-IP:
- IP dapat berubah.
- Satu IP dapat dipakai banyak domain (shared hosting/CDN).
- DNS-over-HTTPS atau resolver alternatif dapat melewati filtering DNS biasa.
- QUIC/HTTP3 dan protokol non-HTTP memerlukan pertimbangan tersendiri.

Pada fase 1, outbound domain blocking **tidak wajib**. IP/CIDR, protocol, dan port adalah scope implementasi nyata.

### 8.5 Default policy

Fase 1 sebaiknya tidak menyediakan tombol global “Block All” sebagai aksi cepat.

Jika default policy akhirnya didukung:
- Harus menjadi operasi critical.
- Harus menampilkan dampak inbound/outbound secara terpisah.
- Harus membuat backup.
- Harus memulai rollback otomatis.
- Harus memerlukan konfirmasi eksplisit.
- Harus mempertahankan akses manajemen yang dipilih user jika memungkinkan, tetapi jangan menjanjikan bahwa auto-detection selalu benar.
- Jangan mengubah policy chain lain di luar table RHpanel.

### 8.6 Connection overview

Fase 1 boleh menyediakan read-only overview:
- Listening TCP/UDP ports.
- Local address dan port.
- PID/process jika dapat dipetakan.
- Established connections jika sumber sistem mendukung.

Jangan menyebutnya packet-level monitor atau live traffic analyzer jika implementasinya hanya membaca `/proc/net` atau output utilitas.

---

## 9. Firewall UI Contract

UI harus memakai bahasa yang jelas, tidak mengharuskan user menulis command.

### 9.1 Halaman Firewall

Komponen minimum:
- Status firewall RHpanel.
- Provider aktif (nftables).
- Status dukungan/privilege.
- Tab Inbound dan Outbound.
- Daftar rules.
- Add Rule.
- Edit/disable/delete rule.
- Deskripsi rule.
- Waktu perubahan terakhir jika tersedia.
- Riwayat operasi.

Tampilkan peringatan bahwa firewall RHpanel dapat berjalan berdampingan dengan firewall lain dan hasil akhir dipengaruhi seluruh ruleset host.

### 9.2 Form Add/Edit Rule

Field:
- Direction: Inbound / Outbound.
- Action: Allow / Drop.
- Address type: IP/CIDR.
- Address.
- Protocol.
- Port/range (opsional, tergantung protocol).
- Description.
- Enabled.

Form harus:
- Memvalidasi sebelum submit.
- Menampilkan error dekat field terkait.
- Tidak mengirim rule jika validasi gagal.
- Menjelaskan bahwa `drop` membuang paket tanpa balasan; jika implementasi juga mendukung `reject`, bedakan perilakunya.

### 9.3 Preview sebelum Apply

Sebelum konfigurasi diterapkan, tampilkan:
- Perubahan yang akan dilakukan.
- Direction dan action.
- IP/CIDR, protocol, port.
- Ruleset RHpanel sebelum/sesudah secara ringkas.
- Dampak yang diketahui.
- Warning jika rule berpotensi memblokir akses panel/SSH.

Preview harus berasal dari data yang sudah divalidasi backend, bukan sekadar string yang dirakit frontend.

### 9.4 Konfirmasi berdasarkan risiko

Klasifikasi minimal:

| Risiko | Contoh | UX |
|---|---|---|
| Low | Block satu IP tujuan/source tertentu | Preview + konfirmasi |
| Medium | Block port layanan tertentu | Preview + warning + konfirmasi |
| High | Rule luas seperti subnet besar atau port manajemen | Peringatan eksplisit + konfirmasi tambahan |
| Critical | Default drop, flush, perubahan yang dapat memutus seluruh akses | Konfirmasi berlapis + rollback wajib |

Risk level harus ditentukan backend berdasarkan semantik rule, bukan dipercaya dari nilai yang dikirim frontend.

---

## 10. Firewall Transaction dan Rollback Contract

Ini bagian paling kritis dari fase 1.

### 10.1 Prinsip

Setiap perubahan firewall yang dapat memutus konektivitas harus **reversible by default**.

- Simpan snapshot ruleset yang relevan sebelum perubahan.
- Validasi ruleset baru sebelum diterapkan.
- Terapkan perubahan secara atomik jika memungkinkan.
- Buat rollback job independen dari browser/WebSocket.
- Minta konfirmasi setelah perubahan.
- Jika tidak dikonfirmasi sampai deadline, rollback.
- Verifikasi bahwa rollback benar-benar berhasil.
- Catat semua hasil.

Jangan bergantung pada JavaScript timer frontend untuk rollback. Browser bisa ditutup, perangkat mati, atau koneksi terputus.

### 10.2 Alur transaction

1. Backend menerima permintaan perubahan.
2. Backend memvalidasi schema dan privilege.
3. Backend membaca ruleset saat ini.
4. Backend membuat backup/snapshot dengan metadata.
5. Backend menghasilkan candidate ruleset.
6. Backend melakukan syntax/check validation dengan mekanisme nftables yang sesuai.
7. Backend menghitung risk level.
8. Backend menyimpan transaction dengan ID acak dan deadline.
9. Backend menjadwalkan rollback independen.
10. Backend menerapkan candidate ruleset.
11. Backend memverifikasi hasil penerapan.
12. Frontend menampilkan status pending confirmation dan countdown.
13. User mengonfirmasi dari koneksi yang masih aktif.
14. Backend memverifikasi transaction ID, status, dan deadline.
15. Backend membatalkan rollback hanya setelah konfirmasi valid.
16. Jika timeout atau konfirmasi gagal, rollback dijalankan.
17. Backend memverifikasi rollback dan menulis audit record.

### 10.3 Durasi dan konfirmasi

- Nilai awal yang disarankan: 60 detik untuk operasi berisiko konektivitas.
- Durasi dapat menjadi konfigurasi internal yang tervalidasi.
- User harus melihat countdown yang berasal dari deadline backend.
- Konfirmasi harus dilakukan melalui API terautentikasi.
- Konfirmasi tidak boleh hanya mengandalkan state frontend.
- Transaction yang sudah expired tidak boleh dikonfirmasi.
- Transaction ID harus acak, tidak mudah ditebak, dan sekali pakai.

### 10.4 Proses rollback independen

Rollback tidak boleh hidup hanya di request handler atau browser.

Pilihan implementasi:
- Child process/helper terkelola yang tetap hidup setelah request selesai.
- Persistent job mechanism yang direcover saat panel restart.
- Systemd transient unit/timer bila tersedia dan implementasinya aman.

Agent harus memilih satu pendekatan setelah memeriksa cara RHpanel dijalankan (langsung, PM2, systemd, container). Jangan menganggap systemd selalu tersedia.

Jika proses RHpanel crash/restart:
- Pending transaction harus ditemukan kembali.
- Rollback harus tetap dapat dieksekusi.
- Status transaction tidak boleh dianggap confirmed hanya karena panel restart.
- Jika recovery tidak dapat dijamin pada environment tertentu, operasi berisiko tinggi harus ditolak di environment itu.

### 10.5 Batasan rollback

Rollback konfigurasi lokal tidak dapat menjamin pemulihan:
- Firewall provider/cloud security group.
- Network ACL di luar host.
- Perubahan routing eksternal.
- Kernel/provider yang tidak mengizinkan operasi.
- Akses yang terputus pada lapisan jaringan di luar kontrol host.

UI harus menyatakan batas ini. Untuk VPS, sarankan memastikan provider console/serial console tersedia sebelum perubahan critical.

### 10.6 Kegagalan rollback

Jika rollback gagal:
- Tampilkan status `rollback_failed`.
- Catat stderr/exit code yang sudah disanitasi.
- Jangan mengklaim sistem sudah pulih.
- Tampilkan instruksi recovery melalui console provider atau akses fisik.
- Jangan mencoba flush seluruh firewall sebagai “perbaikan otomatis”.

---

## 11. API Contract Fase 1

Semua endpoint berada di bawah `/api`, menggunakan autentikasi RHpanel yang sudah ada. Jangan membuat bypass auth.

Nama endpoint dapat disesuaikan dengan pola repository, tetapi semantik dan keamanan wajib sama.

### 11.1 System & Developer

| Method | Endpoint | Fungsi |
|---|---|---|
| GET | `/api/system/info` | Informasi host dan privilege |
| GET | `/api/developer/status` | Status Developer Options dan capability |
| PUT | `/api/developer/status` | Mengaktifkan/menonaktifkan menu Developer Options |

Contoh response `GET /api/system/info`:

```json
{
  "hostname": "server-01",
  "platform": "linux",
  "kernel": "6.x",
  "architecture": "x64",
  "uptimeSeconds": 12345,
  "privilege": {
    "status": "root",
    "uid": 0,
    "euid": 0,
    "capabilityStatus": "partial"
  }
}
```

Nilai contoh hanya ilustrasi. Jangan hardcode.

Contoh response `GET /api/developer/status`:

```json
{
  "enabled": true,
  "privilege": "root",
  "features": {
    "firewall": {
      "available": true,
      "provider": "nftables",
      "reason": null
    }
  }
}
```

### 11.2 Firewall

| Method | Endpoint | Fungsi |
|---|---|---|
| GET | `/api/developer/firewall/status` | Provider, dukungan, status |
| GET | `/api/developer/firewall/rules?direction=inbound` | Daftar rules RHpanel |
| POST | `/api/developer/firewall/rules/preview` | Validasi dan preview |
| POST | `/api/developer/firewall/transactions` | Membuat dan menerapkan transaction |
| GET | `/api/developer/firewall/transactions/:id` | Status transaction |
| POST | `/api/developer/firewall/transactions/:id/confirm` | Konfirmasi transaction |
| POST | `/api/developer/firewall/transactions/:id/rollback` | Meminta rollback |
| DELETE | `/api/developer/firewall/rules/:id` | Hapus rule melalui transaction aman |
| GET | `/api/developer/firewall/audit` | Riwayat operasi |

Setiap operasi mutasi harus menggunakan transaction mechanism. Jangan sediakan endpoint mutasi langsung yang melewati preview/rollback.

### 11.3 Error format

Ikuti pola error RHpanel yang ada. Secara konseptual:

```json
{
  "error": "operasi tidak didukung",
  "code": "FIREWALL_UNSUPPORTED",
  "details": {
    "reason": "nftables binary tidak ditemukan"
  }
}
```

Jangan mengirim stack trace, secret, command internal berbahaya, atau environment sensitif ke frontend.

Kode error minimum:
- `ROOT_REQUIRED`
- `PRIVILEGE_RESTRICTED`
- `FEATURE_UNSUPPORTED`
- `FIREWALL_UNAVAILABLE`
- `INVALID_RULE`
- `RULE_CONFLICT`
- `TRANSACTION_EXPIRED`
- `TRANSACTION_NOT_FOUND`
- `ROLLBACK_FAILED`
- `FIREWALL_APPLY_FAILED`
- `AUTH_REQUIRED`

---

## 12. Audit Log Contract

Semua mutasi firewall harus dicatat.

Field minimum:
- ID event.
- Timestamp.
- Actor/session identifier yang aman (jangan simpan token).
- Action.
- Direction.
- Rule/transaction ID.
- Risk level.
- Hasil: success, failed, rolled_back, rollback_failed.
- Error code jika gagal.
- Ringkasan perubahan sebelum/sesudah.

Audit log:
- Tidak boleh menyimpan token autentikasi.
- Tidak boleh menganggap frontend sebagai sumber actor tepercaya.
- Harus membatasi ukuran/retensi.
- Harus tahan terhadap input description yang mengandung newline/log injection.
- Jangan menulis secret atau seluruh environment process ke log.

---

## 13. Security Contract Fase 1

Wajib dipenuhi:

1. Semua API tetap dilindungi middleware autentikasi.
2. Pemeriksaan privilege dilakukan di backend untuk setiap operasi sensitif.
3. UID 0 tidak otomatis dianggap memiliki seluruh capability.
4. Tidak ada arbitrary shell command dari frontend.
5. Input IP/CIDR, protocol, port, ID, dan description divalidasi.
6. Path dan executable OS ditetapkan server, bukan pengguna.
7. Output proses OS dibatasi dan disanitasi.
8. Mutasi firewall memakai backup dan transaction.
9. Perubahan critical memakai rollback independen.
10. Tidak menghapus ruleset pihak lain.
11. Tidak menjalankan flush global.
12. Tidak otomatis mengubah konfigurasi SSH.
13. Jangan memblokir koneksi panel/SSH secara diam-diam.
14. UI tidak boleh mengklaim bahwa koneksi tetap aman hanya berdasarkan IP browser yang terdeteksi.
15. Error dan warning harus menjelaskan batas pemulihan.
16. Jangan menganggap IP request dari `req.ip` selalu benar kecuali `trust_proxy` dikonfigurasi dengan benar. Untuk firewall management, jangan jadikan IP request sebagai satu-satunya mekanisme allowlist otomatis.

### Perlindungan akses manajemen

Sistem boleh mendeteksi:
- IP client yang terlihat oleh backend.
- Port/interface bind RHpanel.
- Port SSH/listening socket jika bisa dideteksi.

Namun deteksi tersebut hanya advisory. NAT, reverse proxy, SSH tunnel, VPN, multi-hop proxy, dan provider firewall dapat membuat IP/port yang terdeteksi berbeda dari jalur akses sebenarnya.

Jika rule berpotensi memblokir akses manajemen:
- Tampilkan warning spesifik.
- Jangan otomatis menganggap alamat client adalah satu-satunya alamat yang perlu di-allow.
- Minta user memeriksa jalur akses alternatif.
- Terapkan rollback.

---

## 14. Testing & Acceptance Criteria Fase 1

### 14.1 Test privilege

- UID/EUID bukan 0 menghasilkan `non_root`.
- UID/EUID 0 menghasilkan root candidate.
- Capability/limitasi dapat membuat status restricted.
- Error pemeriksaan menghasilkan `unknown`, bukan root.
- Developer Options enabled tidak melewati pemeriksaan privilege.

### 14.2 Test gesture dan UI

- Tujuh ketukan dalam batas waktu memicu pemeriksaan.
- Kurang dari tujuh ketukan tidak mengaktifkan menu.
- Timeout mereset counter.
- Non-root menampilkan pesan akses root diperlukan.
- Root yang restricted menampilkan pesan akses terbatas.
- Status bertahan setelah reload.
- UI tidak menampilkan fitur aktif jika backend menyatakan unavailable.

### 14.3 Test firewall adapter

Gunakan fake adapter/mocked process runner untuk unit test. Jangan memodifikasi firewall host CI/developer saat test biasa berjalan.

- Validasi IPv4.
- Validasi IPv6.
- Validasi CIDR.
- Reject IP/CIDR invalid.
- Validasi protocol.
- Validasi port dan range.
- Reject input command injection.
- Membaca rules RHpanel.
- Tidak menghapus table yang bukan milik RHpanel.
- Unsupported jika nftables tidak tersedia.
- Menangani timeout dan exit code non-zero.

### 14.4 Test transaction

- Backup dibuat sebelum apply.
- Candidate ruleset divalidasi sebelum apply.
- Apply sukses menghasilkan pending confirmation.
- Confirm valid membatalkan rollback.
- Expired transaction tidak bisa dikonfirmasi.
- Timeout menjalankan rollback.
- Rollback memverifikasi hasil.
- Panel restart tidak membuat pending transaction otomatis confirmed.
- Rollback failure ditampilkan sebagai failure.
- Duplicate confirm tidak menjalankan operasi dua kali.
- Transaction ID tidak dapat ditebak secara sederhana.

### 14.5 Integration test

Test integrasi nftables hanya boleh berjalan:
- Di Linux environment disposable/VM/container khusus yang memang mendukung NET_ADMIN.
- Dengan ruleset test terisolasi.
- Setelah memastikan tidak ada koneksi manajemen host yang dipakai bersama.
- Dengan cleanup yang hanya menghapus resource test milik test tersebut.

Dilarang menjalankan test integrasi yang melakukan `nft flush ruleset` pada host developer, CI bersama, atau VPS produksi.

### 14.6 Acceptance gate fase 1

Fase 1 baru dinyatakan selesai jika:
- Menu Pengaturan dan Sistem tersedia.
- Gesture tujuh ketukan berjalan sesuai kontrak.
- Root/non-root/restricted terdeteksi backend.
- Opsi Pengembang dapat diaktifkan dan dinonaktifkan.
- Firewall status dapat dibaca.
- Inbound IP/CIDR rules dapat dikelola melalui UI dan API.
- Outbound IP/CIDR rules dapat dikelola melalui UI dan API.
- Rule preview dan validasi tersedia.
- Perubahan memakai transaction, backup, konfirmasi, dan rollback.
- Tidak ada arbitrary command execution.
- Test relevan lulus.
- Dokumentasi penggunaan dan keterbatasan diperbarui.

---

# FASE 2 — System Services

Tujuan: mengelola service Linux tanpa mengulang fungsi Terminal.

Fitur:
- Daftar systemd services.
- Status active/inactive/failed.
- Start, stop, restart.
- Enable/disable saat boot.
- Service detail dan dependency.
- Journal logs untuk service.
- Membuat custom unit dari template tervalidasi (bukan arbitrary unit tanpa review).
- Reload daemon jika diperlukan.

Kontrak:
- Deteksi systemd dan `systemctl`.
- Jika tidak tersedia, tampilkan unsupported.
- Operasi service memerlukan pemeriksaan privilege/permission.
- Lindungi service penting dan RHpanel dari tindakan tidak sengaja.
- Stop/restart RHpanel harus diberi warning karena dapat memutus sesi.
- Jangan mengeksekusi nama service mentah tanpa validasi.
- Custom unit harus melalui preview dan validasi.
- Jangan mengedit unit vendor secara langsung; gunakan override/drop-in bila sesuai.

Acceptance:
- Status service terbaca.
- Aksi service mengembalikan hasil nyata.
- Error permission/unknown service dibedakan.
- Service RHpanel yang sedang mengelola aksi tidak dapat dihentikan tanpa konfirmasi critical.
- Test memakai mock systemctl atau VM disposable.

---

# FASE 3 — System Diagnostics & Monitoring

Tujuan: menyediakan inspeksi sistem yang lebih lengkap dari Processes yang sudah ada.

Fitur:
- CPU, memory, swap, load average.
- Disk usage dan inode.
- Disk I/O.
- Network interface statistics.
- Listening ports.
- Kernel/system logs.
- Boot logs.
- Failed services.
- System health summary.
- Event monitor untuk event yang memang tersedia dari sumber OS.

Kontrak:
- Read-only pada fase awal.
- Batasi ukuran log dan rentang waktu.
- Jangan mengirim log tanpa filter dalam jumlah tidak terbatas.
- Sanitasi data sensitif.
- Beri label sumber dan waktu pengambilan data.
- Bedakan polling snapshot dari streaming event real-time.
- Hindari klaim real-time jika hanya polling.

Acceptance:
- Informasi berasal dari sumber OS.
- UI menunjukkan unavailable jika sumber tidak ada.
- Sampling tidak membebani host secara signifikan.
- Tidak menduplikasi seluruh fitur Processes.

---

# FASE 4 — Kernel & System Configuration

Tujuan: mengelola parameter sistem yang biasanya diubah lewat sysctl dan konfigurasi Linux.

Fitur:
- Kernel information.
- Kernel parameters (`sysctl`).
- System limits (`ulimit`/limits configuration).
- Swap information/management.
- Kernel modules inspection.
- Hostname configuration.
- Timezone/time synchronization information.

Kontrak:
- Pisahkan read-only inspector dan mutating controls.
- Tampilkan nilai aktif dan nilai persisten secara terpisah.
- Jelaskan apakah perubahan berlaku langsung, saat service restart, atau saat boot.
- Validasi nama parameter dengan allowlist/metadata.
- Jangan menerima key sysctl arbitrer tanpa validasi.
- Backup file konfigurasi sebelum edit.
- Perubahan yang memengaruhi jaringan atau boot harus memakai warning dan rollback yang sesuai.
- Jangan melakukan unload modul kernel tanpa konfirmasi critical dan dependency check.
- Jangan mengubah timezone/clock tanpa penjelasan dampak.

Acceptance:
- Perubahan memiliki preview.
- Nilai invalid ditolak.
- Konfigurasi persisten tidak ditulis ke file yang tidak dikelola RHpanel tanpa persetujuan.
- Ada cara rollback untuk file konfigurasi.

---

# FASE 5 — Environment, Runtime & Scheduled Tasks

Tujuan: memudahkan inspeksi runtime dan pengelolaan task terjadwal.

Fitur:
- Environment variables inspector.
- PATH inspector.
- Runtime/compiler inventory (Node.js, Python, PHP, Go, Java, GCC/Clang jika tersedia).
- Shared libraries inspector.
- Cron job manager.
- Scheduled task overview.

Kontrak:
- Default read-only untuk environment global.
- Secret environment variables harus disamarkan.
- Jangan menampilkan token/password/key.
- Menambah/mengubah cron harus melalui form terstruktur dan preview.
- Validasi cron expression.
- Tampilkan user yang menjalankan task dan command yang akan dijalankan.
- Jangan mengubah crontab user lain tanpa permission dan konfirmasi.
- Runtime inventory hanya mendeteksi; jangan otomatis memasang runtime.

Acceptance:
- Secret tidak bocor ke UI/log.
- Cron job dapat dibaca dan dikelola dengan validasi.
- Runtime yang tidak ada ditandai unavailable, bukan error fatal.

---

# FASE 6 — Filesystem, Users & Permissions

Tujuan: menyediakan inspeksi dan kontrol administrasi filesystem yang tidak sama dengan File Manager biasa.

Fitur:
- Mount information.
- Filesystem type/capacity.
- Mount/unmount.
- User/group inventory.
- Permission inspector.
- ACL inspector/editor.
- Disk quota information.
- Inode inspector.

Kontrak:
- Fitur mount/unmount berisiko tinggi.
- Jangan unmount filesystem yang sedang dipakai RHpanel atau root filesystem.
- Periksa mount dependencies dan busy state.
- Mount/unmount hanya menargetkan entri `/etc/fstab` yang cocok; fitur ini tidak mengedit `/etc/fstab`.
- User/group inventory bersifat read-only pada fase ini.
- Jangan menampilkan password hash.
- ACL editor hanya mengubah named user/group entry pada satu path dan memakai UID/GID numerik.
- Perubahan ACL menampilkan dampak mask/effective permission dan menolak permintaan recursive.
- Skip `statfs` pada filesystem virtual/network yang berpotensi menahan proses jika mount tidak responsif.

Acceptance:
- Read-only inspector berfungsi lebih dulu.
- Mutasi memiliki preview, konfirmasi, dan backup.
- Operasi berbahaya ditolak jika target tidak aman.
- Pemulihan backup juga memakai preview, konfirmasi, stale check, dan verifikasi.

---

# FASE 7 — Advanced Controls & Hardening

Fitur kandidat:
- Cgroups/resource limits.
- Process resource policy.
- Advanced network policy.
- DNS filtering integration.
- Domain blocklist dengan resolver/proxy integration.
- Security posture checks.
- Capability inspector lebih lengkap.
- Container/namespace inspector.
- System snapshot dan configuration diff.
- Emergency recovery assistant.

Kontrak:
- Setiap fitur harus punya design document tersendiri sebelum implementasi.
- Domain filtering tidak boleh mengklaim cakupan penuh jika DoH/DoT, QUIC, shared IP, atau protokol lain dapat melewati kebijakan.
- Resource limits harus menjelaskan scope (per process, service, user, atau cgroup).
- Security posture checks bersifat advisory kecuali ada mekanisme enforcement yang benar-benar diimplementasikan.
- Snapshot harus menjelaskan apa yang dicadangkan dan apa yang tidak.

---

## 15. UX Global untuk Semua Operasi Sistem

### 15.1 Pola operasi

Untuk operasi read-only:
- Tampilkan data, sumber, dan waktu update.
- Berikan refresh.
- Tampilkan unavailable/error dengan jelas.

Untuk operasi mutasi:
1. User memilih perubahan.
2. UI menampilkan ringkasan.
3. Backend memvalidasi.
4. UI menampilkan preview dan risk.
5. User mengonfirmasi.
6. Backend menjalankan operasi.
7. UI menampilkan hasil aktual.
8. Audit log diperbarui.

### 15.2 Risk labels

Gunakan label konsisten:
- Low
- Medium
- High
- Critical

Risk tidak boleh sekadar warna. Sertakan deskripsi konsekuensi.

### 15.3 Tidak ada success palsu

- Jangan menampilkan “berhasil” sebelum backend mengembalikan hasil sukses.
- Jangan menganggap exit code nol selalu berarti state sistem sudah sesuai; verifikasi state jika memungkinkan.
- Jika hasil tidak dapat diverifikasi, tampilkan “perintah berhasil dijalankan, status akhir belum dapat diverifikasi”.
- Error harus dapat ditindaklanjuti.

### 15.4 Responsive dan localization

- UI harus mengikuti layout RHpanel yang ada.
- Form dan tabel harus tetap usable di layar mobile.
- Semua teks UI baru memakai i18n.
- Minimal sediakan bahasa Indonesia dan Inggris.
- Jangan hardcode teks hanya di satu bahasa.

---

## 16. Konfigurasi, Data, dan Retensi

Agent harus menentukan lokasi data persisten dengan mengikuti pola konfigurasi RHpanel aktual.

Data yang mungkin dibutuhkan:
- Developer Options enabled.
- Firewall transaction metadata.
- Firewall snapshots/backups yang diperlukan untuk rollback.
- Audit log.
- Rule metadata/descriptions yang dimiliki RHpanel.

Aturan:
- Permission file sensitif harus dibatasi.
- Jangan menyimpan token autentikasi.
- Backup diberi timestamp dan ID.
- Batasi jumlah backup dan ukuran audit log.
- Jangan menghapus backup transaction yang masih pending.
- Data harus tahan terhadap restart.
- Format data harus versioned agar migrasi dapat dilakukan.

Jangan membuat database baru hanya untuk menyimpan beberapa metadata sederhana jika pola proyek tidak membutuhkannya. Pilih penyimpanan setelah inspeksi repository.

---

## 17. Dokumentasi Wajib

Setelah fase 1:
- Perbarui `README.md` dengan requirement dan batasan privilege.
- Dokumentasikan firewall provider yang didukung.
- Dokumentasikan bahwa nftables rules RHpanel tidak boleh menghapus ruleset eksternal.
- Dokumentasikan inbound/outbound dan perbedaan domain/IP filtering.
- Dokumentasikan rollback dan batasannya.
- Dokumentasikan VPS recovery melalui provider console.
- Dokumentasikan cara menjalankan test tanpa mengubah firewall host.
- Dokumentasikan status unsupported dan troubleshooting.

Setiap fase berikutnya harus menambahkan dokumentasi fitur, permission, dependency OS, dan risiko operasionalnya.

---

## 18. Larangan Implementasi

AI agent **dilarang** melakukan hal berikut:

1. Menjalankan `nft flush ruleset` pada host.
2. Menghapus table/chain firewall yang tidak dimiliki RHpanel.
3. Mengganti default policy global tanpa transaction dan rollback.
4. Menjalankan perintah OS yang dibentuk dari string input pengguna.
5. Menyediakan arbitrary root command API.
6. Menganggap frontend dapat menentukan status root.
7. Menganggap UID 0 sama dengan host root tanpa batasan.
8. Menganggap semua Linux memakai systemd/nftables.
9. Mengklaim domain blocking native pada nftables.
10. Mengklaim rollback berhasil tanpa verifikasi.
11. Mengandalkan browser timer untuk rollback.
12. Menjalankan integration test firewall pada VPS/host aktif.
13. Mengubah konfigurasi SSH atau firewall provider tanpa requirement eksplisit.
14. Mengubah atau menghapus fitur lama tanpa alasan dan test.
15. Menambahkan dependency npm atau package OS tanpa menjelaskan alasan, versi, dan alternatif.
16. Membuat UI dummy yang menampilkan status sukses padahal operasi belum diimplementasikan.

---

## 19. Deliverable Fase 1

Agent yang mengerjakan fase 1 harus menyerahkan:

- Pengaturan dan halaman Sistem.
- Gesture tujuh ketukan pada Hostname.
- Backend privilege inspection.
- Aktivasi/deaktivasi Opsi Pengembang.
- Menu Developer Options.
- Firewall status/provider detection.
- Inbound IP/CIDR rule management.
- Outbound IP/CIDR rule management.
- Rule validation dan preview.
- Risk classification.
- Transaction + backup + independent rollback.
- Audit log.
- UI warning/confirmation.
- Unit tests dan integration test aman.
- Dokumentasi README.
- Ringkasan file yang berubah.
- Daftar keterbatasan dan environment yang sudah diuji.

Tidak perlu mengimplementasikan System Services, Kernel Manager, Cron Manager, dan fitur fase berikutnya pada deliverable ini.

---

## 20. Template Laporan AI Agent

Setelah pekerjaan selesai, agent harus melaporkan dengan format:

```text
## Implementasi
- Fase:
- Fitur selesai:
- Fitur belum selesai:

## Perubahan
- File baru:
- File diubah:
- Dependency baru:

## Keamanan
- Pemeriksaan privilege:
- Validasi input:
- Backup:
- Rollback:
- Audit:

## Pengujian
- Test dijalankan:
- Hasil:
- Environment:
- Test yang tidak dapat dijalankan:

## Batasan
- Distro/kernel:
- Firewall provider:
- Container/capability:
- Risiko tersisa:

## Catatan
- Keputusan teknis:
- Potensi breaking changes:
- Langkah manual yang diperlukan:
```

---

## 21. Keputusan Produk yang Dikunci

Keputusan berikut menjadi baseline roadmap:

1. Opsi Pengembang dibuka dengan tujuh ketukan pada Hostname di Pengaturan → Sistem.
2. Backend memeriksa privilege; frontend tidak menjadi sumber kebenaran.
3. Root diperlukan untuk mengaktifkan fitur administrasi sistem, tetapi setiap operasi tetap memeriksa capability/permission secara spesifik.
4. Opsi Pengembang bukan pengganti autentikasi atau otorisasi backend.
5. Fase pertama berfokus pada Network & Firewall.
6. Firewall fase pertama memakai nftables sebagai provider awal dan tidak melakukan fallback diam-diam.
7. Inbound dan outbound dipisahkan dengan jelas.
8. Fase pertama memblokir/mengizinkan IP/CIDR, protocol, dan port; domain blocking ditunda karena membutuhkan desain resolver/proxy tersendiri.
9. Firewall RHpanel harus mengelola resource miliknya sendiri dan tidak menghapus ruleset pihak lain.
10. Perubahan berisiko konektivitas memakai preview, konfirmasi, backup, dan rollback independen.
11. Rollback harus diverifikasi dan tidak boleh bergantung pada browser.
12. Fitur lain masuk fase lanjutan dan tidak boleh menunda rilis fase pertama.

---

## 22. Prompt Eksekusi Singkat untuk AI Agent

Gunakan dokumen ini sebagai kontrak implementasi. Kerjakan **Fase 0 dan Fase 1 saja**. Mulai dengan membaca repository aktual dan memetakan file yang relevan. Setelah itu implementasikan Pengaturan → Sistem, aktivasi Opsi Pengembang melalui tujuh ketukan Hostname dengan pemeriksaan root di backend, lalu Network & Firewall berbasis nftables dengan inbound/outbound IP/CIDR rules.

Jangan mengerjakan fase lanjutan. Jangan membuat UI palsu. Jangan menghapus atau mengganti ruleset firewall yang sudah ada. Semua mutasi harus divalidasi, dipreview, diaudit, dan menggunakan transaction dengan backup serta rollback independen untuk perubahan yang berpotensi memutus koneksi. Jangan menjalankan test yang mengubah firewall host aktif. Jalankan test yang aman, perbarui dokumentasi, lalu laporkan hasil menggunakan template pada bagian 20.

Jika rollback independen tidak dapat dijamin pada environment target, jangan aktifkan operasi firewall berisiko tinggi pada environment tersebut. Laporkan keterbatasannya alih-alih menurunkan standar keselamatan.

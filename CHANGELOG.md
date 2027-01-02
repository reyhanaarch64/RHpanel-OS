# Changelog

## 0.11.0
- Tambah aplikasi bawaan Rcleaner untuk memindai cache APT, npm, node-gyp, versi Copilot lama, dan file kosong dengan nama berisi karakter kontrol. Item tidak dipilih otomatis dan penghapusan memerlukan konfirmasi.
- Perbaiki aksi konfirmasi publikasi file/folder agar request publikasi benar-benar dikirim setelah pengguna menyetujui dialog.

## 0.10.0
- Perbaiki seleksi terminal mobile dengan long-press pada posisi karakter yang disentuh, drag untuk memperluas seleksi, aksi salin, dan viewport yang tetap saat output terus masuk.
- Ganti toolbar terminal dengan keybar dua baris ala Termux di mobile; bar mengikuti keyboard virtual. Tambahkan `terminal.properties`, GUI Editor/Raw Edit, key, function key, potongan teks, macro, aksi clipboard, pengurutan, dan migrasi keybar lama.

## 0.9.1
- Perbaiki layar Opsi Pengembang yang kosong karena halaman membaca timestamp dari variabel yang tidak tersedia.
- Pindahkan tombol refresh informasi filesystem dari halaman Opsi Pengembang ke halaman Filesystem.

## 0.9.0
- Tambah Filesystem, Users & Permissions untuk mount, kapasitas/inode, inventory user/group, kuota akun RHpanel, serta inspector permission dan ACL.
- Tambah mount/unmount terbatas ke target aman dari `/etc/fstab`, dengan busy/dependency checks, preview, konfirmasi, stale check, backup, dan preview pemulihan; `/etc/fstab` tidak diubah.
- Tambah perubahan ACL non-rekursif untuk satu path dengan UID/GID numerik, preview dampak mask/effective permission, konfirmasi, backup, restore, dan verifikasi.

## 0.8.1
- Tampilkan environment, direktori PATH, dan shared libraries sebagai daftar terstruktur yang bisa dicari.

## 0.8.0
- Tambah Runtime & Scheduled Tasks untuk memeriksa environment yang telah disamarkan, PATH, runtime/compiler, shared libraries, serta cron dan systemd timers.
- Tambah pengelolaan crontab pengguna RHpanel dengan validasi ekspresi/perintah, preview, konfirmasi pemilik, pemeriksaan perubahan stale, dan audit tanpa menyimpan isi command.

## 0.7.1
- Perbaiki dan lengkapi terjemahan Basa Sunda, terutama untuk Opsi Pengembang, firewall, layanan sistem, diagnostik, dan konfigurasi sistem.

## 0.7.0
- Tambah halaman Kernel & System Configuration untuk info kernel, parameter sysctl allowlist, process/system limits, status swap, kernel modules, hostname, timezone, dan sinkronisasi waktu.
- Tambah perubahan sysctl, limits, hostname, timezone, dan swap melalui preview tervalidasi; konfigurasi persisten hanya ditulis ke file khusus yang dikelola RHpanel dengan backup dan rollback.
- Batasi pengelolaan sysctl ke parameter bernilai numerik allowlist; limits hanya untuk akun non-root yang ada; swap hanya untuk sumber aktif atau yang tercantum di `/etc/fstab`.
- Modul kernel tetap read-only; swapoff menolak jika memori tersedia tidak cukup, perubahan swap runtime tidak mengubah `/etc/fstab`, dan hostname/timezone menampilkan peringatan dampak.

## 0.6.0
- Tambah halaman System Diagnostics & Monitoring read-only untuk CPU, memory/swap, load, storage/inode, I/O, network, listening ports, failed services, dan log kernel/boot/event.
- Tambah snapshot polling 15 detik, rentang log dan jumlah baris terbatas, redaksi credential umum, label sumber/waktu, serta ringkasan kesehatan berbasis ambang sederhana.
- Tampilkan unavailable per sumber jika data OS, systemd, journal, atau izin tidak tersedia.

## 0.5.0
- Tambah System Services untuk melihat status, konfigurasi boot, detail dependency, dan journal logs service systemd.
- Tambah aksi start/stop/restart/enable/disable dengan validasi unit, pembeda error permission dan service yang tidak ditemukan, serta konfirmasi kritis untuk service penting dan unit RHpanel.
- Tambah pembuatan unit service Node.js dari template tervalidasi dengan preview, akun non-root, dan pemulihan file jika daemon-reload gagal.
- Opsi Pengembang kini dapat digunakan oleh proses root meski capability NET_ADMIN tidak tersedia; fitur firewall tetap memeriksa capability secara terpisah.

## 0.4.0
- Tambah info privilege host dan Opsi Pengembang dengan aktivasi tujuh ketukan pada Hostname.
- Tambah pengelolaan firewall nftables inbound/outbound berbasis IP/CIDR, dengan preview, audit, backup, konfirmasi, serta rollback otomatis.
- Tambah validasi dan test adapter firewall tanpa mengubah ruleset host saat test.

## 0.3.1
- Perbaiki label tab File manager dan status aplikasi agar mengikuti bahasa yang dipilih.
- Terjemahkan fallback error HTTP.

## 0.3.0
- Tambah 10 wallpaper sistem generatif, terpisah dari koleksi wallpaper pengguna.
- Tambah bahasa Sunda (`su_ID`) untuk antarmuka sistem dan aplikasi bawaan.

## 0.3.1
- Perbaiki label tab File manager dan status aplikasi agar mengikuti bahasa yang dipilih.
- Terjemahkan fallback error HTTP.

## 0.3.0
- Tambah 10 wallpaper sistem generatif, terpisah dari koleksi wallpaper pengguna.
- Tambah bahasa Sunda (`su_ID`) untuk antarmuka sistem dan aplikasi bawaan.

## 0.2.1
- Perbaiki pengaturan autentikasi pola: dialog konfirmasi sekarang mengirim urutan titik, bukan nilai boolean.
- Halaman login memakai wallpaper beranda yang diblur.
- Tambah pilihan autentikasi token, pola 3×3, atau PIN 6–12 digit; pola/PIN disimpan sebagai hash `scrypt` dan login web memakai session cookie.
- Tambah perintah CLI `npm run auth:recover` untuk memulihkan akses tanpa endpoint bypass web.

## 0.2.0

### Breaking
- `config.json` dihapus. Konfigurasi sekarang lewat `panel.conf` (format `key = value`). Lihat bagian Migrasi di README.
- `scope`: hanya `user` dan `full`. `home` diterima sebagai alias deprecated, `root` dihapus. Scope `user` mengikuti user yang menjalankan panel (`os.userInfo()`), bukan lagi tebakan dari environment.
- Ikon aplikasi `.rpk` harus PNG (persegi 128 sampai 1024 px, maks 512 KB) dan isinya divalidasi.
- Library frontend harus disalin dengan `npm run vendor` sebelum panel dibuka (tidak lagi dimuat dari CDN).

### Ditambahkan
- `panel.conf`: bind, port, scope, scope_path, token_file, data_dir, apps_dir, limit, `trust_proxy`, `storage_quota_mb`; pencarian lokasi berurutan; error menyebut nomor baris.
- Homescreen yang bisa diatur: halaman, dock, folder, drag dengan long-press, hapus dari home, app drawer dengan pencarian. Layout disimpan di server.
- Task manager ala Android: aplikasi `.rpk` tetap hidup di background, recent dengan badge aktif/di-suspend, batas instance otomatis dari memori perangkat, evict LRU, event `pause`/`resume`.
- App bawaan Pengaturan (tampilan, wallpaper, bahasa, beranda, aplikasi, terminal/file, keamanan, sistem, cadangan, tentang) dan app File publik.
- Wallpaper: upload dari perangkat atau pilih gambar dari disk server (PNG, JPEG, WebP, AVIF).
- Sistem bahasa (`lang/`, format `.lang`) untuk antarmuka sistem dan app bawaan: `id_ID` dan `en_US`. Pesan error server memakai kode `err.*` yang diterjemahkan di klien.
- Offline penuh: vendoring library frontend, CSP tanpa CDN, service worker yang menyimpan aset.
- Aplikasi `.rpk`: `RHpanel.storage` privat per aplikasi (juga untuk aplikasi tanpa backend), kuota, native addon (`native` di manifest), `iconBackground`, endpoint ikon dengan ETag.
- Keamanan: ganti token dari Pengaturan, kunci otomatis, daftar dan pencabutan blokir IP, log audit, edit limit `panel.conf` lewat whitelist.
- `trust_proxy` supaya pemblokiran IP benar di belakang reverse proxy.

### Diubah
- Sandbox backend diperketat: `--cap-drop ALL`, `--new-session`, bind `/etc` hanya file yang perlu.
- Limit ekstrak paket dinaikkan agar `node_modules` bisa dibawa (hingga 20000 file, 400 MB tidak terkompresi).
- Menu File manager hanya berisi menu file. Terminal, Processes, Packages, tema, info server, dan keluar dipindah ke ikon aplikasi atau Pengaturan.
- Terminal dan editor mengikuti pengaturan (ukuran huruf, scrollback, shell, lebar tab, wrap).

### Diperbaiki
- Ikon aplikasi tidak lagi rusak setelah 10 menit (sebelumnya memakai token yang kedaluwarsa).
- `RHpanel` bridge meneruskan `offset` pada `files.list`.
- Status terminal tidak lagi bergantung pada teks yang diterjemahkan.

### Pengujian
- 58 tes `node:test`: config, parser kv, PNG, prefs/layout, route (settings, wallpaper, security, lang, apps), vendoring, kelengkapan terjemahan, task manager, layout homescreen, dan render halaman Pengaturan dengan DOM tiruan.

## 0.1.0
- RHpanel OS awal: launcher, File manager, Terminal, Processes, Packages, App manager, dan aplikasi `.rpk`.

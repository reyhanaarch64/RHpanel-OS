# RHpanel OS

Panel administrasi VPS pribadi berbasis Node.js/Express dengan antarmuka ala OS mobile: file manager, terminal interaktif, process manager, package manager, Rcleaner, aplikasi pihak ketiga (`.rpk`), homescreen yang bisa diatur, dan app Pengaturan. Versi **0.11.0**.

Dibuat untuk dipakai sendiri. Panel ini memberi akses shell ke server, jadi perlakukan token seperti password root.

## Fitur

- **File manager**: jelajah, edit (CodeMirror, mode bahasa dimuat sesuai kebutuhan), unggah, zip/ekstrak, izin akses, publikasi file/folder lewat link publik. Publikasi bisa diberi nama, deskripsi Markdown (maks. 500 karakter), dan thumbnail opsional; daftar publik tersedia di `/publics`.
- **Terminal**: banyak sesi, xterm.js lewat WebSocket + PTY; keybar mobile dua baris yang naik mengikuti keyboard, function key dan macro yang bisa dikustomisasi, serta seleksi yang bisa disalin saat output streaming.
- **Processes** dan **Packages** (apt/dpkg).
- **Rcleaner**: scan cache APT, npm, node-gyp, versi Copilot lama, dan file kosong dengan nama berisi karakter kontrol; pengguna memilih sendiri item yang akan dibersihkan dan mengonfirmasi sebelum aksi.
- **Homescreen**: halaman, dock, folder, app drawer. Tahan ikon lalu geser untuk memindahkan, taruh di atas ikon lain untuk membuat folder, tarik ke tepi untuk pindah halaman.
- **Recent ala Android**: aplikasi `.rpk` tetap hidup di background (tanpa restart saat dibuka lagi) sampai kartunya di-swipe atau melewati batas jumlah instance.
- **Pengaturan**: tema, warna aksen, wallpaper (upload atau dari disk server), bahasa, kolom/dock, keamanan (token, pola 3×3, PIN 6–12 digit, kunci otomatis, IP terblokir, log), info sistem, ekspor/impor pengaturan.
- **Opsi Pengembang**: info privilege host, pengelolaan service systemd, diagnostik sistem read-only, firewall nftables, konfigurasi sysctl/system limits/swap/hostname/timezone, serta inspector environment, runtime/compiler, shared libraries, cron, dan systemd timer.
- **Offline penuh**: semua library frontend (xterm, CodeMirror, marked, dayjs, font) disalin ke `public/vendor`, tidak ada request ke CDN.
- **Bahasa**: Indonesia, English, dan Sunda untuk antarmuka sistem dan app bawaan. Bahasa lain bisa ditambah tanpa mengubah kode.

### Konfigurasi extra keys terminal

Keybar terminal dikonfigurasi lewat `terminal.properties` di `data_dir` (nilai `data_dir` dari `panel.conf`). File ini dibuat otomatis; konfigurasi keybar lama dari `settings.json` diimpor satu kali bila file belum ada. Ubah tombol lewat GUI Editor atau Raw Edit di Pengaturan > Terminal dan file. Keduanya membaca dan menyimpan file yang sama.

Setiap nilai properties berupa JSON satu baris. `extra-keys` menentukan dua baris dan urutannya; key bawaan ditulis langsung, sedangkan tombol kustom direferensikan dengan `@id`. Contoh:

```properties
# Terminal Extra Keys Configuration
extra-keys = [["ESC","CTRL","ALT","TAB","UP"],["LEFT","DOWN","RIGHT","HOME","END","@clear","@copy","@paste","@f1"]]
macro.clear = "clear\r"
button.clear = {"label":"CLEAR","action":"macro","macro":"clear"}
button.copy = {"label":"COPY","action":"copy"}
button.paste = {"label":"PASTE","action":"paste"}
button.f1 = {"label":"F1","action":"key","value":"F1"}
```

Macro dikirim sebagai input ke PTY terminal yang aktif (`\r` adalah Enter); macro tidak dijalankan oleh server. Key dan aksi button divalidasi. Konfigurasi rusak ditolak tanpa menimpa file, dan Raw Edit tetap tersedia untuk memperbaikinya.

## Instalasi

Kebutuhan: Linux dengan `/proc`, Node.js 20.19+ atau lebih baru, toolchain native untuk `node-pty` (`python3`, `clang`, `make`, `g++`), dan `bubblewrap` untuk scope `user` serta backend aplikasi. Script otomatis memasang Node.js 22 LTS jika belum memenuhi versi minimum.

### Instalasi otomatis (Debian/Ubuntu)

Clone repository, lalu jalankan script sebagai user biasa yang punya akses `sudo`:

```bash
git clone https://github.com/reyhanaarch64/RHpanel-OS.git rhpanel
cd rhpanel
sh run-panel.sh
```

Script memasang toolchain sistem, memasang Node.js 22 LTS jika Node.js 20.19+ belum tersedia, memasang dependency npm (`node-pty` termasuk), menyiapkan library frontend offline, dan membuat `panel.conf` serta token hanya jika belum ada. Script menjalankan satu proses RHpanel lewat PM2: proses yang sama melayani API, WebSocket terminal, dan frontend. Bind default tetap `127.0.0.1:9900`; gunakan reverse proxy HTTPS untuk akses luar. Jangan jalankan panel sebagai root.

Kalau memang ingin menjalankan panel dengan hak root, masuk sebagai root lalu jalankan `sh run-panel.sh --root`. Mode ini menolak jalan tanpa argumen eksplisit, memakai `scope = full` hanya untuk `panel.conf` baru, dan tidak mengubah konfigurasi yang sudah ada. Panel root bisa mengubah seluruh sistem; gunakan hanya jika paham risikonya, jaga token seperti password root, dan jangan expose port panel langsung ke internet.

### Instalasi manual

```bash
apt-get update
apt-get install -y git openssl python3 clang make g++ bubblewrap
cd rhpanel
npm install
npm run vendor            # salin library frontend ke public/vendor (sekali)
cp panel.conf.example panel.conf
openssl rand -hex 32 > token.txt
chmod 600 panel.conf token.txt
npm start
```

`npm run vendor` wajib dijalankan sebelum panel pertama kali dibuka, karena `index.html` memuat semua library dari `/vendor`. `npm run vendor:check` memverifikasi hash file dan memastikan tidak ada URL eksternal.

Buka `http://127.0.0.1:9900` (default hanya bind ke loopback), lalu masuk dengan isi `token.txt`. Untuk akses dari luar pakai reverse proxy HTTPS dan atur `trust_proxy` (lihat bawah).

## Konfigurasi: panel.conf

Format `key = value`, satu per baris, `#` untuk komentar. Key yang tidak dikenal ditolak dan error menyebut nomor barisnya. Restart panel setelah mengubah file.

Lokasi dicari berurutan: `--config=<path>`, `$RHPANEL_CONF`, `./panel.conf`, `~/.config/rhpanel/panel.conf`, `/etc/rhpanel/panel.conf`.

| key | default | keterangan |
|---|---|---|
| `bind` | `127.0.0.1` | alamat bind (IP atau hostname) |
| `port` | `9900` | port HTTP dan WebSocket |
| `scope` | `user` | `user` atau `full` (lihat bawah) |
| `scope_path` | kosong | folder untuk scope `user`; kosong = home user yang menjalankan panel |
| `token_file` | `token.txt` di folder panel | lokasi token |
| `data_dir` | `~/.rhpanel` | settings, layout, wallpaper, aplikasi |
| `apps_dir` | `<data_dir>/apps` | lokasi aplikasi terpasang |
| `max_read_bytes` | `5242880` | batas baca file teks |
| `max_auth_failures` | `5` | salah token berturut-turut sebelum IP diblokir |
| `auth_ban_minutes` | `15` | lama blokir |
| `file_ticket_minutes` | `5` | masa berlaku ticket unduhan |
| `websocket_ticket_seconds` | `120` | masa berlaku ticket terminal |
| `max_terminals` | `8` | jumlah terminal serentak |
| `trust_proxy` | `0` | jumlah hop reverse proxy yang dipercaya (0 = tanpa proxy) |
| `storage_quota_mb` | `100` | kuota data default per aplikasi `.rpk` |

### Scope

- `user` (default): file manager dan terminal dikunci ke home user yang menjalankan panel (atau `scope_path`). Terminal berjalan di dalam bubblewrap: filesystem host read-only di luar scope. Identitas user diambil dari proses (`os.userInfo()`), jadi panel yang dijalankan sebagai `reyhan` memakai `/home/reyhan`, dan sebagai root memakai `/root`.
- `full`: seluruh filesystem, tanpa sandbox tambahan. Hak akses sama dengan user proses. Instalasi package lewat apt hanya tersedia di mode ini.

`scope = home` masih diterima sebagai alias `user` (dengan peringatan). `root` sudah dihapus.

### Di belakang reverse proxy

Set `trust_proxy = 1` untuk satu lapis proxy (mis. nginx) supaya pemblokiran IP memakai IP klien, bukan IP proxy. Proxy harus meneruskan header `Upgrade`/`Connection` untuk WebSocket terminal dan `X-Forwarded-For`.

## Opsi Pengembang, System Services, dan Network & Firewall

Di **Pengaturan > Sistem**, ketuk nilai Hostname tujuh kali dalam tiga detik untuk membuka Opsi Pengembang. Aktivasi membutuhkan proses RHpanel berjalan sebagai root. Hak akses diperiksa backend pada setiap request; Opsi Pengembang tidak menggantikan autentikasi. Akses root terbatas tetap dapat membuka fitur yang didukung, sementara fitur yang butuh capability tambahan akan ditandai tidak tersedia.

**System Services** membutuhkan Linux dengan systemd dan `systemctl`. Halaman ini menampilkan status service, status saat boot, detail dependency, dan journal logs; aksi start/stop/restart serta enable/disable dijalankan langsung lewat `systemctl` dan membutuhkan root. Service penting dan unit yang sedang menjalankan RHpanel memerlukan konfirmasi dengan mengetik nama unit secara persis sebelum dihentikan, di-restart, atau dinonaktifkan.

Unit custom saat ini dibuat dari template tervalidasi untuk aplikasi Node.js. RHpanel memeriksa path, entrypoint, serta akun non-root, menampilkan isi unit untuk ditinjau, lalu menulis unit baru `rhpanel-custom-*.service` dan menjalankan `systemctl daemon-reload`. Unit tidak otomatis diaktifkan atau dijalankan, dan file unit vendor tidak diubah.

**System Diagnostics & Monitoring** adalah halaman read-only untuk CPU, memory/swap, load average, disk/inode dan I/O, statistik interface, listening TCP ports dan port UDP terikat, failed services, serta log kernel/boot/event. Data diambil dari sumber OS (`/proc`, `statfs`, `systemctl`, dan `journalctl`) dan tiap bagian menampilkan unavailable jika sumber atau izinnya tidak tersedia. Filesystem virtual dan jaringan dikecualikan dari statistik disk agar sampling tidak tersangkut pada mount eksternal. Snapshot diperbarui tiap 15 detik; ini polling, bukan streaming real-time. CPU dan rate I/O/network baru tersedia setelah dua sampel. Log dibatasi maksimal 100 baris di UI (200 di API), rentang satu jam untuk event dan tujuh hari untuk kernel/boot, dengan redaksi dasar untuk credential yang umum. Ringkasan kesehatan memakai ambang sederhana, bukan diagnosis.

**Runtime & Scheduled Tasks** menampilkan environment proses RHpanel dengan nilai credential disamarkan, direktori PATH, versi Node.js/Python/PHP/Go/Java/GCC/Clang yang tersedia, shared libraries dari `ldconfig`, crontab pengguna RHpanel, dan systemd timers. Runtime hanya dideteksi; RHpanel tidak memasang runtime. Perubahan cron dibatasi ke crontab pengguna RHpanel, divalidasi, dipreview, dikonfirmasi dengan nama pengguna, dan ditolak jika crontab berubah setelah preview. Systemd timers bersifat read-only.

**Filesystem, Users & Permissions** menampilkan mount, tipe filesystem, kapasitas/inode, inventaris akun/grup, kuota akun RHpanel, serta permission dan ACL path. Mount/unmount hanya tersedia untuk entri `/etc/fstab` yang cocok, memakai preview, konfirmasi exact mount point, pemeriksaan busy state, dan backup untuk pemulihan; RHpanel tidak mengubah `/etc/fstab`. ACL hanya dapat diubah pada satu path dengan UID/GID numerik, preview dampak mask, stale check, konfirmasi exact path, dan backup. Perubahan ini membutuhkan root dan Opsi Pengembang; user/group inventory bersifat read-only, password hash tidak dikirim, dan filesystem virtual/network tidak dipanggil untuk statfs agar mount yang tidak responsif tidak menahan panel.

Fase awal hanya mendukung **nftables** di Linux. RHpanel tidak memasang package firewall, tidak fallback ke iptables, dan tidak mengelola firewall provider/cloud. Jika binary, kernel, privilege, atau rollback worker tidak mendukung operasi, fitur ditandai tidak tersedia dan perubahan ditolak.

Rules dikelola hanya pada table `inet rhpanel` yang ditandai RHpanel. Table bernama sama yang tidak cocok dengan state RHpanel dianggap konflik; ruleset lain tidak dihapus atau di-flush. RHpanel memakai base chain inbound dan outbound dengan policy `accept`, sehingga tidak menyediakan tombol “block all” atau mengubah policy global. Aksi **Allow** membuat verdict `accept`, yang tidak membatalkan verdict drop dari chain firewall lain. Hasil akhirnya tetap bergantung pada seluruh ruleset host.

Setiap perubahan rule divalidasi dan diperiksa memakai `nft --check`, disimpan dengan snapshot privat, lalu diterapkan sebagai transaction. Rollback worker terpisah menunggu konfirmasi backend selama 60 detik; countdown UI berasal dari deadline backend. Transaction pending dipulihkan saat panel start ulang. Jika helper rollback tidak bisa dijalankan, operasi tidak diterapkan. Jika rollback gagal diverifikasi, RHpanel menandai kegagalan dan pemulihan harus dilakukan melalui console provider/serial console. Pastikan jalur pemulihan tersebut tersedia sebelum mengubah firewall.

Rule dapat memakai IP/CIDR IPv4 atau IPv6, protocol TCP/UDP/ICMP, dan destination port/range. Pemblokiran domain, forwarded traffic, deteksi firewall cloud, serta konfigurasi default policy tidak termasuk fase ini. Peringatan SSH/port panel hanya advisory; NAT, proxy, VPN, dan routing provider dapat membuat jalur akses berbeda dari yang terdeteksi.

Test firewall memakai adapter dan process runner palsu; `npm test` tidak mengubah firewall host. Test integrasi nftables hanya boleh dilakukan pada VM/container disposable khusus yang mendukung `NET_ADMIN`, tidak pada VPS atau host developer yang dipakai bersama.

## Antarmuka

- Navigasi bawah: Back, Home, Recent. Di layar sentuh: swipe dari tepi kiri = Back, swipe dari tepi bawah = Home.
- Home: swipe ke atas (atau tombol panah di atas dock) membuka app drawer. Tahan area kosong untuk menu home.
- Tahan ikon: terangkat dan bisa digeser. Zona di atas layar: Info, Hapus dari home, Uninstall. Lepas tanpa menggeser untuk menu aksi.
- Hapus dari home menyembunyikan ikon dari home, aplikasinya tetap ada di drawer (tahan ikon di drawer, pilih Pasang di home).
- Swipe ke atas pada kartu di Recent menghentikan aplikasi. Titik hijau berarti masih hidup di background, abu-abu berarti akan dimulai dari awal.
- Jumlah aplikasi hidup di background otomatis dari `navigator.deviceMemory` dan tekanan heap, bisa diatur di Pengaturan > Aplikasi. Ini hanya perkiraan: browser tidak bisa membaca RAM sisa secara akurat. Reload halaman mengakhiri semua instance.

## Menambah bahasa

Folder `lang/` berisi `list.json` dan file `.lang`:

```
# lang/list.json
{ "id_ID.lang": "Bahasa Indonesia", "en_US.lang": "English" }

# lang/en_US.lang  (key = value, {nama} = placeholder, \n = baris baru)
ui.masuk = Log in
os.open_app = Open {name}
```

Cara menambah: salin `lang/en_US.lang` jadi `xx_XX.lang`, terjemahkan nilainya, lalu daftarkan di `list.json`. Untuk bahasa pribadi tanpa mengubah proyek, taruh keduanya di `~/.config/rhpanel/lang/` (digabung dengan bawaan). Key yang hilang jatuh ke `en_US`, lalu ke key mentahnya. `npm test` memeriksa bahwa semua bahasa bawaan punya key dan placeholder yang sama. Sistem ini hanya untuk antarmuka sistem dan app bawaan, aplikasi `.rpk` mengatur bahasanya sendiri.

Pesan error dari server dikirim sebagai `{ error, code, params }`; klien menerjemahkan lewat key `err.*`.

## Aplikasi pihak ketiga (.rpk)

`.rpk` adalah arsip ZIP dengan `RhpanelManifest.json` di root. Pilih file `.rpk` di File manager lalu **Install app**. Contoh siap pakai ada di `examples/` (zip isinya, bukan folder induknya, lalu ganti ekstensi jadi `.rpk`).

```json
{
  "id": "rhpanel.hello",
  "name": "Hello RHpanel",
  "version": "1.0.0",
  "description": "Contoh UI custom dan backend Node.js sandbox",
  "entry": "ui/index.html",
  "icon": "assets/icon.png",
  "iconBackground": "#ffffff",
  "permissions": ["filesystem.read"],
  "storageQuotaMB": 50,
  "backend": { "entry": "backend/index.js", "autostart": true },
  "native": { "arch": ["x64", "arm64"], "libc": "glibc", "napi": 8 }
}
```

| field | aturan |
|---|---|
| `id` | huruf kecil, angka, `.` dan `-` |
| `version` | semver |
| `entry` | file HTML di `ui/` |
| `icon` | **PNG saja**, di `assets/`, persegi 128 sampai 1024 px (disarankan 512), maks 512 KB. Isi file diperiksa (signature dan header), bukan hanya ekstensi |
| `iconBackground` | opsional, `#rrggbb`, alas untuk PNG transparan |
| `permissions` | `filesystem.read`, `filesystem.write`, `network` |
| `storageQuotaMB` | opsional, 1 sampai 4096; default dari `storage_quota_mb` |
| `backend` | opsional, proses Node.js di sandbox |
| `native` | wajib bila paket berisi file `.node` |

### Bridge `window.RHpanel`

UI berjalan di iframe terisolasi (`sandbox="allow-scripts allow-forms"`, tanpa akses jaringan langsung, tanpa `localStorage`).

```js
await RHpanel.backend('/status', 'GET');             // ke backend lewat Unix socket
await RHpanel.files.list('/path'); RHpanel.files.read(path);
await RHpanel.files.write(path, content);            // hanya file yang sudah ada
await RHpanel.storage.set('k', { a: 1 });            // penyimpanan privat app ini
await RHpanel.storage.get('k'); RHpanel.storage.remove('k'); RHpanel.storage.keys();
addEventListener('rhpanel:pause', ...);              // app dikirim ke background
addEventListener('rhpanel:resume', ...);             // app dipakai lagi (RHpanel.state: 'active' | 'paused')
```

`files.*` mengikuti scope panel dan butuh permission; folder data internal RHpanel tidak pernah bisa diakses. `RHpanel.storage` tidak butuh permission, nilainya dibatasi 1 MB per key, dan total data mengikuti kuota.

### Backend, dependency, dan native addon

- Backend dijalankan di Bubblewrap: `--unshare-all`, `--cap-drop ALL`, `--new-session`, hanya `/usr`, folder aplikasi, dan file `/etc` yang perlu (resolv.conf hanya bila `network`) yang terlihat. Network mati kecuali ada permission `network`. Komunikasi lewat `process.env.RHPANEL_SOCKET`.
- Setiap aplikasi **membawa `node_modules` sendiri**. Installer tidak menjalankan `npm install` maupun lifecycle script. Supaya paket kecil, bundle backend jadi satu file (mis. `esbuild --bundle --platform=node`).
- Native addon didukung. Deklarasikan `native.arch` (dan opsional `libc`, `napi`). Installer menolak paket yang tidak cocok dengan server, dan menolak paket berisi `.node` tanpa deklarasi. Pakai N-API supaya ABI stabil antar versi Node. Addon dijalankan sebagai kode native di sandbox yang sama, jadi pasang hanya paket yang dipercaya. Jika `~/.rhpanel` berada di mount `noexec`, `dlopen` akan gagal.
- Data aplikasi ada di `<apps_dir>/<id>/data`, terpisah per aplikasi, dan dipertahankan saat update. Backend yang melewati kuota dihentikan.

## Keamanan

- Metode login default memakai token plaintext di `token_file` supaya mudah diganti lewat shell. Mode pola/PIN menyimpan salt dan hash `scrypt` di `<data_dir>/auth.json` (folder `0700`, file `0600`); hanya satu metode aktif. Keduanya tetap dilindungi rate limit.
- Login web memakai session cookie `HttpOnly`, `Secure`, `SameSite=Strict` yang kedaluwarsa setelah 12 jam; credential login tidak disimpan di `localStorage`. Wallpaper yang dipilih untuk beranda juga tampil blur di halaman login dan karena itu dapat dilihat tanpa login.
- Jika pola/PIN terlupa, jalankan `npm run auth:recover` sebagai user OS yang menjalankan panel untuk kembali ke token di `token_file`. Tambahkan `-- --new-token` untuk mengganti token yang terlupa, lalu restart proses panel, misalnya `pm2 restart rhpanel`.
- Setelah `max_auth_failures` kegagalan, IP diblokir `auth_ban_minutes` menit. Daftar blokir ada di memori (hilang saat restart) dan bisa dicabut dari Pengaturan > Keamanan.
- CSP: `script-src 'self'` tanpa CDN. Ganti token dari Pengaturan menulis ulang `token_file` dan membuat sesi lain tidak valid.
- Pengaturan > Sistem hanya mengizinkan mengubah limit di whitelist. `bind`, `port`, dan `scope` hanya bisa diubah lewat file.
- Jalankan panel sebagai user biasa kecuali memang butuh `scope = full`.

## Migrasi dari 0.1.0

1. `config.json` dihapus. Pindahkan nilainya ke `panel.conf` (nama key sekarang `snake_case`, mis. `maxTerminals` menjadi `max_terminals`, `scopePath` menjadi `scope_path`).
2. `scope`: `home` dan `root` menjadi `user`, `full` tetap.
3. Jalankan `npm install` lalu `npm run vendor`.
4. Aplikasi `.rpk` lama: ganti `icon` ke PNG dan pastikan memenuhi aturan di atas.
5. Layout home dan pengaturan disimpan di `<data_dir>`. Susunan ikon lama tidak ada, semua aplikasi muncul otomatis di home.

## Pengembangan

```bash
npm test               # server/ dan public/js/ (node:test)
npm run vendor:check   # verifikasi library lokal
```

Struktur: `index.js` (composition root), `server/` (config, route, layanan), `public/` (frontend vanilla, tanpa build), `lang/`, `scripts/vendor.js`, `examples/`.

## Batasan yang diketahui

- Mencabut permission aplikasi per aplikasi belum ada.
- Drag ikon dari drawer ke home belum ada; gunakan menu tahan "Pasang di home".
- Frontend belum diuji otomatis di browser nyata; gesture sentuh (drag, swipe) perlu dicoba di perangkat.
- Pemblokiran IP dan statistik audit hanya di memori.

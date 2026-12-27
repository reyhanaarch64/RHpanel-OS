# aturan kerja proyek

- untuk fitur besar, perubahan lintas subsistem, refactor, atau perbaikan yang berpotensi menimbulkan regresi, kerjakan di branch terpisah dari `main` dengan format `features/<nama-singkat>` (contoh: `features/system-wallpapers`).
- mulai branch dari `main` terbaru setelah memeriksa status worktree. Jangan menimpa, membuang, atau ikut meng-commit perubahan lokal lain tanpa izin.
- perubahan kecil dan berisiko rendah boleh dikerjakan di branch yang sedang aktif.

## aturan versi semver

Gunakan format `MAJOR.MINOR.PATCH` (contoh: `0.2.1`).

- **Patch** naik untuk perbaikan bug atau koreksi pada fitur yang sudah ada, tanpa perubahan fitur yang terasa besar.
- **Minor** naik untuk fitur baru atau penambahan/perubahan fitur yang dampaknya cukup terasa.
- **Major** hanya naik saat aplikasi dinilai sudah matang dan siap ke tahap mayor. Kematangan dan kesiapan rilis harus dikonfirmasi pemilik proyek; jangan menaikkan major tanpa konfirmasi eksplisit.
- Jika satu rilis mencakup beberapa kategori perubahan, gunakan level tertinggi yang sesuai.
- Saat versi dinaikkan, sinkronkan `package.json`, `package-lock.json`, `server/config.js`, README, dan changelog.

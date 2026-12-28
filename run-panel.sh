#!/bin/sh
set -eu

PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_NAME=rhpanel
RUN_USER=$(id -un)

fail() {
  printf 'run-panel: %s\n' "$*" >&2
  exit 1
}

say() {
  printf '\n==> %s\n' "$*"
}

if [ "$(id -u)" -eq 0 ]; then
  fail "jalankan sebagai user biasa yang punya sudo, bukan sebagai root"
fi
if [ ! -f /etc/debian_version ] || ! command -v apt-get >/dev/null 2>&1; then
  fail "script ini mendukung Debian/Ubuntu dan turunan yang memakai apt"
fi
if ! command -v sudo >/dev/null 2>&1; then
  fail "sudo belum tersedia; pasang sudo atau jalankan langkah instalasi manual dari README"
fi

sudo -v

say "memasang toolchain dan utilitas sistem"
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg openssl python3 clang make g++ bubblewrap

node_supported() {
  command -v node >/dev/null 2>&1 &&
    command -v npm >/dev/null 2>&1 &&
    node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 20 || (major === 20 && minor >= 19) ? 0 : 1)' >/dev/null 2>&1
}

if ! node_supported; then
  say "memasang Node.js 22 LTS dari repository bertanda tangan NodeSource"
  architecture=$(dpkg --print-architecture)
  case "$architecture" in
    amd64|arm64) ;;
    *) fail "arsitektur $architecture belum didukung oleh repository NodeSource yang dipakai script ini" ;;
  esac

  TMP_DIR=$(mktemp -d)
  cleanup() {
    rm -f "$TMP_DIR/nodesource-key.asc" "$TMP_DIR/nodesource-keyring.gpg" "$TMP_DIR/nodesource.sources"
    rmdir "$TMP_DIR" 2>/dev/null || true
  }
  trap cleanup 0
  trap 'exit 1' HUP INT TERM

  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o "$TMP_DIR/nodesource-key.asc"
  gpg --dearmor --output "$TMP_DIR/nodesource-keyring.gpg" "$TMP_DIR/nodesource-key.asc"
  sudo install -d -m 0755 /usr/share/keyrings
  sudo install -m 0644 "$TMP_DIR/nodesource-keyring.gpg" /usr/share/keyrings/rhpanel-nodesource.gpg
  printf 'Types: deb\nURIs: https://deb.nodesource.com/node_22.x\nSuites: nodistro\nComponents: main\nArchitectures: %s\nSigned-By: /usr/share/keyrings/rhpanel-nodesource.gpg\n' "$architecture" > "$TMP_DIR/nodesource.sources"
  sudo install -m 0644 "$TMP_DIR/nodesource.sources" /etc/apt/sources.list.d/rhpanel-nodesource.sources
  sudo apt-get update
  sudo apt-get install -y nodejs
  PATH="/usr/bin:/bin:$PATH"
  export PATH
  node_supported || fail "Node.js 20.19+ dan npm belum tersedia setelah instalasi"
fi

say "menyiapkan konfigurasi default tanpa menimpa konfigurasi yang sudah ada"
cd "$PROJECT_DIR"
if [ ! -f panel.conf ]; then
  cp panel.conf.example panel.conf
fi
umask 077
if [ ! -s token.txt ]; then
  openssl rand -hex 32 > token.txt
fi
chmod 600 panel.conf token.txt

say "memasang dependency proyek, termasuk node-pty, lalu menyiapkan frontend offline"
npm ci
npm run vendor

if ! command -v pm2 >/dev/null 2>&1; then
  say "memasang PM2"
  global_prefix=$(npm prefix -g)
  if [ -w "$global_prefix" ]; then
    npm install --global pm2
  else
    sudo "$(command -v npm)" install --global pm2
  fi
fi

PM2_BIN=$(command -v pm2 2>/dev/null || true)
if [ -z "$PM2_BIN" ]; then
  PM2_BIN="$(npm prefix -g)/bin/pm2"
fi
[ -x "$PM2_BIN" ] || fail "PM2 tidak ditemukan setelah instalasi"

say "menjalankan backend dan frontend RHpanel lewat PM2"
process_state=$(
  "$PM2_BIN" jlist |
    node -e '
      const path = require("path");
      let input = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", chunk => input += chunk);
      process.stdin.on("end", () => {
        const [name, cwd, script] = process.argv.slice(1);
        const processInfo = JSON.parse(input).find(item => item.name === name);
        if (!processInfo) return;
        const env = processInfo.pm2_env || {};
        const sameApp = env.pm_cwd === cwd && path.resolve(env.pm_exec_path || "") === script;
        process.stdout.write(sameApp ? "same" : "conflict");
      });
    ' "$APP_NAME" "$PROJECT_DIR" "$PROJECT_DIR/index.js"
)

case "$process_state" in
  same) "$PM2_BIN" restart "$APP_NAME" --update-env ;;
  conflict) fail "PM2 sudah punya app bernama $APP_NAME dari lokasi lain; hentikan atau ganti namanya dahulu" ;;
  *) "$PM2_BIN" start "$PROJECT_DIR/index.js" --name "$APP_NAME" --cwd "$PROJECT_DIR" ;;
esac

if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
  sudo env "PATH=$PATH" "$PM2_BIN" startup systemd -u "$RUN_USER" --hp "$HOME"
fi
"$PM2_BIN" save

printf '\nRHpanel berjalan lewat PM2 sebagai %s.\n' "$APP_NAME"
printf 'alamat lokal: http://127.0.0.1:9900\n'
printf 'token login: %s/token.txt (jangan dibagikan)\n' "$PROJECT_DIR"
printf 'log: %s logs %s\n' "$PM2_BIN" "$APP_NAME"
printf 'frontend dan API disajikan oleh proses backend yang sama.\n'

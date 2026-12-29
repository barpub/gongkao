#!/usr/bin/env bash
set -euo pipefail

# Run after flutter build linux --release. An alternate bundle/output can be supplied to CI.
client_dir="$(cd "$(dirname "$0")/.." && pwd)"
bundle="${1:-$client_dir/build/linux/x64/release/bundle}"
output="${2:-$client_dir/../downloads/kaogong-linux-amd64.deb}"
version="$(awk '/^version:/{split($2,parts,"+");print parts[1];exit}' "$client_dir/pubspec.yaml")"
if [ "$(uname -m)" != x86_64 ] || [ ! -x "$bundle/kaogong" ] || [ ! -s "$bundle/lib/libapp.so" ]; then
  echo '请先编译 Linux x64 发行版' >&2
  exit 1
fi
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/DEBIAN" "$stage/opt/kaogong" "$stage/usr/bin" "$stage/usr/share/applications" "$stage/usr/share/icons/hicolor/scalable/apps" "$(dirname "$output")"
cp -a "$bundle/." "$stage/opt/kaogong/"
ln -s /opt/kaogong/kaogong "$stage/usr/bin/kaogong"
install -m644 "$client_dir/assets/kaogong-icon.svg" "$stage/usr/share/icons/hicolor/scalable/apps/kaogong.svg"
cat > "$stage/usr/share/applications/kaogong.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=公考智学站
Exec=/opt/kaogong/kaogong %u
Icon=kaogong
Terminal=false
Categories=Education;Video;
MimeType=x-scheme-handler/kaogong;
StartupWMClass=cn.kaogong.kaogong
DESKTOP
cat > "$stage/DEBIAN/control" <<CONTROL
Package: kaogong
Version: $version
Architecture: amd64
Section: education
Priority: optional
Maintainer: Kaogong
Depends: libgtk-3-0 | libgtk-3-0t64, libsecret-1-0, libmpv2, libepoxy0, libstdc++6, libgl1, xdg-utils
Recommends: fonts-noto-cjk | fonts-wqy-zenhei, gnome-keyring | keepassxc
Description: 公考智学站 Linux 客户端
 课程播放、随堂作答、讲义、笔记与错题同步。
CONTROL
chmod 0755 "$stage/DEBIAN" "$stage/opt/kaogong/kaogong"
dpkg-deb -Zxz -z4 --threads-max=2 --root-owner-group --build "$stage" "$output"

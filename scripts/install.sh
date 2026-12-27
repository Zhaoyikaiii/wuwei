#!/usr/bin/env sh
set -eu

REPO="${WUWEI_REPO:-Zhaoyikaiii/wuwei}"
VERSION="${WUWEI_VERSION:-latest}"
NO_LAUNCH="${WUWEI_NO_LAUNCH:-0}"

say() {
  printf '%s\n' "Wuwei: $*"
}

fail() {
  printf '%s\n' "Wuwei: error: $*" >&2
  exit 1
}

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    fail "required command '$1' was not found in PATH"
  fi
}

verify_sha256() {
  file_path="$1"
  sums_path="$2"
  asset_name="$3"

  expected="$(awk -v name="$asset_name" '$2 == name || $2 == "*" name { print $1; exit }' "$sums_path")"
  if [ -z "$expected" ]; then
    fail "checksum entry for $asset_name not found in SHA256SUMS.txt"
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file_path" | awk '{ print $1 }')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file_path" | awk '{ print $1 }')"
  else
    fail "neither sha256sum nor shasum is available to verify download integrity"
  fi

  if [ "$actual" != "$expected" ]; then
    fail "SHA-256 mismatch for $asset_name (expected $expected, got $actual)"
  fi
}

check_app() {
  for part in "$1" "$1/Contents" "$1/Contents/MacOS" "$1/Contents/MacOS/Wuwei"; do
    [ ! -L "$part" ] || fail "refusing a symlink at $part"
  done
  [ -f "$1/Contents/MacOS/Wuwei" ] && [ -x "$1/Contents/MacOS/Wuwei" ] ||
    fail "expected a Wuwei application bundle at $1"
}

check_install_dir() {
  if [ "$platform" = "darwin-arm64" ]; then
    if [ -e "$app_dst" ] || [ -L "$app_dst" ]; then
      check_app "$app_dst"
      return
    fi
    # The default Applications folder is shared with other apps.
    [ -n "${WUWEI_INSTALL_DIR:-}" ] || return 0
  else
    [ ! "$install_dir" -ef "$HOME/.local/bin" ] || fail "choose a desktop install directory outside ~/.local/bin"
    # The CLI bundle also contains wuwei and wuwei-hostd.
    if [ -f "$install_dir/wuwei" ] && [ -x "$install_dir/wuwei" ] &&
       [ -f "$install_dir/wuwei.desktop" ] && [ ! -L "$install_dir/wuwei" ] &&
       [ ! -L "$install_dir/wuwei.desktop" ]; then
      return
    fi
  fi
  entries=$(ls -Aq "$install_dir") || fail "cannot inspect $install_dir"
  [ -z "$entries" ] || fail "choose an empty directory or an existing Wuwei desktop installation: $install_dir"
}

link_desktop() {
  bin_dir="$HOME/.local/bin"
  mkdir -p "$bin_dir"
  link="$bin_dir/wuwei"
  if [ ! -e "$link" ] && [ ! -L "$link" ]; then
    ln -s "$1" "$link"
  elif [ ! -L "$link" ] || [ ! "$link" -ef "$1" ]; then
    say "Kept the existing $link. To launch Wuwei Desktop, run '$1'."
  fi
}

install_launcher() {
  desktop_dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  desktop_file="$desktop_dir/wuwei.desktop"
  # Don't put unescaped field codes or control characters into an Exec line.
  case "$install_dir" in
    *[[:cntrl:]]*|*'%'*|*'"'*|*'\'*|*'$'*|*'`'*)
      say "Skipped launcher because the install path needs special escaping."
      return ;;
  esac
  mkdir -p "$desktop_dir"
  if [ -L "$desktop_file" ] || [ -e "$desktop_file" ]; then
    if [ -L "$desktop_file" ] || [ ! -f "$desktop_file" ] ||
       ! grep -Fxq -e "Exec=$install_dir/wuwei %U" -e "Exec=\"$install_dir/wuwei\" %U" "$desktop_file"; then
      say "Kept the existing launcher at $desktop_file."
      return
    fi
  fi
  WUWEI_DIR="$install_dir" awk '
    /^Exec=/ { print "Exec=\"" ENVIRON["WUWEI_DIR"] "/wuwei\" %U"; next }
    /^Icon=/ { print "Icon=" ENVIRON["WUWEI_DIR"] "/wuwei.png"; next }
    { print }
  ' "$install_dir/wuwei.desktop" > "$tmp_dir/wuwei.desktop"
  mv -f "$tmp_dir/wuwei.desktop" "$desktop_file"
}

cleanup() {
  # Restore the previous bundle if the second rename failed or was interrupted.
  if [ -d "$tmp_dir/previous.app" ] && [ ! -e "$app_dst" ]; then
    mv "$tmp_dir/previous.app" "$app_dst" || {
      say "Could not restore Wuwei.app. The backup is in $tmp_dir/previous.app"
      return
    }
  fi
  rm -rf "$tmp_dir"
}

main() {
  need_cmd curl
  need_cmd tar
  need_cmd awk

  os="$(uname -s)"
  arch="$(uname -m)"

  case "$os:$arch" in
    Darwin:arm64|Darwin:aarch64)
      platform="darwin-arm64"
      asset="wuwei-desktop-darwin-arm64.tar.gz"
      install_dir="${WUWEI_INSTALL_DIR:-$HOME/Applications}"
      ;;
    Linux:x86_64|Linux:amd64)
      platform="linux-x86_64"
      asset="wuwei-desktop-linux-x86_64.tar.gz"
      install_dir="${WUWEI_INSTALL_DIR:-$HOME/.local/share/wuwei}"
      ;;
    *)
      fail "prebuilt desktop binaries are currently available for macOS (Apple Silicon), Linux (x86_64), and Windows (x86_64). Detected: $os ($arch). See https://github.com/$REPO#build-from-source--development to build from source."
      ;;
  esac

  if [ -n "${WUWEI_BASE_URL:-}" ]; then
    base_url="${WUWEI_BASE_URL%/}"
  elif [ "$VERSION" = "latest" ]; then
    base_url="https://github.com/$REPO/releases/latest/download"
  else
    case "$VERSION" in
      v*) tag="$VERSION" ;;
      *) tag="v$VERSION" ;;
    esac
    base_url="https://github.com/$REPO/releases/download/$tag"
  fi

  case "$install_dir" in
    *[[:cntrl:]]*) fail "invalid control character in WUWEI_INSTALL_DIR" ;;
    /*) ;;
    *) install_dir="$PWD/$install_dir" ;;
  esac
  while [ "${install_dir%/}" != "$install_dir" ]; do install_dir=${install_dir%/}; done
  [ -n "$install_dir" ] && [ ! -L "$install_dir" ] || fail "invalid WUWEI_INSTALL_DIR"
  mkdir -p "$install_dir"
  install_dir=$(CDPATH='' cd -P "$install_dir" && pwd -P)
  [ "$install_dir" != / ] && [ ! "$install_dir" -ef "$HOME" ] || fail "choose a dedicated install directory"
  app_dst="$install_dir/Wuwei.app"
  check_install_dir

  stage_parent=$(dirname "$install_dir")
  if [ "$platform" = "darwin-arm64" ]; then stage_parent=$install_dir; fi
  tmp_dir=$(mktemp -d "$stage_parent/.wuwei-install.XXXXXX")
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM

  archive_path="$tmp_dir/$asset"
  sums_path="$tmp_dir/SHA256SUMS.txt"

  say "Downloading $asset ($VERSION)..."
  curl -fL --retry 3 --retry-delay 2 -o "$archive_path" "$base_url/$asset"
  curl -fL --retry 3 --retry-delay 2 -o "$sums_path" "$base_url/SHA256SUMS.txt"

  say "Verifying SHA-256 checksum..."
  verify_sha256 "$archive_path" "$sums_path" "$asset"

  extract_dir="$tmp_dir/extract"
  mkdir -p "$extract_dir"
  tar -xzf "$archive_path" -C "$extract_dir"

  if [ "$platform" = "darwin-arm64" ]; then
    check_app "$extract_dir/Wuwei.app"
    if [ -e "$app_dst" ] || [ -L "$app_dst" ]; then
      check_app "$app_dst"
      mv "$app_dst" "$tmp_dir/previous.app"
    fi
    mv "$extract_dir/Wuwei.app" "$app_dst"
    link_desktop "$app_dst/Contents/MacOS/Wuwei"

    say "Installed to $app_dst"
    if [ "$NO_LAUNCH" != "1" ]; then
      say "Launching Wuwei..."
      open "$app_dst"
    fi
  else
    check_install_dir
    src="$extract_dir/linux-amd64"
    for dir in "$src" "$src/hostd-dist" "$install_dir" "$install_dir/hostd-dist"; do
      [ ! -L "$dir" ] || fail "refusing a symlink at $dir"
    done
    # Preflight the complete release before replacing any existing file.
    set -- "$src/wuwei" "$src/wuwei-hostd" "$src/wuwei.desktop" "$src/wuwei.png" \
      "$src/LICENSE" "$src/THIRD-PARTY-NOTICES.md" "$src"/hostd-dist/wuwei-hostd-*
    for file do
      [ -f "$file" ] && [ ! -L "$file" ] || fail "missing or invalid release file: $file"
      dst="$install_dir/${file#"$src"/}"
      if [ -L "$dst" ] || { [ -e "$dst" ] && [ ! -f "$dst" ]; }; then
        fail "refusing to replace $dst"
      fi
    done
    chmod 755 "$src/wuwei" "$src/wuwei-hostd"
    mkdir -p "$install_dir/hostd-dist"
    for file do
      mv -f "$file" "$install_dir/${file#"$src"/}"
    done
    link_desktop "$install_dir/wuwei"
    install_launcher

    say "Installed to $install_dir"
    if [ "$NO_LAUNCH" != "1" ]; then
      if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
        say "Launching Wuwei..."
        nohup "$install_dir/wuwei" >/dev/null 2>&1 &
      else
        say "No GUI display detected. Run '$install_dir/wuwei' from your desktop session to start Wuwei."
      fi
    fi
  fi
}

main "$@"

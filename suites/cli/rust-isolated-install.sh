#!/usr/bin/env bash
# Zed artifact roundtrip only. Native dependency resolution remains separate.
set -euo pipefail
: "${ZED_BIN:?absolute Zed binary required}"
[[ "$ZED_BIN" = /* && -x "$ZED_BIN" ]]
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export HOME="$root/home" ZED_PKG_HOME="$root/zed"
mkdir -p "$HOME" "$ZED_PKG_HOME" "$root/source/src"
cd "$root/source"
cat > .zpkg.toml <<'EOF'
[package]
org = "zed-e2e"
name = "rust"
version = "1.0.0"
description = "Isolated consumer fixture"
license = "MIT"
language = "universal"
[package.repository]
vcs = "git"
url = "https://example.invalid/zed-e2e/rust.git"
EOF
printf '%s\n' '[package]' 'name="zed-fixture"' 'version="1.0.0"' 'edition="2021"' > Cargo.toml
echo 'fn main() { println!("42"); }' > src/main.rs
cargo generate-lockfile --offline
git init -q
git add .
git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm fixture
git tag v1.0.0
"$ZED_BIN" r2g --registry-mode isolated --r2g-root "$root/run"
cd "$root"
mv source hidden
dirs=("$root"/run/*/consumer)
[[ ${#dirs[@]} == 1 ]]
consumer=${dirs[0]}
target="$consumer/zed_modules/zed-e2e/rust"
[[ -s "$consumer/.zpkg.lock" && -f "$target/.zpkg.toml" ]]
case "$(realpath -e "$target")" in "$root/run/"*) ;; *) exit 1 ;; esac
export CARGO_HOME="$root/cargo" CARGO_NET_OFFLINE=true
cargo install --offline --locked --path "$target" --root "$root/out"
[[ "$("$root/out/bin/zed-fixture")" == 42 ]]
echo 'PASS rust isolated artifact consumer'

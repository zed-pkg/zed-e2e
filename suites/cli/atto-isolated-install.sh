#!/usr/bin/env bash
# Zed artifact roundtrip only. Native dependency resolution remains separate.
set -euo pipefail
: "${ZED_BIN:?absolute Zed binary required}"
[[ "$ZED_BIN" = /* && -x "$ZED_BIN" ]]
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT

export HOME="$root/home" ZED_PKG_HOME="$root/zed"
mkdir -p "$HOME" "$ZED_PKG_HOME" "$root/source/src"
cd "$root/source"
cat > .zpkg.toml <<'EOF'
[package]
org = "zed-e2e"
name = "atto"
version = "1.0.0"
description = "Isolated consumer fixture"
license = "MIT"
language = "universal"
[package.repository]
vcs = "git"
url = "https://example.invalid/zed-e2e/atto.git"
EOF
# Opaque configuration bytes only. Compiler schema and execution belong to #71.
echo '# project configuration sentinel' > .atto.toml
printf '%s\n' 'schema_version = "1"' '[project]' 'name = "atto"' 'version = "1.0.0"' 'root = "."' > .atto.pkg.toml
echo '// installed source sentinel' > src/main.atto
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
target="$consumer/zed_modules/zed-e2e/atto"
[[ -s "$consumer/.zpkg.lock" && -f "$target/.zpkg.toml" ]]
case "$(realpath -e "$target")" in "$root/run/"*) ;; *) exit 1 ;; esac
for file in .atto.toml .atto.pkg.toml src/main.atto; do
  cmp "$root/hidden/$file" "$target/$file"
done
[[ ! -e "$target/.ores.pkg.toml" ]]
echo 'Atto compiler NOT_EXECUTED'
echo 'PASS atto isolated artifact consumer'

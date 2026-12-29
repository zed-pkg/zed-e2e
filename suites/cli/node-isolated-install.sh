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
name = "node"
version = "1.0.0"
description = "Isolated consumer fixture"
license = "MIT"
language = "universal"
[package.repository]
vcs = "git"
url = "https://example.invalid/zed-e2e/node.git"
EOF
printf '%s\n' '{"name":"@zed-e2e/node","version":"1.0.0","main":"index.cjs"}' > package.json
echo 'module.exports = 42' > index.cjs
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
target="$consumer/zed_modules/zed-e2e/node"
[[ -s "$consumer/.zpkg.lock" && -f "$target/.zpkg.toml" ]]
case "$(realpath -e "$target")" in "$root/run/"*) ;; *) exit 1 ;; esac
unset NODE_PATH NODE_OPTIONS
cd "$consumer"
mkdir -p node_modules/@zed-e2e
ln -s "$target" node_modules/@zed-e2e/node
node -e 'require("node:assert/strict").equal(require("@zed-e2e/node"),42)'
node --input-type=module -e 'import value from "@zed-e2e/node"; if(value!==42) process.exit(1)'
echo 'PASS node isolated artifact consumer'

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
name = "go"
version = "1.0.0"
description = "Isolated consumer fixture"
license = "MIT"
language = "universal"
[package.repository]
vcs = "git"
url = "https://example.invalid/zed-e2e/go.git"
EOF
printf 'module example.invalid/zedfixture\n\ngo 1.21\n' > go.mod
printf '%s\n' 'package main' 'import "fmt"' 'func main(){fmt.Println(42)}' > main.go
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
target="$consumer/zed_modules/zed-e2e/go"
[[ -s "$consumer/.zpkg.lock" && -f "$target/.zpkg.toml" ]]
case "$(realpath -e "$target")" in "$root/run/"*) ;; *) exit 1 ;; esac
export GOPROXY=off GOWORK=off GOENV=off GOTOOLCHAIN=local GOBIN="$root/bin" GOPATH="$root/go"
(cd "$target" && go install -mod=readonly .)
[[ "$("$GOBIN/zedfixture")" == 42 ]]
echo 'PASS go isolated artifact consumer'

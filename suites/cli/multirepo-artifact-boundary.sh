#!/usr/bin/env bash
# Partial qualification: independent package roundtrips.
set -euo pipefail
: "${ZED_BIN:?set absolute path to real Zed binary}"
[[ "$ZED_BIN" = /* && -x "$ZED_BIN" ]]
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export HOME="$root/home" ZED_PKG_HOME="$root/zed-home"
mkdir -p "$HOME" "$ZED_PKG_HOME"
for name in interfaces clients middleware; do
  p="$root/$name"
  mkdir -p "$p/src" "$p/tests"
  printf '%s\n' "$name-v1" > "$p/src/contract.txt"
  printf 'not a runtime artifact\n' > "$p/tests/internal.txt"
  cat > "$p/.zpkg.toml" <<EOF
[package]
org = "zed-e2e"
name = "$name"
version = "1.0.0"
description = "Independent multi-repository fixture"
license = "MIT"
language = "universal"
[package.repository]
vcs = "git"
url = "https://example.invalid/zed-e2e/$name.git"
[install]
adapter = "none"
dir = ".vendor/.zed"
EOF
  git -C "$p" init -q
  git -C "$p" add .
  git -C "$p" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm fixture
  git -C "$p" tag v1.0.0
  (cd "$p" && "$ZED_BIN" validate --manifest .zpkg.toml --json && "$ZED_BIN" pack)
  archives=("$p"/.zed/pack/*.tar.gz)
  [[ ${#archives[@]} -eq 1 && -f "${archives[0]}" ]]
  tar -tzf "${archives[0]}" > "$root/list"
  awk -F/ '{for(i=1;i<=NF;i++) if ($i==".git" || $i=="internal.txt") exit 1}' "$root/list"
  tar -xzOf "${archives[0]}" pkg/src/contract.txt > "$root/$name.actual"
  cmp "$p/src/contract.txt" "$root/$name.actual"
  (cd "$p" && "$ZED_BIN" r2g --registry-mode isolated --r2g-root "$root/run-$name")
  installed=("$root/run-$name"/*/consumer/zed_modules/zed-e2e/"$name")
  [[ ${#installed[@]} == 1 && -f "${installed[0]}/src/contract.txt" ]]
  mv "$p" "$p.hidden"
  cmp "$p.hidden/src/contract.txt" "${installed[0]}/src/contract.txt"
  [[ ! -e "${installed[0]}/.git" ]]
done
echo 'PASS: independent repository source artifacts preserve consumer contract bytes'
echo 'EVIDENCE: ISOLATED_REGISTRY; full migration comparison NOT_EXECUTED'

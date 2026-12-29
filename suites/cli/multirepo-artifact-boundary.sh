#!/usr/bin/env bash
# Compare pinned submodule and transitive package consumers.
set -euo pipefail
: "${ZED_BIN:?set absolute path to real Zed binary}"
[[ "$ZED_BIN" = /* && -x "$ZED_BIN" ]]
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export HOME="$root/home" ZED_PKG_HOME="$root/zed-home"
mkdir -p "$HOME" "$ZED_PKG_HOME"
baseline="$root/baseline"
git init -q "$baseline"
registry="$root/seed"
mkdir "$registry"
previous=""
unset NODE_PATH NODE_OPTIONS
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
  if [[ -n "$previous" ]]; then
    printf '\n[dependencies]\n"zed-e2e/%s" = "1.0.0"\n' "$previous" >> "$p/.zpkg.toml"
  fi
  case "$name" in
    interfaces) echo 'exports.value = 20' ;;
    clients) echo 'exports.value = require("../../interfaces/src/index.js").value + 1' ;;
    middleware) echo 'exports.value = require("../../clients/src/index.js").value * 2' ;;
  esac > "$p/src/index.js"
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
  git -C "$baseline" -c protocol.file.allow=always submodule add -q "$p" "packages/$name"
  (cd "$p" && "$ZED_BIN" --registry "file://$registry" r2g --registry-mode isolated --r2g-root "$root/run-$name")
  installed=("$root/run-$name"/*/consumer/zed_modules/zed-e2e/"$name")
  [[ ${#installed[@]} == 1 && -f "${installed[0]}/src/contract.txt" ]]
  registries=("$root/run-$name"/*/registry)
  [[ ${#registries[@]} == 1 && -d "${registries[0]}" ]]
  registry=${registries[0]}
  previous=$name
  mv "$p" "$p.hidden"
  cmp "$p.hidden/src/contract.txt" "${installed[0]}/src/contract.txt"
  [[ ! -e "${installed[0]}/.git" ]]
done
echo 'PASS: independent repository source artifacts preserve consumer contract bytes'

git -C "$baseline" -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm baseline
git -C "$baseline" submodule status > "$root/status"
[[ $(grep -c '^ ' "$root/status") == 3 ]]
echo 'console.log(require(process.argv[2] + "/middleware/src/index.js").value)' > "$root/app.cjs"
node "$root/app.cjs" "$baseline/packages" > "$root/before"
grep -qx 42 "$root/before"
rm -rf "$baseline" "$root/"*.hidden
consumer="$(dirname "$registry")/consumer"
for mode in cold warm; do
  mkdir "$root/$mode"
  cp "$consumer/.zpkg.toml" "$consumer/.zpkg.lock" "$root/$mode/"
  cd "$root/$mode"
  export ZED_PKG_HOME="$root/replay-home"
  "$ZED_BIN" --registry "file://$registry" install --frozen --install-mode copy
  cmp .zpkg.lock "$consumer/.zpkg.lock"
  for dep in interfaces clients middleware; do
    dir="$PWD/zed_modules/zed-e2e/$dep"
    [[ ! -e "$dir/.git" && "$(realpath -e "$dir")" == "$dir" ]]
  done
  node "$root/app.cjs" "$PWD/zed_modules/zed-e2e" > actual
  cmp actual "$root/before"
  echo "PASS $mode frozen transitive consumer RESULT:42"
done
echo 'exports.value = 0' > "$root/cold/zed_modules/zed-e2e/interfaces/src/index.js"
node "$root/app.cjs" "$root/warm/zed_modules/zed-e2e" > independent
cmp independent "$root/before"
echo 'PASS independent copies'
mkdir "$root/missing" "$root/empty"
cd "$root/missing"
cp "$consumer/.zpkg.toml" "$consumer/.zpkg.lock" .
if ZED_PKG_HOME="$root/no-cache" "$ZED_BIN" --registry "file://$root/empty" install --frozen --install-mode copy >log 2>&1; then
  exit 1
fi
grep -Ei 'not found|no such file|missing|unavailable|does not exist|not in|failed to (read|open)' log || { cat log; exit 1; }
cmp .zpkg.lock "$consumer/.zpkg.lock"
[[ ! -e zed_modules/zed-e2e/middleware/src/index.js ]]
echo 'PASS unavailable registry fails closed'

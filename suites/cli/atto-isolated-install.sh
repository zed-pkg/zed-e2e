#!/usr/bin/env bash
# Closed guest plus a separate consumer importing the installed module.
: "${ATTOC:?absolute pinned Atto Rust CLI required}"
: "${ATTO_C_ROOT:?absolute pinned atto-source.c checkout required}"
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
echo 'pub fnc main(): int { return 6 * 7; }' > src/main.atto
echo 'pub fnc double(int x): int { return x+x; }' > src/math.atto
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
for file in .atto.toml .atto.pkg.toml src/main.atto src/math.atto; do
  cmp "$root/hidden/$file" "$target/$file"
done
[[ ! -e "$target/.ores.pkg.toml" ]]
# Destroy the original so no compilation can use the producer.
rm "$root/hidden/src/main.atto" "$root/hidden/src/math.atto"
unset ATTO_PATHS ORES_PATHS ORESLANG_PATH NODE_PATH NODE_OPTIONS
attoc="$ATTO_C_ROOT/target/debug/attoc-c"
runtime="$ATTO_C_ROOT/runtime"
guest="$target/src/main.atto"
"$attoc" --version
sha256sum "$guest" "$consumer/.zpkg.lock"
"$attoc" "$guest" -o "$root/main.c"
"$attoc" --emit=reference-wasm "$guest" -o "$root/main.wasm"
printf 'RESULT:42\n' > expected
for level in 0 2; do
  cc -std=c11 "-O$level" -I "$runtime" "$root/main.c" "$runtime/atto_rt.c" -o "$root/guest"
  timeout 10 "$root/guest" > stdout.log 2> stderr.log
  [[ ! -s stdout.log ]]
  cmp expected stderr.log
  echo "PASS native C11 -O$level RESULT:42"
done
timeout 10 node - "$root/main.wasm" <<'JS'
const bytes = require('node:fs').readFileSync(process.argv[2]);
const mod = new WebAssembly.Module(bytes);
function unexpected() { throw new Error('unexpected guest output'); }
const atto = {print_i64: unexpected, print_str: unexpected, print_bool: unexpected, print_newline: unexpected};
const guest = new WebAssembly.Instance(mod, {atto});
require('node:assert/strict').equal(BigInt(guest.exports.main()), 42n);
console.log('PASS frontend reference Wasm RESULT:42');
JS
printf 'invalid program\n' > invalid.atto
status=0
"$attoc" invalid.atto -o invalid.c 2>invalid.log || status=$?
[[ "$status" == 1 && ! -e invalid.c ]]
grep -q '^invalid.atto:' invalid.log
echo 'PASS atto isolated artifact consumer'

# Restore the original lock in a consumer with a cold store, using only the
# private file registry. A copy keeps all imports inside attoc's source root.
mkdir "$root/app" "$root/cold"
cp "$consumer/.zpkg.toml" "$consumer/.zpkg.lock" "$root/app/"
cd "$root/app"
export ZED_PKG_HOME="$root/cold"
registry="$(dirname "$consumer")/registry"
[[ -d "$registry" ]]
"$ZED_BIN" --registry "file://$registry" install --frozen --install-mode copy
cmp .zpkg.lock "$consumer/.zpkg.lock"
dep=zed_modules/zed-e2e/atto/src/math.atto
[[ "$(realpath -e "$dep")" == "$PWD/$dep" ]]
cmp "$dep" "$target/src/math.atto"
printf '%s\n' '[package]' 'name = "demo"' 'version = "0.1.0"' > .atto.pkg.toml
cat > app.atto <<'ATTO'
import double from "./zed_modules/zed-e2e/atto/src/math.atto";
pub fnc main(): int { return double(23); }
ATTO
sha256sum .zpkg.lock app.atto "$dep"
"$ATTOC" app.atto -o app.wasm
timeout 10 node - <<'JS'
const mod = new WebAssembly.Module(require('node:fs').readFileSync('app.wasm'));
const app = new WebAssembly.Instance(mod, {});
require('node:assert/strict').equal(app.exports.main(), 46n);
console.log('PASS frozen Atto relative import RESULT:46');
JS
mv "$dep" "$root/removed.atto"
status=0
"$ATTOC" app.atto -o missing.wasm 2> missing.log || status=$?
[[ "$status" == 1 && ! -e missing.wasm ]]
grep -q 'E_IMPORT' missing.log
echo 'PASS unavailable installed module rejected'

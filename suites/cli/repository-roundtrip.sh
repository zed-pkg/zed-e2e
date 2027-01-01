#!/usr/bin/env bash
# Run from the checkout with ZED_BIN pointing at the CLI under test.
# Publish only the repository's package descriptor as inert data, never run its hooks.
set -euo pipefail
: "${ZED_BIN:?set ZED_BIN to an absolute path}"
[[ $ZED_BIN = /* && -x $ZED_BIN ]]
if [[ -z ${ZPKG_CLEAN_TEST_ENV:-} ]]; then
  exec env -i PATH="$PATH" ZED_BIN="$ZED_BIN" ZPKG_CLEAN_TEST_ENV=1 bash "$0" "$@"
fi
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
mkdir -p "$root"/{author/src,consumer,home,registry}
export HOME="$root/home" ZED_PKG_HOME="$root/first" ZED_PKG_REGISTRY="file://$root/registry"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
unset ZED_PKG_GITHUB_TOKEN GH_TOKEN GITHUB_TOKEN GITLAB_TOKEN ZED_PKG_TOKEN ZED_PKG_SKIP_VCS_CHECKS ZED_PKG_ALLOW_DIRTY GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
payload=${1:-.zpkg.toml}
test -s "$payload"
cp "$payload" "$root/expected"
cp "$root/expected" "$root/author/src/descriptor.txt"
cd "$root/author"
cat >.zpkg.toml <<'TOML'
[package]
org = "zed-e2e"
name = "checkout"
version = "1.0.0"
license = "MIT"
description = "Repository distribution test"
[package.repository]
vcs = "git"
url = "https://example.invalid/zed-e2e/checkout"
[publish]
tag_format = "v{version}"
TOML
git init -q
printf ".zed/\n" > .gitignore
git config user.name Fixture
git config user.email fixture@example.invalid
git add .
git commit -qm fixture
git tag -a v1.0.0 -m release
timeout 45 "$ZED_BIN" publish --registry "$ZED_PKG_REGISTRY"
printf 'changed\n' >src/descriptor.txt
git commit -qam changed
if timeout 30 "$ZED_BIN" publish --dry-run --registry "$ZED_PKG_REGISTRY" >"$root/refusal" 2>&1; then
  echo "publication accepted an untagged commit" >&2
  exit 1
fi
grep -Fq 'publish from the tagged commit' "$root/refusal"
cd "$root/consumer"
rm -rf -- "$root/author"
install_copy() {
  timeout 45 "$ZED_BIN" install --registry "$ZED_PKG_REGISTRY" --install-mode copy --adapter none "$@"
  cmp "$root/expected" zed_modules/zed-e2e/checkout/src/descriptor.txt
  test ! -e zed_modules/zed-e2e/checkout/.git
  test -s .zpkg.lock
}
install_copy zed-e2e/checkout@=1.0.0
cp .zpkg.lock "$root/before"
rm -rf -- zed_modules .zed
export ZED_PKG_HOME="$root/cold"
install_copy --frozen
cmp "$root/before" .zpkg.lock

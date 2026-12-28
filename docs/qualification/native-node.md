# Node.js npm replacement

Status: NOT_EXECUTED — proposed acceptance contract, not implementation or test evidence.

Tracking: https://github.com/zed-pkg/zed-e2e/issues/85

## Native inputs
package.json and package-lock.json

## Required execution
Resolve semver, scoped packages, peer/optional/dev dependencies and workspaces; materialize node_modules and bin links; compare npm ci graph; execute CJS and ESM consumers with npm unavailable; deny lifecycle scripts by default unless explicitly authorized.

## Common gates
- Pin exact Zed and toolchain revisions; use a temporary home and clean project.
- Run cold acquisition, record resolved graph and artifact digests, then repeat frozen with network denied.
- Compare native ecosystem semantics against a separately generated reference graph. Native package managers must not silently fetch during the Zed acquisition test; report delegated operations separately.
- Assert actual consumer output and installed executable output where applicable.
- Reject corrupted artifacts, path escapes, unauthorized scripts, and frozen manifest drift without partial installation.
- Report each case as PASS, FAIL or NOT_EXECUTED with command, exit status, source SHA and logs. Missing cases fail qualification.

## Remaining work
Implement fixtures and harness integration, verify actual CLI command surface, execute on Linux/macOS/Windows where supported, and publish evidence before claiming compatibility.

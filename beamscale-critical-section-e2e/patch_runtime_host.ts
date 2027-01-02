#!/usr/bin/env node
// Routes the runtime host's mock backend to a real BEAM guest-control socket.
import { readFileSync, writeFileSync } from 'node:fs';

const path = process.argv[2];
if (!path) {
  console.error('usage: patch_runtime_host.ts MAIN_RS');
  process.exit(2);
}
const text = readFileSync(path, 'utf8');

function indexOf(needle: string, from = 0): number {
  const index = text.indexOf(needle, from);
  if (index < 0) throw new Error(`${path} does not contain ${JSON.stringify(needle)}`);
  return index;
}

const needle = '        if backend == "mock" {';
const position = indexOf(needle, indexOf('async fn critical_section('));
const replacement = `        if backend == "mock" && env::var_os("BMSCL_MOCK_GUEST_CONTROL_ADDR").is_some() {
            let addr = env::var("BMSCL_MOCK_GUEST_CONTROL_ADDR")
                .map_err(|err| api_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()))?;
            invoke_over_tcp(
                &addr,
                &request_bytes,
                req.timeout_ms,
                state.guest_max_frame_bytes,
            )
            .await
            .map_err(|message| api_error(StatusCode::SERVICE_UNAVAILABLE, message))
        } else if backend == "mock" {`;

const helperAnchor = 'async fn invoke_over_vsock(';
const helper = `async fn invoke_over_tcp(
    addr: &str,
    request_bytes: &[u8],
    timeout_ms: u64,
    max_frame_bytes: usize,
) -> Result<Vec<u8>, String> {
    use tokio::net::TcpStream;

    if request_bytes.len() > max_frame_bytes || request_bytes.len() > u32::MAX as usize {
        return Err("guest-control request frame too large".into());
    }
    let deadline = Duration::from_millis(timeout_ms);
    timeout(deadline, async {
        let mut stream = TcpStream::connect(addr)
            .await
            .map_err(|err| format!("connect mock guest control {addr}: {err}"))?;
        stream
            .write_all(&(request_bytes.len() as u32).to_be_bytes())
            .await
            .map_err(|err| format!("write mock guest-control frame length: {err}"))?;
        stream
            .write_all(request_bytes)
            .await
            .map_err(|err| format!("write mock guest-control frame: {err}"))?;
        stream
            .flush()
            .await
            .map_err(|err| format!("flush mock guest-control frame: {err}"))?;

        let mut len = [0u8; 4];
        stream
            .read_exact(&mut len)
            .await
            .map_err(|err| format!("read mock guest-control response length: {err}"))?;
        let response_len = u32::from_be_bytes(len) as usize;
        if response_len == 0 || response_len > max_frame_bytes {
            return Err(format!("mock guest-control response frame length invalid: {response_len}"));
        }
        let mut response = vec![0u8; response_len];
        stream
            .read_exact(&mut response)
            .await
            .map_err(|err| format!("read mock guest-control response: {err}"))?;
        Ok(response)
    })
    .await
    .map_err(|_| "mock guest-control request timed out".to_string())?
}

`;

// Apply the later edit first, so the earlier position stays valid.
const edits = [
  { at: position, remove: needle.length, insert: replacement },
  { at: indexOf(helperAnchor), remove: 0, insert: helper },
].sort((left, right) => right.at - left.at);
writeFileSync(
  path,
  edits.reduce((result, { at, remove, insert }) => result.slice(0, at) + insert + result.slice(at + remove), text),
);

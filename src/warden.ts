/**
 * §A.gate-guest — sole host-call surface for the Enforced Boundary runtime.
 *
 * Guest-side vsock bridge.
 *
 * Two transports, selected automatically:
 *
 *   1. **Direct AF_VSOCK** (primary, Linux only) — connects straight to the
 *      host's vsock dispatcher (`gate-dispatcher.ts`, `VMADDR_CID_HOST:9000`)
 *      via raw libc syscalls through `bun:ffi`. No intermediary process is
 *      required inside the guest: Bun has no native `AF_VSOCK` support in
 *      `node:net`, so this calls `socket(2)`/`connect(2)`/`write(2)`/`read(2)`
 *      directly against `libc.so.6`. This removes the dependency on a guest
 *      init/proxy process entirely — the historical assumption that "the
 *      Firecracker vsock ↔ UDS proxy is provided by the extension runtime"
 *      is replaced by this module doing the bridging itself.
 *   2. **Local UDS fallback** (`K9O_GATE_SOCKET`, non-Linux / vsock-socket()
 *      unavailable) — preserves the original behavior for local dev/test and
 *      any environment that fronts the gate with a UDS proxy.
 *
 * Framing (both transports): 4-byte LE u32 length + UTF-8 JSON body,
 * synchronous one-request→one-response per connection.
 *
 * §A.gate-guest invariant: this is the ONLY host-call surface exported by
 * this module. No second egress path; the vsock socket connects to exactly
 * one destination (VMADDR_CID_HOST:GATE_PORT), mirroring the host
 * dispatcher's single-path contract.
 */

import { createConnection } from "node:net";
import { dlopen, FFIType } from "bun:ffi";

const MAX_FRAME_BYTES = 1024 * 1024; // 1 MiB — matches host dispatcher bound
const DEFAULT_GATE_TIMEOUT_MS = 5000;

// AF_VSOCK guest→host well-known CID (VMADDR_CID_HOST). Matches
// gate-dispatcher.ts's GATE_PORT (9000) on the host side.
const DEFAULT_VMADDR_CID_HOST = 2;
const DEFAULT_GATE_PORT = 9000;

function gateSocketPath(): string {
  return process.env["K9O_GATE_SOCKET"] ?? "/run/k9o/gate.sock";
}

function gateTimeoutMs(): number {
  const v = parseInt(process.env["K9O_GATE_TIMEOUT_MS"] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_GATE_TIMEOUT_MS;
}

function gateVsockCid(): number {
  const v = parseInt(process.env["K9O_GATE_VSOCK_CID"] ?? "", 10);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_VMADDR_CID_HOST;
}

function gateVsockPort(): number {
  const v = parseInt(process.env["K9O_GATE_VSOCK_PORT"] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_GATE_PORT;
}

/** `K9O_GATE_TRANSPORT`: "auto" (default, probe vsock then fall back to UDS
 *  only if the vsock transport itself is unavailable), "vsock" (force, no
 *  fallback), or "uds" (force, skip the vsock probe entirely). */
function gateTransportMode(): "auto" | "vsock" | "uds" {
  const v = process.env["K9O_GATE_TRANSPORT"];
  return v === "vsock" || v === "uds" ? v : "auto";
}

/** Wire response shape per ABI `WardenGateDecision`. */
export type WardenDecision = {
  decision: "allow" | "deny" | "attest_required";
  reason: string;
  waypointClass: "standard" | "integration" | "irreversible";
  receipt: { ledgerId: string; signature: string };
};

function frameRequest(tool: string, input: Record<string, unknown>): Buffer {
  const body = Buffer.from(JSON.stringify({ tool, input }), "utf8");
  if (body.byteLength > MAX_FRAME_BYTES) {
    throw new Error(`Gate request too large (${body.byteLength} > ${MAX_FRAME_BYTES})`);
  }
  const frame = Buffer.allocUnsafe(4 + body.byteLength);
  frame.writeUInt32LE(body.byteLength, 0);
  body.copy(frame, 4);
  return frame;
}

function parseResponse(buf: Buffer): WardenDecision {
  if (buf.byteLength < 4) throw new Error("Gate: truncated response header");
  const bodyLen = buf.readUInt32LE(0);
  if (bodyLen > MAX_FRAME_BYTES) {
    throw new Error(`Gate response too large (${bodyLen} > ${MAX_FRAME_BYTES})`);
  }
  if (buf.byteLength < 4 + bodyLen) throw new Error("Gate: truncated response body");
  return JSON.parse(buf.subarray(4, 4 + bodyLen).toString("utf8")) as WardenDecision;
}

// ── AF_VSOCK transport (primary) ────────────────────────────────────────────

/** Lazily-initialized; a module that fails to load once (non-Linux, no
 *  libc.so.6, sandboxed FFI) is not retried per call. */
let vsockLib: ReturnType<typeof loadVsockLib> | null | undefined;

function loadVsockLib() {
  const { i32, u32, ptr, u64, i64 } = FFIType;
  return dlopen("libc.so.6", {
    socket: { args: [i32, i32, i32], returns: i32 },
    connect: { args: [i32, ptr, u32], returns: i32 },
    setsockopt: { args: [i32, i32, i32, ptr, u32], returns: i32 },
    // size_t is 64-bit on all Linux targets Firecracker guests run (x86_64/aarch64).
    write: { args: [i32, ptr, u64], returns: i64 },
    read: { args: [i32, ptr, u64], returns: i64 },
    close: { args: [i32], returns: i32 },
  });
}

function getVsockLib() {
  if (vsockLib === undefined) {
    try {
      vsockLib = process.platform === "linux" ? loadVsockLib() : null;
    } catch {
      vsockLib = null;
    }
  }
  return vsockLib;
}

const AF_VSOCK = 40;
const SOCK_STREAM = 1;
const SOL_SOCKET = 1;
const SO_RCVTIMEO = 20;
const SO_SNDTIMEO = 21;

/** Builds a `struct sockaddr_vm` (16 bytes, native byte order — vsock
 *  addresses are NOT network-byte-order like AF_INET). */
function buildSockaddrVm(cid: number, port: number): Buffer {
  const addr = Buffer.alloc(16);
  addr.writeUInt16LE(AF_VSOCK, 0); // svm_family
  addr.writeUInt16LE(0, 2); // svm_reserved1
  addr.writeUInt32LE(port, 4); // svm_port
  addr.writeUInt32LE(cid, 8); // svm_cid
  // bytes 12-15 (svm_flags + svm_zero[3]) already zeroed by Buffer.alloc
  return addr;
}

/** `struct timeval { long tv_sec; long tv_usec; }` — 16 bytes on 64-bit Linux. */
function buildTimeval(ms: number): Buffer {
  const tv = Buffer.alloc(16);
  tv.writeBigInt64LE(BigInt(Math.floor(ms / 1000)), 0);
  tv.writeBigInt64LE(BigInt((ms % 1000) * 1000), 8);
  return tv;
}

function vsockGateCall(
  tool: string,
  input: Record<string, unknown>,
): WardenDecision {
  const lib = getVsockLib();
  if (!lib) throw new Error("AF_VSOCK transport unavailable on this platform");
  const { socket, connect, setsockopt, write, read, close } = lib.symbols;

  const fd = socket(AF_VSOCK, SOCK_STREAM, 0);
  if (fd < 0) throw new Error("Gate: vsock socket() failed");

  try {
    const timeoutMs = gateTimeoutMs();
    const tv = buildTimeval(timeoutMs);
    // Fail closed if the timeout itself can't be armed — a hang defeats the
    // fail-closed guarantee (no JS-level timer can preempt a blocking FFI call).
    if (setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, tv, tv.byteLength) !== 0) {
      throw new Error("Gate: vsock setsockopt(SO_RCVTIMEO) failed");
    }
    if (setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, tv, tv.byteLength) !== 0) {
      throw new Error("Gate: vsock setsockopt(SO_SNDTIMEO) failed");
    }

    const addr = buildSockaddrVm(gateVsockCid(), gateVsockPort());
    if (connect(fd, addr, addr.byteLength) !== 0) {
      throw new Error("Gate: vsock connect() failed (host dispatcher unreachable)");
    }

    const frame = frameRequest(tool, input);
    let written = 0;
    while (written < frame.byteLength) {
      const n = BigInt(write(fd, frame.subarray(written), frame.byteLength - written) ?? -1);
      if (n <= 0n) throw new Error("Gate: vsock write() failed or timed out");
      written += Number(n);
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let expectedTotal: number | null = null;
    const readBuf = Buffer.alloc(65536);
    for (;;) {
      const n = BigInt(read(fd, readBuf, readBuf.byteLength) ?? -1);
      if (n < 0n) throw new Error("Gate: vsock read() failed or timed out");
      if (n === 0n) throw new Error("Gate: vsock connection closed before full response");
      chunks.push(Buffer.from(readBuf.subarray(0, Number(n))));
      total += Number(n);
      if (expectedTotal === null && total >= 4) {
        expectedTotal = 4 + Buffer.concat(chunks).readUInt32LE(0);
      }
      if (expectedTotal !== null && total >= expectedTotal) break;
    }
    return parseResponse(Buffer.concat(chunks));
  } finally {
    close(fd);
  }
}

// ── Local UDS transport (fallback) ──────────────────────────────────────────

function udsGateCall(tool: string, input: Record<string, unknown>): Promise<WardenDecision> {
  return new Promise<WardenDecision>((resolve, reject) => {
    const socket = createConnection({ path: gateSocketPath() });
    const chunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      fail(new Error("Gate: response timeout — fail-closed"));
    }, gateTimeoutMs());

    const cleanup = () => {
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    socket.on("error", fail);

    socket.on("connect", () => {
      try {
        socket.write(frameRequest(tool, input));
      } catch (e) {
        fail(e);
      }
    });

    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf.byteLength < 4) return;
      const bodyLen = buf.readUInt32LE(0);
      if (bodyLen > MAX_FRAME_BYTES) {
        fail(new Error(`Gate response too large (${bodyLen} > ${MAX_FRAME_BYTES})`));
        return;
      }
      if (buf.byteLength < 4 + bodyLen) return;
      if (settled) return;
      settled = true;
      cleanup();
      try {
        resolve(parseResponse(buf));
      } catch (e) {
        reject(e);
      }
    });

    socket.on("close", () => {
      if (!settled) fail(new Error("Gate: connection closed before response"));
    });
  });
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Call the Warden gate before executing any gated action in the Enforced Boundary.
 *
 * Sends `{ tool, input }` (the ONLY guest-supplied fields — principal is
 * injected host-side from the sandbox token) and returns the Warden's
 * decision. Fail-closed: any error rejects the promise; callers MUST treat
 * rejection as deny.
 *
 * §A.gate-guest: this is the sole host-import surface.
 */
export async function warden_gate(
  tool: string,
  input: Record<string, unknown>,
): Promise<WardenDecision> {
  const mode = gateTransportMode();

  if (mode !== "uds") {
    try {
      return vsockGateCall(tool, input);
    } catch (e) {
      if (mode === "vsock") throw e;
      // "auto" mode: only fall back if the TRANSPORT itself is unavailable
      // (unsupported platform / no libc symbol / socket() failed) — a real
      // connect/write/read failure against a genuinely-present vsock device
      // is a real gate-unreachable error and must propagate, not silently
      // downgrade to a possibly-stale UDS assumption.
      if (getVsockLib() !== null) throw e;
    }
  }

  return udsGateCall(tool, input);
}

// ── Test-only internal surface ──────────────────────────────────────────────
// Pure/deterministic helpers exposed for unit testing the wire-layout logic
// without opening a real socket. Not part of the package's public API surface
// (excluded from index.ts's export list).

export const __internal = {
  buildSockaddrVm,
  buildTimeval,
  frameRequest,
  parseResponse,
  gateTransportMode,
  gateVsockCid,
  gateVsockPort,
  getVsockLib,
};

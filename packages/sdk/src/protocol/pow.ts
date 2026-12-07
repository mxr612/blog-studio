import type { PowChallenge, PowSolution } from "./types.js";

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_IV = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
  0x1f83d9ab, 0x5be0cd19,
]);

const W_SCRATCH = new Int32Array(64);
const BLOCK_SCRATCH = new Uint8Array(64);
const STATE_SCRATCH = new Int32Array(8);
const TEXT_ENCODER = new TextEncoder();

function compressBlock(
  state: Int32Array,
  chunk: Uint8Array,
  offset: number,
): void {
  for (let i = 0; i < 16; i++) {
    const j = offset + i * 4;
    W_SCRATCH[i] =
      (chunk[j]! << 24) |
      (chunk[j + 1]! << 16) |
      (chunk[j + 2]! << 8) |
      chunk[j + 3]!;
  }
  for (let i = 16; i < 64; i++) {
    const w15 = W_SCRATCH[i - 15]!;
    const w2 = W_SCRATCH[i - 2]!;
    const s0 =
      ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const s1 =
      ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    W_SCRATCH[i] = (W_SCRATCH[i - 16]! + s0 + W_SCRATCH[i - 7]! + s1) | 0;
  }

  let a = state[0]!;
  let b = state[1]!;
  let c = state[2]!;
  let d = state[3]!;
  let e = state[4]!;
  let f = state[5]!;
  let g = state[6]!;
  let h = state[7]!;

  for (let i = 0; i < 64; i++) {
    const S1 =
      ((e >>> 6) | (e << 26)) ^
      ((e >>> 11) | (e << 21)) ^
      ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (h + S1 + ch + SHA256_K[i]! + W_SCRATCH[i]!) | 0;
    const S0 =
      ((a >>> 2) | (a << 30)) ^
      ((a >>> 13) | (a << 19)) ^
      ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const t2 = (S0 + maj) | 0;

    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }

  state[0] = (state[0]! + a) | 0;
  state[1] = (state[1]! + b) | 0;
  state[2] = (state[2]! + c) | 0;
  state[3] = (state[3]! + d) | 0;
  state[4] = (state[4]! + e) | 0;
  state[5] = (state[5]! + f) | 0;
  state[6] = (state[6]! + g) | 0;
  state[7] = (state[7]! + h) | 0;
}

/**
 * Compute raw SHA-256 digest words (big-endian uint32[8]) for arbitrary bytes.
 */
export function sha256Bytes(
  bytes: Uint8Array,
  out: Uint32Array = new Uint32Array(8),
): Uint32Array {
  STATE_SCRATCH.set(SHA256_IV);

  const len = bytes.length;
  let offset = 0;
  while (offset + 64 <= len) {
    compressBlock(STATE_SCRATCH, bytes, offset);
    offset += 64;
  }

  const remaining = len - offset;
  BLOCK_SCRATCH.fill(0);
  if (remaining > 0) {
    BLOCK_SCRATCH.set(bytes.subarray(offset));
  }
  BLOCK_SCRATCH[remaining] = 0x80;

  if (remaining >= 56) {
    compressBlock(STATE_SCRATCH, BLOCK_SCRATCH, 0);
    BLOCK_SCRATCH.fill(0);
  }

  const bitLenHi = Math.floor((len * 8) / 0x1_0000_0000);
  const bitLenLo = (len << 3) >>> 0;
  BLOCK_SCRATCH[56] = (bitLenHi >>> 24) & 0xff;
  BLOCK_SCRATCH[57] = (bitLenHi >>> 16) & 0xff;
  BLOCK_SCRATCH[58] = (bitLenHi >>> 8) & 0xff;
  BLOCK_SCRATCH[59] = bitLenHi & 0xff;
  BLOCK_SCRATCH[60] = (bitLenLo >>> 24) & 0xff;
  BLOCK_SCRATCH[61] = (bitLenLo >>> 16) & 0xff;
  BLOCK_SCRATCH[62] = (bitLenLo >>> 8) & 0xff;
  BLOCK_SCRATCH[63] = bitLenLo & 0xff;

  compressBlock(STATE_SCRATCH, BLOCK_SCRATCH, 0);

  for (let i = 0; i < 8; i++) {
    out[i] = STATE_SCRATCH[i]! >>> 0;
  }
  return out;
}

/**
 * Compute lowercase hexadecimal SHA-256 digest of a UTF-8 string.
 */
export function sha256Hex(input: string): string {
  const words = sha256Bytes(TEXT_ENCODER.encode(input));
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += words[i]!.toString(16).padStart(8, "0");
  }
  return hex;
}

const CHALLENGE_HEX_RE = /^[0-9a-f]{64}$/i;

function parseHexWords(hex: string): Uint32Array {
  const words = new Uint32Array(8);
  for (let i = 0; i < 8; i++) {
    words[i] = Number.parseInt(hex.slice(i * 8, i * 8 + 8), 16) >>> 0;
  }
  return words;
}

/**
 * Solve a SHA-256 Proof-of-Work challenge in time-sliced chunks so the browser
 * UI stays responsive. Returns `null` if aborted, malformed, or exhausted.
 */
export async function solvePowChallenge(
  challenge: PowChallenge,
  options?: { signal?: AbortSignal; sliceMs?: number },
): Promise<PowSolution | null> {
  if (options?.signal?.aborted) return null;
  if (
    !challenge ||
    challenge.algorithm !== "SHA-256" ||
    typeof challenge.challenge !== "string" ||
    !CHALLENGE_HEX_RE.test(challenge.challenge) ||
    typeof challenge.salt !== "string" ||
    challenge.salt.length === 0 ||
    !Number.isSafeInteger(challenge.maxNumber) ||
    challenge.maxNumber < 0
  ) {
    return null;
  }

  const target = parseHexWords(challenge.challenge);
  const prefixBytes = TEXT_ENCODER.encode(`${challenge.salt}:`);
  const prefixLen = prefixBytes.length;
  const maxDigits = Math.max(1, String(challenge.maxNumber).length);
  const scratch = new Uint8Array(prefixLen + maxDigits);
  scratch.set(prefixBytes, 0);

  const digitBuf = new Uint8Array(maxDigits);
  const digest = new Uint32Array(8);
  const sliceMs =
    typeof options?.sliceMs === "number" &&
    Number.isFinite(options.sliceMs) &&
    options.sliceMs > 0
      ? options.sliceMs
      : 12;

  let sliceStart = performance.now();

  for (let n = 0; n <= challenge.maxNumber; n++) {
    let digitCount = 0;
    if (n === 0) {
      scratch[prefixLen] = 48;
      digitCount = 1;
    } else {
      let tmp = n;
      while (tmp > 0) {
        digitBuf[digitCount++] = 48 + (tmp % 10);
        tmp = Math.floor(tmp / 10);
      }
      for (let d = 0; d < digitCount; d++) {
        scratch[prefixLen + d] = digitBuf[digitCount - 1 - d]!;
      }
    }

    sha256Bytes(scratch.subarray(0, prefixLen + digitCount), digest);

    if (
      digest[0] === target[0] &&
      digest[1] === target[1] &&
      digest[2] === target[2] &&
      digest[3] === target[3] &&
      digest[4] === target[4] &&
      digest[5] === target[5] &&
      digest[6] === target[6] &&
      digest[7] === target[7]
    ) {
      return { ...challenge, number: n };
    }

    if ((n & 2047) === 2047) {
      if (options?.signal?.aborted) return null;
      if (performance.now() - sliceStart >= sliceMs) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (options?.signal?.aborted) return null;
        sliceStart = performance.now();
      }
    }
  }

  return null;
}

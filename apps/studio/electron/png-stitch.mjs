import { deflateSync, inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToRgba(pngBuf) {
  if (!Buffer.isBuffer(pngBuf) || pngBuf.length < 24 || !pngBuf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];
  let offset = 8;

  while (offset + 8 <= pngBuf.length) {
    const length = pngBuf.readUInt32BE(offset);
    const type = pngBuf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuf.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    const chunkData = pngBuf.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
        throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
      }
      if (chunkData[12] !== 0) {
        throw new Error("Interlaced PNG is not supported");
      }
    } else if (type === "IDAT") {
      idatParts.push(chunkData);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || idatParts.length === 0) {
    throw new Error("PNG missing IHDR or IDAT");
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = inflateSync(Buffer.concat(idatParts));
  if (inflated.length < height * (stride + 1)) {
    throw new Error("PNG IDAT payload too short");
  }

  const rawRows = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (stride + 1)];
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = inflated[srcStart + x];
      const left = x >= bpp ? rawRows[dstStart + x - bpp] : 0;
      const up = y > 0 ? rawRows[prevStart + x] : 0;
      const upLeft = y > 0 && x >= bpp ? rawRows[prevStart + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + left) & 0xff;
      else if (filter === 2) recon = (val + up) & 0xff;
      else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
      else if (filter !== 0) throw new Error(`Unknown PNG filter type: ${filter}`);
      rawRows[dstStart + x] = recon;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: rawRows };
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < rawRows.length; i += 3, j += 4) {
    rgba[j] = rawRows[i];
    rgba[j + 1] = rawRows[i + 1];
    rgba[j + 2] = rawRows[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

function encodeRgbaToPng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Stitch multiple 8-bit RGB/RGBA PNG buffers of equal width vertically into a single RGBA PNG.
 * Used when CDP full-height screenshots exceed Chromium's single-surface pixel limit.
 *
 * @param {Buffer[]} pngBuffers
 * @returns {Buffer}
 */
export function stitchPngBuffersVertically(pngBuffers) {
  if (!Array.isArray(pngBuffers) || pngBuffers.length === 0) {
    throw new Error("At least one PNG buffer is required");
  }
  if (pngBuffers.length === 1) {
    return Buffer.isBuffer(pngBuffers[0]) ? pngBuffers[0] : Buffer.from(pngBuffers[0]);
  }
  const decoded = pngBuffers.map((b) =>
    decodePngToRgba(Buffer.isBuffer(b) ? b : Buffer.from(b)),
  );
  const width = decoded[0].width;
  let totalHeight = 0;
  for (const slice of decoded) {
    if (slice.width !== width) {
      throw new Error(`PNG width mismatch: expected ${width}, got ${slice.width}`);
    }
    totalHeight += slice.height;
  }
  const combined = Buffer.concat(decoded.map((d) => d.rgba));
  return encodeRgbaToPng(width, totalHeight, combined);
}

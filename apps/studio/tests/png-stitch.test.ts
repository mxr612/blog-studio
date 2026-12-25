import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { stitchPngBuffersVertically } from "../electron/png-stitch.mjs";

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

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

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const t = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makeSolidRgbaPng(
  width: number,
  height: number,
  rgba: [number, number, number, number],
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const base = y * (stride + 1) + 1 + x * 4;
      raw[base] = rgba[0];
      raw[base + 1] = rgba[1];
      raw[base + 2] = rgba[2];
      raw[base + 3] = rgba[3];
    }
  }
  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", deflateSync(raw)),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function readPngHeaderAndPixels(png: Buffer) {
  expect(png.subarray(0, 8).equals(PNG_SIG)).toBe(true);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idats: Buffer[] = [];
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  return { width, height, inflated: inflateSync(Buffer.concat(idats)) };
}

describe("png-stitch", () => {
  it("stitches equal-width RGBA PNG slices vertically preserving exact pixel rows", () => {
    const red = makeSolidRgbaPng(4, 3, [255, 0, 0, 255]);
    const blue = makeSolidRgbaPng(4, 2, [0, 0, 255, 255]);

    const stitched = stitchPngBuffersVertically([red, blue]);
    const { width, height, inflated } = readPngHeaderAndPixels(stitched);
    expect(width).toBe(4);
    expect(height).toBe(5);

    const stride = width * 4;
    for (let y = 0; y < 5; y += 1) {
      expect(inflated[y * (stride + 1)]).toBe(0);
      const expected = y < 3 ? [255, 0, 0, 255] : [0, 0, 255, 255];
      for (let x = 0; x < 4; x += 1) {
        const base = y * (stride + 1) + 1 + x * 4;
        expect([
          inflated[base],
          inflated[base + 1],
          inflated[base + 2],
          inflated[base + 3],
        ]).toEqual(expected);
      }
    }
  });
});

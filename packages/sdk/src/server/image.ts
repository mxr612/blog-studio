export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const signatures: {
  extension: string;
  type: string;
  test: (b: Uint8Array) => boolean;
}[] = [
  {
    extension: ".png",
    type: "image/png",
    test: (b) => starts(b, "89504e470d0a1a0a"),
  },
  { extension: ".jpg", type: "image/jpeg", test: (b) => starts(b, "ffd8ff") },
  { extension: ".gif", type: "image/gif", test: (b) => starts(b, "47494638") },
  {
    extension: ".webp",
    type: "image/webp",
    test: (b) => starts(b, "52494646") && starts(b, "57454250", 8),
  },
];

function starts(data: Uint8Array, hex: string, offset = 0): boolean {
  const len = hex.length / 2;
  if (data.length < offset + len) return false;
  return (
    Buffer.from(data.subarray(offset, offset + len)).toString("hex") === hex
  );
}

export function imageExtension(data: Uint8Array): string | null {
  return signatures.find((format) => format.test(data))?.extension ?? null;
}

export function imageMimeType(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  const extension = name.slice(dot).toLowerCase();
  return (
    signatures.find((format) => format.extension === extension)?.type ??
    "application/octet-stream"
  );
}

export function isValidUploadFilename(name: string): boolean {
  return (
    name.length > 0 &&
    !name.includes("..") &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\0")
  );
}

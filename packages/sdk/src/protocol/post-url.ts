const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

export function isObjectId(value: string): boolean {
  return OBJECT_ID_RE.test(value);
}

/**
 * Generate a 24-character lowercase hexadecimal ObjectId string.
 */
export function generateObjectId(): string {
  const bytes = new Uint8Array(12);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function encodePostId(id: string): string {
  if (!isObjectId(id)) return id;
  let value = BigInt(`0x${id}`);
  let encoded = "";
  while (value > 0n) {
    encoded = ALPHABET[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  return encoded.padStart(17, "1");
}

export function decodePostId(value: string): string | null {
  if (isObjectId(value)) return value.toLowerCase();
  if (!/^[1-9A-HJ-NP-Za-km-z]{17}$/.test(value)) return null;
  let decoded = 0n;
  for (const character of value) {
    const digit = ALPHABET.indexOf(character);
    if (digit < 0) return null;
    decoded = decoded * 58n + BigInt(digit);
  }
  return decoded.toString(16).padStart(24, "0");
}

export function postTitleSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "post";
}

export function publicPostPath(post: {
  id?: string;
  slug: string;
  title: string;
}): string {
  if (!post.id) return `/blog/${post.slug}`;
  return `/blog/${encodePostId(post.id)}-${postTitleSlug(post.title)}`;
}

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { ApiError } from "./client.mjs";
import { defaultBridgeFilePath } from "./config.mjs";

const MAX_BRIDGE_BODY_BYTES = 2 * 1024 * 1024;

/**
 * Constant-time Bearer token check for loopback bridge requests.
 * @param {string | undefined} header
 * @param {string} expectedToken
 * @returns {boolean}
 */
function hasValidBridgeAuth(header, expectedToken) {
  const match = /^Bearer\s+(.+)$/i.exec((header ?? "").trim());
  const presented = match?.[1]?.trim() ?? "";
  if (!presented || !expectedToken) return false;
  const digest = (/** @type {string} */ value) =>
    createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(presented), digest(expectedToken));
}

/**
 * Read a bounded JSON request body from a Node HTTP `IncomingMessage`.
 * @param {http.IncomingMessage} req
 * @returns {Promise<Record<string, unknown>>}
 */
function readBridgeJsonBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BRIDGE_BODY_BYTES) {
        reject(new ApiError("VALIDATION_ERROR", "Request body too large", 413));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("error", reject);
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        reject(new ApiError("VALIDATION_ERROR", "JSON body is required", 400));
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(
            new ApiError(
              "VALIDATION_ERROR",
              "JSON body must be an object",
              400,
            ),
          );
          return;
        }
        resolve(/** @type {Record<string, unknown>} */ (parsed));
      } catch {
        reject(new ApiError("VALIDATION_ERROR", "Invalid JSON body", 400));
      }
    });
  });
}

/**
 * Send a JSON response on a Node HTTP `ServerResponse`.
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

/**
 * Start a loopback-only HTTP bridge inside Desktop Studio so the CLI and local
 * AI tools can inspect or patch the active draft live.
 * @param {{
 *   getState: () => unknown | Promise<unknown>,
 *   applyDraftPatch: (patch: Record<string, unknown>) => unknown | Promise<unknown>,
 *   triggerRefresh: () => void | Promise<void>,
 *   focusWindow?: () => void | Promise<void>,
 *   switchSite?: (payload: Record<string, unknown>) => unknown | Promise<unknown>,
 *   bridgeFilePath?: string,
 *   port?: number,
 * }} options
 */
export function createStudioBridge(options) {
  const bridgeFilePath = options.bridgeFilePath ?? defaultBridgeFilePath();
  const token = randomBytes(32).toString("hex");
  let activePort = 0;

  const server = http.createServer(async (req, res) => {
    if (!hasValidBridgeAuth(req.headers.authorization, token)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }

    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = (req.method ?? "GET").toUpperCase();

    try {
      if (method === "GET" && reqUrl.pathname === "/health") {
        sendJson(res, 200, { ok: true, pid: process.pid, port: activePort });
        return;
      }

      if (method === "GET" && reqUrl.pathname === "/state") {
        const state = await options.getState();
        sendJson(res, 200, {
          ok: true,
          pid: process.pid,
          ...(state && typeof state === "object" ? state : { state }),
        });
        return;
      }

      if (method === "POST" && reqUrl.pathname === "/draft/patch") {
        const patch = await readBridgeJsonBody(req);
        const activeDraft = await options.applyDraftPatch(patch);
        sendJson(res, 200, { ok: true, activeDraft });
        return;
      }

      if (method === "POST" && reqUrl.pathname === "/refresh") {
        await options.triggerRefresh();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && reqUrl.pathname === "/focus") {
        await options.focusWindow?.();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && reqUrl.pathname === "/site/switch") {
        if (!options.switchSite) {
          sendJson(res, 404, { ok: false, error: "Not found" });
          return;
        }
        const payload = await readBridgeJsonBody(req);
        const result = await options.switchSite(payload);
        sendJson(res, 200, {
          ok: true,
          ...(result && typeof result === "object" ? result : { result }),
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (error) {
      const status =
        error instanceof ApiError
          ? (error.status ?? 400)
          : error &&
              typeof error === "object" &&
              "status" in error &&
              typeof error.status === "number"
            ? error.status
            : 500;
      const code =
        error &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "string"
          ? error.code
          : undefined;
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, status, {
        ok: false,
        ...(code ? { code } : {}),
        error: message,
      });
    }
  });

  return {
    token,
    bridgeFilePath,
    async start() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.port ?? 0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve(undefined);
        });
      });

      const addr = server.address();
      activePort =
        addr && typeof addr === "object" ? addr.port : (options.port ?? 0);

      const dir = path.dirname(bridgeFilePath);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700).catch(() => {});
      await writeFile(
        bridgeFilePath,
        `${JSON.stringify(
          {
            port: activePort,
            token,
            pid: process.pid,
            startedAt: new Date().toISOString(),
          },
          null,
          2,
        )}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
      await chmod(bridgeFilePath, 0o600);

      return { port: activePort, token, bridgeFilePath };
    },
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve(undefined));
      });
      try {
        const current = await readBridgeInfo(bridgeFilePath);
        if (current && current.pid === process.pid) {
          await unlink(bridgeFilePath);
        }
      } catch {
        // Ignore cleanup errors
      }
    },
  };
}

/**
 * Read active Studio bridge connection info, or `null` if absent/invalid.
 * @param {string} [bridgeFilePath]
 * @returns {Promise<{ port: number, token: string, pid?: number, startedAt?: string } | null>}
 */
export async function readBridgeInfo(bridgeFilePath = defaultBridgeFilePath()) {
  try {
    const raw = await readFile(bridgeFilePath, "utf8");
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.port === "number" &&
      typeof parsed.token === "string" &&
      parsed.token.trim()
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Invoke a Local Studio Bridge endpoint from CLI or AI scripts.
 * @template T
 * @param {string} endpoint
 * @param {{
 *   method?: string,
 *   body?: unknown,
 *   bridgeFilePath?: string,
 *   fetchImpl?: typeof globalThis.fetch,
 * }} [opts]
 * @returns {Promise<T>}
 */
export async function callStudioBridge(endpoint, opts = {}) {
  const bridgeFilePath = opts.bridgeFilePath ?? defaultBridgeFilePath();
  const info = await readBridgeInfo(bridgeFilePath);
  if (!info) {
    throw new ApiError(
      "NOT_FOUND",
      `Desktop Studio is not running (missing bridge file at ${bridgeFilePath}). Launch "pnpm studio" first.`,
      404,
    );
  }

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const url = `http://127.0.0.1:${info.port}${endpoint}`;
  /** @type {Response} */
  let response;
  try {
    response = await fetchImpl(url, {
      method: opts.method ?? "GET",
      headers: {
        Authorization: `Bearer ${info.token}`,
        Accept: "application/json",
        ...(opts.body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
  } catch (error) {
    throw new ApiError(
      "NETWORK_ERROR",
      `Could not reach Desktop Studio at ${url}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const text = await response.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }

  if (!response.ok) {
    const msg =
      typeof parsed?.error === "string"
        ? parsed.error
        : `Studio bridge HTTP ${response.status}`;
    const knownCodes = new Set([
      "AUTH_REQUIRED",
      "UNAUTHORIZED",
      "NOT_FOUND",
      "VALIDATION_ERROR",
      "USAGE_ERROR",
      "CONFLICT",
      "AMBIGUOUS_REF",
      "RATE_LIMITED",
      "SERVER_ERROR",
      "NETWORK_ERROR",
    ]);
    const rawCode = typeof parsed?.code === "string" ? parsed.code : "";
    if (knownCodes.has(rawCode)) {
      throw new ApiError(
        /** @type {import("./client.mjs").ApiErrorCode} */ (rawCode),
        msg,
        response.status,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new ApiError("UNAUTHORIZED", msg, response.status);
    }
    if (response.status === 404) {
      throw new ApiError("NOT_FOUND", msg, response.status);
    }
    if (response.status === 409) {
      throw new ApiError("CONFLICT", msg, response.status);
    }
    if (response.status >= 500) {
      throw new ApiError("SERVER_ERROR", msg, response.status);
    }
    throw new ApiError("VALIDATION_ERROR", msg, response.status);
  }

  return /** @type {T} */ (parsed);
}

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Type } from "@mariozechner/pi-ai";
import { detectImageMime, MAX_IMAGE_BYTES } from "@mxr612/blog-cli/frontmatter";

const READ_FILE_MAX_BYTES = 32 * 1024;
const READ_FILE_DEFAULT_LIMIT = 250;
const BASH_MAX_LINES = 400;
const BASH_MAX_BYTES = 32 * 1024;
const BASH_DEFAULT_TIMEOUT_SEC = 60;
const BASH_MAX_TIMEOUT_SEC = 300;
const SHELL_PROBE_MARKER = "__BS_PATH__";

const ReadFileParams = Type.Object({
  path: Type.String({
    description:
      "要读取的本地文件或目录路径（支持绝对路径、~/ 路径，或相对当前工作区的路径）。读取当前正在编辑的文章正文请使用 read_article。",
  }),
  offset: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "起始行号（1-based，默认 1）。",
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 500,
      description: "最多读取行数（默认 250，上限 500）。",
    }),
  ),
});

const BashParams = Type.Object({
  command: Type.String({
    description: "要在本地执行的 shell 命令（支持管道、重定向及调用本机 CLI 工具）。",
  }),
  cwd: Type.Optional(
    Type.String({
      description: "可选工作目录，默认为当前文章工作区目录或用户主目录。",
    }),
  ),
  timeoutSeconds: Type.Optional(
    Type.Number({
      minimum: 1,
      maximum: BASH_MAX_TIMEOUT_SEC,
      description: `超时时间（秒，默认 ${BASH_DEFAULT_TIMEOUT_SEC}，上限 ${BASH_MAX_TIMEOUT_SEC}）。`,
    }),
  ),
});

/** @type {Map<string, string>} */
const cachedLoginShellPathByKey = new Map();

function resolvePosixShell(env) {
  const candidates = [env?.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "/bin/sh";
}

function mergePathLists(...pathStrings) {
  const sep = process.platform === "win32" ? ";" : ":";
  const seen = new Set();
  const out = [];
  for (const str of pathStrings) {
    if (!str || typeof str !== "string") continue;
    for (const part of str.split(sep)) {
      const clean = part.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.join(sep);
}

/**
 * Enrich `PATH` from the user's login shell plus standard Homebrew/local CLI
 * locations so GUI-launched Electron sees installed CLI tools.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [baseEnv]
 * @param {{ homeDir?: string, probeLoginShell?: boolean }} [options]
 * @returns {Record<string, string | undefined>}
 */
export function resolveShellEnvironment(
  baseEnv = process.env,
  options = {},
) {
  const homeDir = options.homeDir ?? os.homedir();
  const mergedEnv = { ...baseEnv };
  if (process.platform === "win32") {
    return mergedEnv;
  }

  const shellPath = resolvePosixShell(mergedEnv);
  const probeLoginShell = options.probeLoginShell !== false;
  let loginPath = "";
  if (probeLoginShell) {
    const cacheKey = `${shellPath}\0${homeDir}`;
    if (cachedLoginShellPathByKey.has(cacheKey)) {
      loginPath = cachedLoginShellPathByKey.get(cacheKey) ?? "";
    } else {
      try {
        const out = execFileSync(
          shellPath,
          ["-lc", `printf "${SHELL_PROBE_MARKER}%s${SHELL_PROBE_MARKER}" "$PATH"`],
          {
            timeout: 2500,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            env: { ...mergedEnv, HOME: homeDir },
          },
        );
        const start = out.indexOf(SHELL_PROBE_MARKER);
        const end =
          start >= 0
            ? out.indexOf(SHELL_PROBE_MARKER, start + SHELL_PROBE_MARKER.length)
            : -1;
        if (start >= 0 && end > start) {
          loginPath = out.slice(start + SHELL_PROBE_MARKER.length, end);
        }
      } catch {
        // Fallback to standard dirs + inherited PATH
      }
      cachedLoginShellPathByKey.set(cacheKey, loginPath);
    }
  }

  const standardDirs = [
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, ".bun", "bin"),
    path.join(homeDir, ".cargo", "bin"),
    path.join(homeDir, "go", "bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(":");

  mergedEnv.PATH = mergePathLists(loginPath, mergedEnv.PATH, standardDirs);
  return mergedEnv;
}

function canonicalizePath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function expandLocalPath(rawPath, baseDir, homeDir) {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed) return "";
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return path.resolve(baseDir || homeDir, trimmed);
}

function isWithinDir(parentDir, candidatePath) {
  const rel = path.relative(parentDir, candidatePath);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function truncateTailLinesAndBytes(text, maxLines, maxBytes) {
  const lines = String(text ?? "").split(/\r?\n/);
  let truncated = false;
  let slice = lines;
  if (slice.length > maxLines) {
    slice = slice.slice(slice.length - maxLines);
    truncated = true;
  }
  let joined = slice.join("\n");
  if (Buffer.byteLength(joined, "utf8") > maxBytes) {
    truncated = true;
    const kept = [];
    let bytes = 0;
    for (let i = slice.length - 1; i >= 0; i -= 1) {
      const line = slice[i];
      const lineBytes = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
      if (bytes + lineBytes > maxBytes) {
        if (kept.length === 0) {
          // Single line exceeds maxBytes: keep trailing bytes aligned safely via slice
          const buf = Buffer.from(line, "utf8");
          kept.unshift(buf.subarray(Math.max(0, buf.length - maxBytes)).toString("utf8"));
        }
        break;
      }
      kept.unshift(line);
      bytes += lineBytes;
    }
    joined = kept.join("\n");
  }
  return { text: joined, truncated };
}

/**
 * Build a credential/secret path guard shared across local tools, image loaders,
 * and user attachment preparation.
 * @param {{
 *   homeDir?: string,
 *   piAgentDir?: string,
 *   settingsPath?: string | null,
 * }} [options]
 * @returns {(targetPath: string) => boolean}
 */
export function createSensitivePathChecker(options = {}) {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const piAgentDir = path.resolve(
    options.piAgentDir ?? path.join(homeDir, ".pi", "agent"),
  );
  const settingsPath = options.settingsPath
    ? path.resolve(options.settingsPath)
    : null;

  const sensitiveExact = [];
  if (settingsPath) {
    sensitiveExact.push(settingsPath, canonicalizePath(settingsPath));
  }
  const piAuthPath = path.join(piAgentDir, "auth.json");
  sensitiveExact.push(piAuthPath, canonicalizePath(piAuthPath));

  const sshDirs = [
    path.join(homeDir, ".ssh"),
    canonicalizePath(path.join(homeDir, ".ssh")),
  ];

  return (resolvedPath) => {
    const raw = String(resolvedPath ?? "").trim();
    if (!raw) return false;
    const candidates = new Set([path.resolve(raw), canonicalizePath(raw)]);

    for (const candidate of candidates) {
      if (sensitiveExact.includes(candidate)) {
        return true;
      }
    }

    for (const candidate of candidates) {
      if (sshDirs.some((dir) => isWithinDir(dir, candidate))) {
        const base = path.basename(candidate);
        if (
          (base.startsWith("id_") && !base.endsWith(".pub")) ||
          base.endsWith(".pem") ||
          base.endsWith(".key")
        ) {
          return true;
        }
      }
    }
    return false;
  };
}

/**
 * Create local filesystem & CLI harness tools (`read_file` and `bash`).
 *
 * @param {{
 *   getWorkspaceDir?: () => string,
 *   getActiveArticlePath?: () => string | null,
 *   settingsPath?: string,
 *   piAgentDir?: string,
 *   homeDir?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   probeLoginShell?: boolean,
 *   resizeImage?: (buffer: Buffer, mime: string) => Promise<{ buffer: Buffer, mime: string, width?: number, height?: number }> | { buffer: Buffer, mime: string, width?: number, height?: number },
 *   supportsImageInput?: () => boolean,
 *   isSensitivePath?: (targetPath: string) => boolean,
 * }} [options]
 */
export function createLocalHarnessTools(options = {}) {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const piAgentDir = path.resolve(
    options.piAgentDir ?? path.join(homeDir, ".pi", "agent"),
  );
  const settingsPath = options.settingsPath
    ? path.resolve(options.settingsPath)
    : null;
  const baseEnv = options.env ?? process.env;
  const probeLoginShell = options.probeLoginShell;
  const isSensitiveCredentialPath =
    options.isSensitivePath ??
    createSensitivePathChecker({ homeDir, piAgentDir, settingsPath });

  function resolveBaseDir() {
    const ws = String(options.getWorkspaceDir?.() ?? "").trim();
    if (ws && existsSync(ws)) {
      return path.resolve(ws);
    }
    return homeDir;
  }

  const readFileTool = {
    name: "read_file",
    label: "读取本地文件",
    description:
      "读取本机上的 Skill 文档（如 SKILL.md）、辅助参考文件、图片（PNG/JPEG/GIF/WebP）、配置文件或脚本。读取当前正在编辑的文章正文请使用 read_article，不要用此工具读取当前文章源文件。",
    parameters: ReadFileParams,
    execute: async (_toolCallId, params) => {
      const baseDir = resolveBaseDir();
      const targetPath = expandLocalPath(params?.path, baseDir, homeDir);
      if (!targetPath) {
        return {
          content: [{ type: "text", text: "请提供要读取的文件或目录路径。" }],
          details: { error: "empty_path" },
        };
      }

      if (isSensitiveCredentialPath(targetPath)) {
        return {
          content: [
            {
              type: "text",
              text: `出于安全策略，禁止读取凭据/私钥文件：${targetPath}`,
            },
          ],
          details: { path: targetPath, error: "sensitive_path_blocked" },
        };
      }

      const activeArticlePath = options.getActiveArticlePath?.();
      if (
        activeArticlePath &&
        canonicalizePath(targetPath) === canonicalizePath(activeArticlePath)
      ) {
        return {
          content: [
            {
              type: "text",
              text: "该路径是当前正在编辑的文章源文件（可能包含尚未保存的编辑器改动），请改用 `read_article` 或 `search_article` 读取最新正文。",
            },
          ],
          details: { path: targetPath, error: "use_read_article" },
        };
      }

      if (!existsSync(targetPath)) {
        return {
          content: [{ type: "text", text: `文件或目录不存在：${targetPath}` }],
          details: { path: targetPath, error: "not_found" },
        };
      }

      let st;
      try {
        st = statSync(targetPath);
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: `无法访问路径：${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          details: { path: targetPath, error: "stat_failed" },
        };
      }

      if (st.isDirectory()) {
        try {
          const entries = readdirSync(targetPath, { withFileTypes: true })
            .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
            .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
          const sliced = entries.slice(0, 100);
          const suffix =
            entries.length > 100
              ? `\n\n… 仅展示前 100 项（共 ${entries.length} 项）`
              : "";
          return {
            content: [
              {
                type: "text",
                text: `目录 ${targetPath}（共 ${entries.length} 项）：\n${sliced.join("\n")}${suffix}`,
              },
            ],
            details: {
              path: targetPath,
              isDirectory: true,
              entryCount: entries.length,
              truncated: entries.length > 100,
            },
          };
        } catch (err) {
          return {
            content: [
              {
                type: "text",
                text: `读取目录失败：${err instanceof Error ? err.message : String(err)}`,
              },
            ],
            details: { path: targetPath, error: "readdir_failed" },
          };
        }
      }

      let rawBuf;
      try {
        rawBuf = readFileSync(targetPath);
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: `读取文件失败：${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          details: { path: targetPath, error: "read_failed" },
        };
      }

      const detectedImageMime = detectImageMime(rawBuf);
      if (detectedImageMime) {
        if (rawBuf.length > MAX_IMAGE_BYTES) {
          return {
            content: [
              {
                type: "text",
                text: `图片文件超过 5 MB 限制，无法读取：${targetPath}（${rawBuf.length} bytes）`,
              },
            ],
            details: { path: targetPath, error: "image_too_large" },
          };
        }
        const normalized = options.resizeImage
          ? await options.resizeImage(rawBuf, detectedImageMime)
          : { buffer: rawBuf, mime: detectedImageMime };
        const finalBuf = normalized?.buffer ?? rawBuf;
        const finalMime = normalized?.mime || detectedImageMime;
        const dims =
          normalized?.width && normalized?.height
            ? `, ${normalized.width}×${normalized.height}`
            : "";
        const supportsVision = options.supportsImageInput
          ? options.supportsImageInput()
          : true;
        return {
          content: [
            {
              type: "text",
              text: `[image: ${targetPath} · ${finalMime}, ${finalBuf.length} bytes${dims}]${supportsVision ? "" : "\n（注意：当前所选模型不支持视觉输入，图像像素未传入模型）"}`,
            },
            {
              type: "image",
              data: finalBuf.toString("base64"),
              mimeType: finalMime,
            },
          ],
          details: {
            path: targetPath,
            isImage: true,
            mimeType: finalMime,
            bytes: finalBuf.length,
          },
        };
      }

      const probeLen = Math.min(rawBuf.length, 4096);
      for (let i = 0; i < probeLen; i += 1) {
        if (rawBuf[i] === 0) {
          return {
            content: [
              {
                type: "text",
                text: `检测到二进制文件，暂不支持文本读取：${targetPath}（${rawBuf.length} bytes）`,
              },
            ],
            details: { path: targetPath, error: "binary_file" },
          };
        }
      }

      const text = rawBuf.toString("utf8");
      const allLines = text.split(/\r?\n/);
      const totalLines = allLines.length;
      const offset = Math.max(1, Number(params?.offset ?? 1) || 1);
      const limit = Math.min(
        500,
        Math.max(1, Number(params?.limit ?? READ_FILE_DEFAULT_LIMIT) || READ_FILE_DEFAULT_LIMIT),
      );

      if (offset > totalLines) {
        return {
          content: [
            {
              type: "text",
              text: `起始行 offset=${offset} 超出文件总行数（共 ${totalLines} 行）：${targetPath}`,
            },
          ],
          details: {
            path: targetPath,
            startLine: offset,
            endLine: totalLines,
            totalLines,
            truncated: false,
          },
        };
      }

      const outLines = [];
      let bytes = 0;
      let truncated = false;
      let endLine = offset - 1;

      for (let idx = offset - 1; idx < totalLines && outLines.length < limit; idx += 1) {
        const formatted = `L${idx + 1}: ${allLines[idx]}`;
        const addBytes = Buffer.byteLength(formatted, "utf8") + (outLines.length > 0 ? 1 : 0);
        if (bytes + addBytes > READ_FILE_MAX_BYTES && outLines.length > 0) {
          truncated = true;
          break;
        }
        outLines.push(formatted);
        bytes += addBytes;
        endLine = idx + 1;
      }
      if (endLine < totalLines && !truncated && outLines.length >= limit) {
        truncated = true;
      }

      const header = `[file: ${targetPath} · L${offset}–L${endLine} / 共 ${totalLines} 行${truncated ? " · 已截断" : ""}]`;
      const body = outLines.join("\n");
      const tailHint =
        endLine < totalLines
          ? `\n\n[可继续传入 offset=${endLine + 1} 读取后续内容]`
          : "";

      return {
        content: [{ type: "text", text: `${header}\n${body}${tailHint}` }],
        details: {
          path: targetPath,
          startLine: offset,
          endLine,
          totalLines,
          truncated,
        },
      };
    },
  };

  const bashTool = {
    name: "bash",
    label: "执行本地命令",
    description:
      "通过本机 shell 执行 CLI 命令（可调用外部 CLI、查询本机环境/其他系统数据或执行脚本）。严禁用于直接改写当前文章源文件；文章读写请使用 read_article / propose_edit / edit_article。",
    parameters: BashParams,
    execute: async (_toolCallId, params, signal) => {
      const command = String(params?.command ?? "");
      if (!command.trim()) {
        return {
          content: [{ type: "text", text: "命令不能为空。" }],
          details: { error: "empty_command", exitCode: 1 },
        };
      }

      const baseDir = resolveBaseDir();
      const cwd = params?.cwd
        ? expandLocalPath(params.cwd, baseDir, homeDir)
        : baseDir;

      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
        return {
          content: [{ type: "text", text: `工作目录不存在或不是文件夹：${cwd}` }],
          details: { command, cwd, error: "invalid_cwd", exitCode: 1 },
        };
      }

      const timeoutSec = Math.min(
        BASH_MAX_TIMEOUT_SEC,
        Math.max(1, Number(params?.timeoutSeconds ?? BASH_DEFAULT_TIMEOUT_SEC) || BASH_DEFAULT_TIMEOUT_SEC),
      );
      const timeoutMs = timeoutSec * 1000;
      const env = resolveShellEnvironment(baseEnv, { homeDir, probeLoginShell });
      const isWin = process.platform === "win32";
      const shellCmd = isWin ? process.env.ComSpec || "cmd.exe" : resolvePosixShell(env);
      const shellArgs = isWin ? ["/d", "/s", "/c", command] : ["-c", command];

      const startedAt = Date.now();
      return await new Promise((resolve) => {
        let settled = false;
        let timedOut = false;
        let aborted = false;
        /** @type {Buffer[]} */
        const chunks = [];
        let killEscalationTimer = null;

        const child = spawn(shellCmd, shellArgs, {
          cwd,
          env,
          detached: !isWin,
          stdio: ["ignore", "pipe", "pipe"],
        });

        const terminateChild = () => {
          if (child.killed || child.exitCode !== null) return;
          if (!isWin && typeof child.pid === "number") {
            try {
              process.kill(-child.pid, "SIGTERM");
            } catch {
              try {
                child.kill("SIGTERM");
              } catch {
                // Ignore if already exited
              }
            }
            killEscalationTimer = setTimeout(() => {
              try {
                process.kill(-child.pid, "SIGKILL");
              } catch {
                // Ignore
              }
            }, 1500);
          } else {
            try {
              child.kill();
            } catch {
              // Ignore
            }
          }
        };

        const finish = (exitCode, extraError = "") => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutTimer);
          if (killEscalationTimer) clearTimeout(killEscalationTimer);
          signal?.removeEventListener("abort", onAbort);

          const durationMs = Date.now() - startedAt;
          const rawOutput = Buffer.concat(chunks).toString("utf8");
          const { text: sliced, truncated } = truncateTailLinesAndBytes(
            rawOutput,
            BASH_MAX_LINES,
            BASH_MAX_BYTES,
          );
          const trimmedOut = sliced.trimEnd();
          const parts = [];
          if (trimmedOut) parts.push(trimmedOut);
          if (extraError) parts.push(extraError);
          if (truncated) {
            parts.push(`[输出已截断，仅保留末尾 ${BASH_MAX_LINES} 行 / ${BASH_MAX_BYTES / 1024}KB]`);
          }
          if (timedOut) {
            parts.push(`[命令超时，已于 ${timeoutSec}s 终止]`);
          } else if (aborted) {
            parts.push("[命令已中止]");
          } else if (exitCode !== 0 && exitCode !== null) {
            parts.push(`[exit code ${exitCode}]`);
          } else if (!trimmedOut && !extraError) {
            parts.push("(命令已执行完成，无输出，退出码 0)");
          }

          resolve({
            content: [{ type: "text", text: parts.join("\n\n") }],
            details: {
              command,
              cwd,
              exitCode: exitCode ?? (timedOut || aborted ? null : 1),
              timedOut,
              aborted,
              truncated,
              durationMs,
            },
          });
        };

        const onAbort = () => {
          aborted = true;
          terminateChild();
        };

        const timeoutTimer = setTimeout(() => {
          timedOut = true;
          terminateChild();
        }, timeoutMs);

        if (signal?.aborted) {
          onAbort();
        } else {
          signal?.addEventListener("abort", onAbort, { once: true });
        }

        child.stdout?.on("data", (d) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)));
        child.stderr?.on("data", (d) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)));
        child.once("error", (err) => {
          finish(1, `启动命令失败：${err instanceof Error ? err.message : String(err)}`);
        });
        child.once("close", (code) => {
          finish(typeof code === "number" ? code : 1);
        });
      });
    },
  };

  return [readFileTool, bashTool];
}

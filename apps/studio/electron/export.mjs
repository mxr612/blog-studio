import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { detectImageMime } from "@mxr612/blog-cli/frontmatter";
import { resolveStudioAssetPath } from "./local-assets.mjs";
import { stitchPngBuffersVertically } from "./png-stitch.mjs";

const MAX_REMOTE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TILE_DEVICE_PX = 8000;

function sanitizeBaseName(raw) {
  const cleaned = String(raw ?? "")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.\-\s]+|[.\-\s]+$/g, "")
    .slice(0, 80)
    .replace(/[.\-\s]+$/g, "");
  return cleaned || "untitled";
}

function escapeFooterHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function waitForPageAssets(win) {
  await win.webContents.executeJavaScript(`
    (async () => {
      try {
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }
      } catch {}
      const imgs = Array.from(document.images || []);
      await Promise.all(
        imgs.map(
          (img) =>
            new Promise((resolve) => {
              if (img.complete && img.naturalWidth > 0) return resolve();
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                resolve();
              };
              img.addEventListener("load", finish, { once: true });
              img.addEventListener("error", finish, { once: true });
              setTimeout(finish, 5000);
            }),
        ),
      );
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })();
  `);
}

async function withHiddenExportWindow(BrowserWindow, html, options, callback) {
  const tmpFile = path.join(os.tmpdir(), `blog-studio-export-${randomUUID()}.html`);
  await writeFile(tmpFile, html, "utf8");
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: Math.max(320, Math.ceil(options.width ?? 800)),
    height: Math.max(320, Math.ceil(options.height ?? 900)),
    enableLargerThanScreen: true,
    backgroundColor: "#ffffff",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  });
  try {
    await win.loadFile(tmpFile);
    await waitForPageAssets(win);
    return await callback(win);
  } finally {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {
      // Ignore destroy errors
    }
    await unlink(tmpFile).catch(() => {});
  }
}

async function captureCdpClipPng(win, { x, y, width, height, scale }) {
  const dbg = win.webContents.debugger;
  const attachedHere = !dbg.isAttached();
  if (attachedHere) {
    dbg.attach("1.3");
  }
  try {
    const safeScale = scale === 1 ? 1 : 2;
    const clipX = Math.max(0, Math.floor(x));
    const clipY = Math.max(0, Math.floor(y));
    const clipW = Math.max(1, Math.ceil(width));
    const clipH = Math.max(1, Math.ceil(height));
    const tileCssHeight = Math.floor(MAX_TILE_DEVICE_PX / safeScale);

    // Output bitmap dimensions = clip * deviceScaleFactor * clip.scale.
    // Keep clip.scale = 1 so deviceScaleFactor alone controls Retina scaling,
    // and cap each tile below GPU texture height limits to prevent wrap-around duplication.
    await dbg.sendCommand("Emulation.setDeviceMetricsOverride", {
      width: Math.max(clipX + clipW, 320),
      height: Math.max(Math.min(clipH, tileCssHeight), 320),
      deviceScaleFactor: safeScale,
      mobile: false,
    });

    const slices = [];
    for (let offset = 0; offset < clipH; offset += tileCssHeight) {
      const sliceH = Math.min(tileCssHeight, clipH - offset);
      const res = await dbg.sendCommand("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: true,
        clip: {
          x: clipX,
          y: clipY + offset,
          width: clipW,
          height: sliceH,
          scale: 1,
        },
      });
      slices.push(Buffer.from(res.data, "base64"));
    }
    return slices.length === 1 ? slices[0] : stitchPngBuffersVertically(slices);
  } finally {
    if (attachedHere) {
      try {
        dbg.detach();
      } catch {
        // Ignore detach errors
      }
    }
  }
}

function isPathInsideDir(baseDir, candidate) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(candidate));
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

export function registerExportIpcHandlers({
  ipcMain,
  BrowserWindow,
  dialog,
  clipboard,
  ClipboardItem,
  nativeImage,
  shell,
  getMainWindow,
  getWorkspaceRoot,
  getLocalWorkspaceDir,
}) {
  const exportedPaths = new Set();

  const parentWin = () => {
    const win = getMainWindow?.();
    return win && !win.isDestroyed() ? win : undefined;
  };

  ipcMain.handle("export:saveFile", async (_event, input) => {
    const defaultName = String(input?.defaultFilename ?? "export.txt");
    const filters = Array.isArray(input?.filters) ? input.filters : [];
    const encoding = input?.encoding === "base64" ? "base64" : "utf8";
    const data = String(input?.data ?? "");

    const win = parentWin();
    const res = win
      ? await dialog.showSaveDialog(win, { defaultPath: defaultName, filters })
      : await dialog.showSaveDialog({ defaultPath: defaultName, filters });
    if (res.canceled || !res.filePath) {
      return { ok: false, canceled: true };
    }

    const buf =
      encoding === "base64"
        ? Buffer.from(data, "base64")
        : Buffer.from(data, "utf8");
    await mkdir(path.dirname(res.filePath), { recursive: true });
    await writeFile(res.filePath, buf);
    exportedPaths.add(path.resolve(res.filePath));
    return {
      ok: true,
      filePath: res.filePath,
      byteLength: buf.byteLength,
    };
  });

  ipcMain.handle("export:renderLongImage", async (_event, input) => {
    const html = String(input?.html ?? "");
    const width = Math.max(320, Math.min(1600, Number(input?.width) || 680));
    const scale = Number(input?.scale) === 1 ? 1 : 2;
    const mode = input?.mode === "clipboard" ? "clipboard" : "save";
    const defaultName = String(input?.defaultFilename ?? "article.png");

    let targetPath = "";
    if (mode === "save") {
      const win = parentWin();
      const res = win
        ? await dialog.showSaveDialog(win, {
            defaultPath: defaultName,
            filters: [{ name: "PNG Image", extensions: ["png"] }],
          })
        : await dialog.showSaveDialog({
            defaultPath: defaultName,
            filters: [{ name: "PNG Image", extensions: ["png"] }],
          });
      if (res.canceled || !res.filePath) {
        return { ok: false, canceled: true };
      }
      targetPath = res.filePath;
    }

    const captured = await withHiddenExportWindow(
      BrowserWindow,
      html,
      { width: Math.max(width + 96, 320), height: 1000 },
      async (win) => {
        const dbg = win.webContents.debugger;
        const attachedHere = !dbg.isAttached();
        if (attachedHere) {
          dbg.attach("1.3");
        }
        try {
          await dbg.sendCommand("Emulation.setDeviceMetricsOverride", {
            width: Math.max(width + 96, 320),
            height: 1000,
            deviceScaleFactor: scale,
            mobile: false,
          });
          await win.webContents.executeJavaScript(
            "new Promise((r) => requestAnimationFrame(r))",
          );
          const rect = await win.webContents.executeJavaScript(`
            (() => {
              const el = document.querySelector(".export-capture-root") || document.body;
              const r = el.getBoundingClientRect();
              return {
                x: Math.max(0, r.left),
                y: Math.max(0, r.top),
                width: Math.max(1, Math.ceil(r.width)),
                height: Math.max(1, Math.ceil(Math.max(el.scrollHeight || 0, r.height))),
              };
            })();
          `);
          const pngBuf = await captureCdpClipPng(win, {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            scale,
          });
          return { pngBuf, width: rect.width * scale, height: rect.height * scale };
        } finally {
          if (attachedHere) {
            try {
              dbg.detach();
            } catch {
              // Ignore detach errors
            }
          }
        }
      },
    );

    if (mode === "clipboard") {
      if (
        typeof clipboard?.write === "function" &&
        typeof ClipboardItem === "function"
      ) {
        await clipboard.write([
          new ClipboardItem({
            "image/png": new Blob([captured.pngBuf], { type: "image/png" }),
          }),
        ]);
      } else if (typeof clipboard?.writeImage === "function" && nativeImage) {
        const img = nativeImage.createFromBuffer(captured.pngBuf);
        clipboard.writeImage(img);
      } else {
        throw new Error("Clipboard image writing is unavailable");
      }
      return {
        ok: true,
        width: captured.width,
        height: captured.height,
        byteLength: captured.pngBuf.byteLength,
      };
    }

    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, captured.pngBuf);
    exportedPaths.add(path.resolve(targetPath));
    return {
      ok: true,
      filePath: targetPath,
      width: captured.width,
      height: captured.height,
      byteLength: captured.pngBuf.byteLength,
    };
  });

  ipcMain.handle("export:renderCards", async (_event, input) => {
    const html = String(input?.html ?? "");
    const baseName = sanitizeBaseName(input?.baseName ?? "cards");
    const scale = Number(input?.scale) === 1 ? 1 : 2;
    const cardWidth = Math.max(320, Math.min(1200, Number(input?.cardWidth) || 540));

    const win = parentWin();
    const res = win
      ? await dialog.showOpenDialog(win, {
          properties: ["openDirectory", "createDirectory"],
        })
      : await dialog.showOpenDialog({
          properties: ["openDirectory", "createDirectory"],
        });
    if (res.canceled || !res.filePaths?.[0]) {
      return { ok: false, canceled: true };
    }
    const dirPath = res.filePaths[0];

    const filePaths = await withHiddenExportWindow(
      BrowserWindow,
      html,
      { width: Math.max(cardWidth, 320), height: 1000 },
      async (hiddenWin) => {
        const safeScale = scale === 1 ? 1 : 2;
        const dbg = hiddenWin.webContents.debugger;
        dbg.attach("1.3");
        const written = [];
        try {
          await dbg.sendCommand("Emulation.setDeviceMetricsOverride", {
            width: Math.max(cardWidth, 320),
            height: 1000,
            deviceScaleFactor: safeScale,
            mobile: false,
          });
          await hiddenWin.webContents.executeJavaScript(
            "new Promise((r) => requestAnimationFrame(r))",
          );
          const rects = await hiddenWin.webContents.executeJavaScript(`
            Array.from(document.querySelectorAll(".export-card")).map((el) => {
              const r = el.getBoundingClientRect();
              return {
                x: Math.max(0, r.left),
                y: Math.max(0, r.top),
                width: Math.max(1, Math.ceil(r.width)),
                height: Math.max(1, Math.ceil(r.height)),
              };
            });
          `);
          if (!Array.isArray(rects) || rects.length === 0) {
            throw new Error("No cards found to export");
          }
          await dbg.sendCommand("Emulation.setDeviceMetricsOverride", {
            width: Math.max(cardWidth, 320),
            height: Math.max(Math.ceil(rects[0].height), 400),
            deviceScaleFactor: safeScale,
            mobile: false,
          });
          for (let i = 0; i < rects.length; i += 1) {
            const r = rects[i];
            const shot = await dbg.sendCommand("Page.captureScreenshot", {
              format: "png",
              fromSurface: true,
              captureBeyondViewport: true,
              clip: {
                x: r.x,
                y: r.y,
                width: r.width,
                height: r.height,
                scale: 1,
              },
            });
            const filename = `${baseName}-${String(i + 1).padStart(2, "0")}.png`;
            const target = path.join(dirPath, filename);
            await writeFile(target, Buffer.from(shot.data, "base64"));
            exportedPaths.add(path.resolve(target));
            written.push(target);
          }
        } finally {
          try {
            dbg.detach();
          } catch {
            // Ignore detach error
          }
        }
        return written;
      },
    );

    if (filePaths[0]) {
      exportedPaths.add(path.resolve(dirPath));
    }
    return {
      ok: true,
      dirPath,
      filePaths,
      count: filePaths.length,
    };
  });

  ipcMain.handle("export:renderPdf", async (_event, input) => {
    const html = String(input?.html ?? "");
    const defaultName = String(input?.defaultFilename ?? "article.pdf");
    const pageSize = input?.pageSize === "Letter" ? "Letter" : "A4";
    const margins = input?.margins ?? { top: 0.65, bottom: 0.72, left: 0.65, right: 0.65 };
    const showPageNumbers = input?.showPageNumbers !== false;
    const footerText = String(input?.footerText ?? "").trim();

    const win = parentWin();
    const res = win
      ? await dialog.showSaveDialog(win, {
          defaultPath: defaultName,
          filters: [{ name: "PDF Document", extensions: ["pdf"] }],
        })
        : await dialog.showSaveDialog({
          defaultPath: defaultName,
          filters: [{ name: "PDF Document", extensions: ["pdf"] }],
        });
    if (res.canceled || !res.filePath) {
      return { ok: false, canceled: true };
    }

    const pdfBuf = await withHiddenExportWindow(
      BrowserWindow,
      html,
      { width: 900, height: 1100 },
      async (hiddenWin) => {
        const footerTemplate = `
          <div style="width:100%;font-size:9px;color:#6b7280;padding:0 36px;display:flex;justify-content:space-between;align-items:center;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;">
            <span>${escapeFooterHtml(footerText)}</span>
            ${showPageNumbers ? '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span>' : "<span></span>"}
          </div>
        `;
        return await hiddenWin.webContents.printToPDF({
          pageSize,
          printBackground: true,
          margins: {
            top: Number(margins.top) || 0.65,
            bottom: Number(margins.bottom) || 0.72,
            left: Number(margins.left) || 0.65,
            right: Number(margins.right) || 0.65,
          },
          displayHeaderFooter: Boolean(showPageNumbers || footerText),
          headerTemplate: "<span></span>",
          footerTemplate,
        });
      },
    );

    await mkdir(path.dirname(res.filePath), { recursive: true });
    await writeFile(res.filePath, pdfBuf);
    exportedPaths.add(path.resolve(res.filePath));
    return {
      ok: true,
      filePath: res.filePath,
      byteLength: pdfBuf.byteLength,
    };
  });

  ipcMain.handle("export:fetchImageDataUrl", async (_event, input) => {
    const rawUrl = String(input?.url ?? "").trim();
    const localFilePath =
      typeof input?.localFilePath === "string" && input.localFilePath.trim()
        ? path.resolve(input.localFilePath.trim())
        : null;
    if (!rawUrl) return { ok: false };

    if (/^https?:\/\//i.test(rawUrl)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(rawUrl, { signal: controller.signal });
        if (!res.ok) return { ok: false };
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > MAX_REMOTE_IMAGE_BYTES) {
          return { ok: false };
        }
        const mime = detectImageMime(buf);
        if (!mime) return { ok: false };
        return {
          ok: true,
          mime,
          dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
        };
      } catch {
        return { ok: false };
      } finally {
        clearTimeout(timer);
      }
    }

    const workspaceRoot = await getWorkspaceRoot().catch(() => "");
    const localDir = await getLocalWorkspaceDir().catch(() => "");
    const allowedRoots = [workspaceRoot, localDir].filter(Boolean);
    const candidateDirs = [];
    if (
      localFilePath &&
      allowedRoots.some((root) => isPathInsideDir(root, localFilePath))
    ) {
      candidateDirs.push(path.dirname(localFilePath));
    }
    if (localDir) candidateDirs.push(localDir);
    if (workspaceRoot) candidateDirs.push(workspaceRoot);

    const normalizedAssetUrl = rawUrl.startsWith("studio-asset://")
      ? rawUrl
      : `studio-asset://local/${rawUrl
          .split(/[?#]/)[0]
          .replace(/^(?:\.\/)+/, "")
          .split("/")
          .filter(Boolean)
          .map((s) => encodeURIComponent(s))
          .join("/")}`;

    for (const dir of candidateDirs) {
      const resolved = resolveStudioAssetPath(dir, normalizedAssetUrl);
      if (!resolved) continue;
      try {
        const buf = await readFile(resolved);
        if (buf.length === 0 || buf.length > MAX_REMOTE_IMAGE_BYTES) {
          continue;
        }
        const mime = detectImageMime(buf);
        if (!mime) continue;
        return {
          ok: true,
          mime,
          dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
        };
      } catch {
        // Check next candidate dir
      }
    }
    return { ok: false };
  });

  ipcMain.handle("export:revealPath", async (_event, targetPath) => {
    const resolved = path.resolve(String(targetPath ?? ""));
    if (!exportedPaths.has(resolved)) {
      return { ok: false };
    }
    shell.showItemInFolder(resolved);
    return { ok: true };
  });
}

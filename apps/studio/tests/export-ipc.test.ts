import { deflateSync } from "node:zlib";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { registerExportIpcHandlers } from "../electron/export.mjs";

const ONE_BY_ONE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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

function makeChunk(type: string, data: Buffer): Buffer {
  const t = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([t, data]);
  let c = 0xffffffff;
  for (let i = 0; i < crcInput.length; i += 1) {
    c = CRC_TABLE[(c ^ crcInput[i]!) & 0xff]! ^ (c >>> 8);
  }
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([len, t, data, crc]);
}

function makeSolidPngBase64(width: number, height: number): string {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", deflateSync(raw)),
    makeChunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

function createMockHarness(options: {
  captureRect?: { x: number; y: number; width: number; height: number };
  cardRects?: Array<{ x: number; y: number; width: number; height: number }>;
  screenshotData?: (clip?: { width: number; height: number }) => string;
  openDirPath?: string;
}) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn);
    }),
  };

  let attached = false;
  const sendCommand = vi.fn(
    async (method: string, params?: Record<string, unknown>) => {
      if (method === "Page.captureScreenshot") {
        const clip = params?.clip as { width: number; height: number } | undefined;
        return {
          data: options.screenshotData
            ? options.screenshotData(clip)
            : ONE_BY_ONE_PNG_BASE64,
        };
      }
      return {};
    },
  );
  const dbg = {
    isAttached: vi.fn(() => attached),
    attach: vi.fn(() => {
      attached = true;
    }),
    detach: vi.fn(() => {
      attached = false;
    }),
    sendCommand,
  };

  class MockBrowserWindow {
    destroyed = false;
    webContents = {
      debugger: dbg,
      executeJavaScript: vi.fn(async (script: string) => {
        if (script.includes(".export-capture-root")) {
          return (
            options.captureRect ?? { x: 0, y: 0, width: 680, height: 1000 }
          );
        }
        if (script.includes(".export-card")) {
          return options.cardRects ?? [];
        }
        return undefined;
      }),
    };
    loadFile = vi.fn(async () => {});
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.destroyed = true;
    };
  }

  class MockClipboardItem {
    items: Record<string, Blob | string>;
    constructor(items: Record<string, Blob | string>) {
      this.items = items;
    }
  }

  const clipboard = {
    write: vi.fn(async () => {}),
  };

  const dialog = {
    showOpenDialog: vi.fn(async () => ({
      canceled: false,
      filePaths: options.openDirPath ? [options.openDirPath] : [],
    })),
    showSaveDialog: vi.fn(async () => ({
      canceled: false,
      filePath: "",
    })),
  };

  registerExportIpcHandlers({
    ipcMain,
    BrowserWindow: MockBrowserWindow,
    dialog,
    clipboard,
    ClipboardItem: MockClipboardItem,
    nativeImage: undefined,
    shell: { showItemInFolder: vi.fn() },
    getMainWindow: () => null,
    getWorkspaceRoot: async () => "",
    getLocalWorkspaceDir: async () => "",
  });

  return { handlers, dbg, sendCommand, clipboard, MockClipboardItem };
}

describe("export IPC handlers (Electron 45 clipboard & CDP)", () => {
  it("writes long-image PNG via clipboard.write + ClipboardItem with clip.scale = 1", async () => {
    const { handlers, sendCommand, clipboard, MockClipboardItem } =
      createMockHarness({
        captureRect: { x: 0, y: 0, width: 680, height: 1000 },
      });

    const renderLongImage = handlers.get("export:renderLongImage");
    expect(renderLongImage).toBeDefined();

    const result = (await renderLongImage!(
      {},
      {
        html: "<!DOCTYPE html><html><body><div class='export-capture-root'>Hi</div></body></html>",
        width: 680,
        scale: 2,
        mode: "clipboard",
      },
    )) as { ok: boolean; width: number; height: number; byteLength: number };

    expect(result).toMatchObject({
      ok: true,
      width: 1360,
      height: 2000,
    });
    expect(result.byteLength).toBeGreaterThan(0);

    const metricsCalls = sendCommand.mock.calls.filter(
      (c) => c[0] === "Emulation.setDeviceMetricsOverride",
    );
    expect(metricsCalls.length).toBeGreaterThanOrEqual(1);
    for (const call of metricsCalls) {
      expect(call[1]).toMatchObject({ deviceScaleFactor: 2, mobile: false });
    }

    const shotCalls = sendCommand.mock.calls.filter(
      (c) => c[0] === "Page.captureScreenshot",
    );
    expect(shotCalls).toHaveLength(1);
    expect(shotCalls[0]![1]).toMatchObject({
      clip: { x: 0, y: 0, width: 680, height: 1000, scale: 1 },
    });

    expect(clipboard.write).toHaveBeenCalledTimes(1);
    const writtenArg = (
      clipboard.write.mock.calls[0] as unknown as [
        Array<InstanceType<typeof MockClipboardItem>>,
      ]
    )[0];
    expect(writtenArg).toHaveLength(1);
    expect(writtenArg[0]).toBeInstanceOf(MockClipboardItem);
    const pngBlob = writtenArg[0]!.items["image/png"];
    expect(pngBlob).toBeInstanceOf(Blob);
    expect((pngBlob as Blob).type).toBe("image/png");
    expect((pngBlob as Blob).size).toBe(result.byteLength);
  });

  it("tiles tall long-image captures at 4000 CSS px slices with clip.scale = 1 and stitches them", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-tile-"));
    try {
      const targetPath = path.join(tmpDir, "tall.png");
      const { handlers, sendCommand } = createMockHarness({
        captureRect: { x: 0, y: 0, width: 10, height: 9500 },
        screenshotData: (clip) =>
          makeSolidPngBase64(clip?.width ?? 10, clip?.height ?? 10),
      });

      // Re-register with save path
      const savedHandlers = new Map<string, (...args: unknown[]) => unknown>();
      let attached = false;
      const sendCmd = vi.fn(
        async (method: string, params?: Record<string, unknown>) => {
          if (method === "Page.captureScreenshot") {
            const clip = params?.clip as { width: number; height: number };
            return { data: makeSolidPngBase64(clip.width, clip.height) };
          }
          return {};
        },
      );
      class Win {
        destroyed = false;
        webContents = {
          debugger: {
            isAttached: () => attached,
            attach: () => {
              attached = true;
            },
            detach: () => {
              attached = false;
            },
            sendCommand: sendCmd,
          },
          executeJavaScript: vi.fn(async (script: string) =>
            script.includes(".export-capture-root")
              ? { x: 0, y: 0, width: 10, height: 9500 }
              : undefined,
          ),
        };
        loadFile = vi.fn(async () => {});
        isDestroyed = () => this.destroyed;
        destroy = () => {
          this.destroyed = true;
        };
      }
      registerExportIpcHandlers({
        ipcMain: {
          handle: (ch: string, fn: (...args: unknown[]) => unknown) => {
            savedHandlers.set(ch, fn);
          },
        },
        BrowserWindow: Win,
        dialog: {
          showSaveDialog: async () => ({ canceled: false, filePath: targetPath }),
        },
        clipboard: { write: async () => {} },
        ClipboardItem: class {},
        nativeImage: undefined,
        shell: { showItemInFolder: vi.fn() },
        getMainWindow: () => null,
        getWorkspaceRoot: async () => "",
        getLocalWorkspaceDir: async () => "",
      });

      void handlers;
      void sendCommand;

      const renderLongImage = savedHandlers.get("export:renderLongImage")!;
      await renderLongImage(
        {},
        {
          html: "<!DOCTYPE html><html><body><div class='export-capture-root'>Tall</div></body></html>",
          width: 320,
          scale: 2,
          mode: "save",
          defaultFilename: "tall.png",
        },
      );

      const shotCalls = sendCmd.mock.calls.filter(
        (c) => c[0] === "Page.captureScreenshot",
      );
      expect(shotCalls).toHaveLength(3);
      expect(shotCalls.map((c) => c[1]?.clip)).toEqual([
        { x: 0, y: 0, width: 10, height: 4000, scale: 1 },
        { x: 0, y: 4000, width: 10, height: 4000, scale: 1 },
        { x: 0, y: 8000, width: 10, height: 1500, scale: 1 },
      ]);

      const stitched = await readFile(targetPath);
      expect(stitched.readUInt32BE(16)).toBe(10);
      expect(stitched.readUInt32BE(20)).toBe(9500);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("captures social cards using single-card viewport height and clip.scale = 1", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "blog-studio-cards-"));
    try {
      const cardRects = [
        { x: 0, y: 0, width: 540, height: 720 },
        { x: 0, y: 720, width: 540, height: 720 },
        { x: 0, y: 1440, width: 540, height: 720 },
      ];
      const { handlers, sendCommand } = createMockHarness({
        cardRects,
        openDirPath: tmpDir,
      });

      const renderCards = handlers.get("export:renderCards")!;
      const res = (await renderCards(
        {},
        {
          html: "<!DOCTYPE html><html><body></body></html>",
          baseName: "deck",
          cardWidth: 540,
          scale: 2,
        },
      )) as { ok: boolean; count: number; filePaths: string[] };

      expect(res.ok).toBe(true);
      expect(res.count).toBe(3);

      const metricsCalls = sendCommand.mock.calls.filter(
        (c) => c[0] === "Emulation.setDeviceMetricsOverride",
      );
      const finalMetrics = metricsCalls[metricsCalls.length - 1]![1] as {
        width: number;
        height: number;
        deviceScaleFactor: number;
      };
      expect(finalMetrics).toMatchObject({
        width: 540,
        height: 720,
        deviceScaleFactor: 2,
      });

      const shotCalls = sendCommand.mock.calls.filter(
        (c) => c[0] === "Page.captureScreenshot",
      );
      expect(shotCalls).toHaveLength(3);
      expect(shotCalls.map((c) => c[1]?.clip)).toEqual([
        { x: 0, y: 0, width: 540, height: 720, scale: 1 },
        { x: 0, y: 720, width: 540, height: 720, scale: 1 },
        { x: 0, y: 1440, width: 540, height: 720, scale: 1 },
      ]);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

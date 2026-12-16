import { createHash, randomUUID } from "node:crypto";
import { BrowserWindow, session } from "electron";
import { normalizeWechatSiteUrl } from "@mxr612/blog-cli/site-utils";
import { parseMpCommonDataFromHtml } from "@mxr612/blog-cli/wechat-web";

const MP_LOGIN_URL = "https://mp.weixin.qq.com/";

/**
 * Open a dedicated Electron BrowserWindow for QR-code login to `mp.weixin.qq.com`.
 * Captures the authenticated session `token`, cookies, and account profile automatically.
 * @param {{
 *   parentWindow?: BrowserWindow | null,
 *   existingPartition?: string | null,
 * }} [options]
 * @returns {Promise<{
 *   ok: true,
 *   siteUrl: string,
 *   token: string,
 *   cookie: string,
 *   accountId: string,
 *   accountName: string,
 *   avatarUrl: string,
 *   partition: string,
 * } | { ok: false, cancelled: true }>}
 */
export async function openWechatWebLoginWindow({
  parentWindow = null,
  existingPartition = null,
} = {}) {
  const partition =
    typeof existingPartition === "string" && existingPartition.trim()
      ? existingPartition.trim()
      : `persist:wechat-mp-${randomUUID().slice(0, 8)}`;

  const win = new BrowserWindow({
    width: 980,
    height: 740,
    title: "扫码登录微信公众号",
    parent:
      parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
    modal: false,
    autoHideMenuBar: true,
    webPreferences: {
      partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    let capturing = false;

    const cleanupAndResolve = (/** @type {any} */ value) => {
      if (settled) return;
      settled = true;
      if (!win.isDestroyed()) {
        win.destroy();
      }
      resolve(value);
    };

    const cleanupAndReject = (/** @type {unknown} */ err) => {
      if (settled) return;
      settled = true;
      if (!win.isDestroyed()) {
        win.destroy();
      }
      reject(err);
    };

    const tryCaptureFromUrl = async (/** @type {string} */ rawUrl) => {
      if (settled || capturing) return;
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        return;
      }
      if (parsed.hostname !== "mp.weixin.qq.com") return;
      const token = parsed.searchParams.get("token")?.trim() ?? "";
      if (!/^\d+$/.test(token)) return;
      if (!parsed.pathname.startsWith("/cgi-bin/")) return;

      capturing = true;
      try {
        const cookies = await win.webContents.session.cookies.get({
          url: MP_LOGIN_URL,
        });
        const cookieHeader = cookies
          .map((c) => `${c.name}=${c.value}`)
          .join("; ");
        if (!cookieHeader) {
          capturing = false;
          return;
        }

        let profile = {
          userName: "",
          nickName: "",
          uin: "",
          headImg: "",
        };
        try {
          const domProfile = await win.webContents.executeJavaScript(`(() => {
            try {
              const cd = (window.wx && window.wx.commonData && window.wx.commonData.data) || {};
              return {
                userName: String(cd.user_name || ""),
                nickName: String(cd.nick_name || ""),
                uin: String(cd.uin || ""),
                headImg: String(cd.head_img || ""),
              };
            } catch {
              return { userName: "", nickName: "", uin: "", headImg: "" };
            }
          })()`);
          if (domProfile && typeof domProfile === "object") {
            profile = {
              userName: String(domProfile.userName ?? "").trim(),
              nickName: String(domProfile.nickName ?? "").trim(),
              uin: String(domProfile.uin ?? "").trim(),
              headImg: String(domProfile.headImg ?? "").trim(),
            };
          }
        } catch {
          // Fall back to /cgi-bin/home HTML parsing below
        }

        if (!profile.userName || !profile.nickName) {
          try {
            const homeRes = await fetch(
              `https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=${encodeURIComponent(token)}`,
              {
                headers: {
                  Cookie: cookieHeader,
                  Referer: MP_LOGIN_URL,
                },
                signal: AbortSignal.timeout(10000),
              },
            );
            if (homeRes.ok) {
              const homeHtml = await homeRes.text();
              const parsedHome = parseMpCommonDataFromHtml(homeHtml);
              profile.userName = profile.userName || parsedHome.userName;
              profile.nickName = profile.nickName || parsedHome.nickName;
              profile.uin = profile.uin || parsedHome.uin;
              profile.headImg = profile.headImg || parsedHome.headImg;
            }
          } catch {
            // Keep partial profile if /cgi-bin/home fallback fails
          }
        }

        const rawId =
          profile.userName ||
          (profile.uin ? `mp-${profile.uin}` : "") ||
          `mp-${createHash("sha256")
            .update(profile.nickName || token)
            .digest("hex")
            .slice(0, 12)}`;
        const siteUrl = normalizeWechatSiteUrl(rawId);
        const accountId = siteUrl.slice("wechat://".length);

        cleanupAndResolve({
          ok: true,
          siteUrl,
          token,
          cookie: cookieHeader,
          accountId,
          accountName: profile.nickName || accountId,
          avatarUrl: profile.headImg || "",
          partition,
        });
      } catch (err) {
        capturing = false;
        cleanupAndReject(err);
      }
    };

    win.webContents.on("did-navigate", (_event, url) => {
      void tryCaptureFromUrl(url);
    });
    win.webContents.on("did-navigate-in-page", (_event, url) => {
      void tryCaptureFromUrl(url);
    });
    win.webContents.on("did-finish-load", () => {
      void tryCaptureFromUrl(win.webContents.getURL());
    });
    win.on("closed", () => {
      cleanupAndResolve({ ok: false, cancelled: true });
    });

    win.loadURL(MP_LOGIN_URL).catch((err) => {
      cleanupAndReject(err);
    });
  });
}

/**
 * Clear persisted cookies/storage for a WeChat Web login partition.
 * @param {string | null | undefined} partition
 */
export async function clearWechatWebSession(partition) {
  if (typeof partition !== "string" || !partition.trim()) return;
  try {
    await session.fromPartition(partition.trim()).clearStorageData();
  } catch {
    // Ignore cleanup errors on shutdown or missing partition
  }
}

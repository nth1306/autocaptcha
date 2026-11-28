const OFFSCREEN_URL = "offscreen.html";
const DEFAULTS = { enabled: true, charset: "alnum", letterCase: "keep", disabledSites: [], siteCase: {} };
const UPPERCASE_SITES = /(^|\.)gdt\.gov\.vn$/i;
const MIXED_CASE_SITES = /^(tracuunnt|dichvucong)\.gdt\.gov\.vn$/i;

let creatingOffscreen = null;

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.sync.get(DEFAULTS);
  await chrome.storage.sync.set(cur);
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.all(
    tabs.map((t) =>
      chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js"] }).catch(() => {})
    )
  );
});

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
  });
  if (contexts.length > 0) return;

  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ["WORKERS"],
        justification: "Run local ONNX OCR model for captcha recognition"
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

async function fetchAsDataUrl(url) {
  const res = await fetch(url, { credentials: "include", cache: "no-store" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const blob = await res.blob();
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  }
  return "data:" + (blob.type || "image/png") + ";base64," + btoa(bin);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === "offscreen") return;

  if (msg.type === "OCR") {
    (async () => {
      const settings = await chrome.storage.sync.get(DEFAULTS);
      if (!settings.enabled) return { ok: false, error: "Extension đang tắt" };

      let host = "";
      try {
        host = new URL((sender.tab && sender.tab.url) || sender.url || "").hostname;
      } catch {}

      let dataUrl = msg.dataUrl;
      if (!dataUrl && msg.url) {
        dataUrl = await fetchAsDataUrl(msg.url);
      }
      if (!dataUrl) throw new Error("Không có dữ liệu ảnh");

      await ensureOffscreen();
      const res = await chrome.runtime.sendMessage({
        target: "offscreen",
        type: "OCR",
        dataUrl,
        charset: settings.charset || "alnum"
      });

      if (!res || !res.ok) {
        throw new Error((res && res.error) || "OCR failed");
      }

      let text = res.text || "";
      let mode = (settings.siteCase && settings.siteCase[host]) || settings.letterCase;
      if (mode === "keep" && UPPERCASE_SITES.test(host) && !MIXED_CASE_SITES.test(host)) {
        mode = "upper";
      }
      if (mode === "upper") text = text.toUpperCase();
      else if (mode === "lower") text = text.toLowerCase();

      const { count = 0 } = await chrome.storage.local.get("count");
      await chrome.storage.local.set({
        count: count + 1,
        last: { text, at: Date.now(), ms: res.ms, host },
        lastError: ""
      });

      return { ok: true, text };
    })()
      .then(sendResponse)
      .catch(async (e) => {
        const msgErr = String(e?.message || e);
        await chrome.storage.local.set({ lastError: msgErr }).catch(() => {});
        sendResponse({ ok: false, error: msgErr });
      });
    return true;
  }
});

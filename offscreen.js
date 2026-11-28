let sessionPromise = null;
let charset = null;
const allowedCache = {};

const LOGITS_OUTPUT = "387";
const CHARSETS = {
  alnum: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
  digits: "0123456789",
  letters: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
};

function loadModel() {
  if (!sessionPromise) {
    const wasmUrl = chrome.runtime.getURL("lib/ort-wasm-simd.wasm");
    ort.env.wasm.wasmPaths = {
      "ort-wasm.wasm": wasmUrl,
      "ort-wasm-simd.wasm": wasmUrl,
      "ort-wasm-threaded.wasm": wasmUrl,
      "ort-wasm-simd-threaded.wasm": wasmUrl
    };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;

    sessionPromise = (async () => {
      const [modelBuf, cs] = await Promise.all([
        fetch(chrome.runtime.getURL("models/ddddocr_old.onnx")).then((r) => r.arrayBuffer()),
        fetch(chrome.runtime.getURL("models/charset.json")).then((r) => r.json())
      ]);
      charset = cs;
      return ort.InferenceSession.create(modelBuf, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all"
      });
    })().catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

function getAllowedIndices(mode) {
  const chars = CHARSETS[mode];
  if (!chars || !charset) return null;
  if (allowedCache[mode]) return allowedCache[mode];
  const want = new Set(chars);
  const idx = [0];
  for (let i = 1; i < charset.length; i++) {
    if (want.has(charset[i])) idx.push(i);
  }
  return (allowedCache[mode] = Int32Array.from(idx));
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Không mở được ảnh captcha"));
    img.src = dataUrl;
  });
}

// Làm sạch SVG captcha (ví dụ hoadondientu): giữ các path có tô màu (chữ), bỏ nét nhiễu không tô.
function cleanSvgDataUrl(dataUrl) {
  try {
    const match = dataUrl.match(/^data:image\/svg\+xml(;[^,]*)?,(.*)$/s);
    if (!match) return dataUrl;
    const raw = /;base64/i.test(match[1] || "")
      ? new TextDecoder().decode(Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0)))
      : decodeURIComponent(match[2]);
    const doc = new DOMParser().parseFromString(raw, "image/svg+xml");
    const svg = doc.documentElement;
    if (!svg || svg.nodeName.toLowerCase() !== "svg") return dataUrl;

    const isFilled = (el) => {
      const fill = (el.getAttribute("fill") || "").trim().toLowerCase();
      return fill !== "" && fill !== "none" && fill !== "transparent";
    };
    const shapes = Array.from(svg.querySelectorAll("path, line, polyline"));
    const filled = shapes.filter((el) => el.nodeName.toLowerCase() === "path" && isFilled(el));
    const noise = shapes.filter((el) => !isFilled(el));
    if (filled.length < 3 || noise.length === 0) return dataUrl;

    noise.forEach((el) => el.remove());
    filled.forEach((el) => el.setAttribute("fill", "#000"));
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  } catch {
    return dataUrl;
  }
}

async function runOcr(dataUrl, mode = "alnum") {
  const t0 = performance.now();
  const session = await loadModel();
  const img = await loadImage(cleanSvgDataUrl(dataUrl));

  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) throw new Error("Ảnh captcha rỗng");

  const targetH = 64;
  const targetW = Math.max(1, Math.floor(w0 * (targetH / h0)));

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, targetW, targetH);

  const rgba = ctx.getImageData(0, 0, targetW, targetH).data;
  const input = new Float32Array(targetW * targetH);
  for (let i = 0, j = 0; j < input.length; i += 4, j++) {
    const gray = (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000;
    input[j] = (gray / 255 - 0.5) / 0.5;
  }

  const tensor = new ort.Tensor("float32", input, [1, 1, targetH, targetW]);
  const outName = session.outputNames.includes(LOGITS_OUTPUT) ? LOGITS_OUTPUT : session.outputNames[0];
  const results = await session.run({ [session.inputNames[0]]: tensor }, [outName]);
  const logits = results[outName];

  const [seqLen, , numClasses] = logits.dims;
  const values = logits.data;
  const allowed = getAllowedIndices(mode);

  let text = "";
  let prev = 0;
  for (let t = 0; t < seqLen; t++) {
    const base = t * numClasses;
    let best = 0;
    let bestVal = -Infinity;
    if (allowed) {
      for (let k = 0; k < allowed.length; k++) {
        const c = allowed[k];
        if (values[base + c] > bestVal) {
          bestVal = values[base + c];
          best = c;
        }
      }
    } else {
      for (let c = 0; c < numClasses; c++) {
        if (values[base + c] > bestVal) {
          bestVal = values[base + c];
          best = c;
        }
      }
    }
    if (best !== 0 && best !== prev) {
      text += charset[best] || "";
    }
    prev = best;
  }

  return { text, ms: Math.round(performance.now() - t0) };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "offscreen" || msg.type !== "OCR") return;
  runOcr(msg.dataUrl, msg.charset || "alnum")
    .then((res) => sendResponse({ ok: true, ...res }))
    .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true;
});

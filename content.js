(() => {
  const prev = window.__hobuuCaptchaClient;
  if (prev && prev.alive()) return;
  if (prev) {
    try { prev.stop(); } catch {}
  }

  const self = {
    alive: () => Boolean(chrome.runtime && chrome.runtime.id),
    stop: () => {}
  };
  window.__hobuuCaptchaClient = self;

  const STRONG_INPUT_RE = /captch|capcha|cvalue|kaptcha|checkcode|validatecode|validcode|vcode|imgcode|imagecode|securitycode|seccode|yzm|verifycode|verify_code|authcode/i;
  const WEAK_INPUT_RE = /verif|xac.?nhan|xác.?nhận|xac.?thuc|xác.?thực|kiem.?tra|kiểm.?tra|bao.?mat|bảo.?mật|security.?code|ma.?xn|mã.?xn/i;
  const EXCLUDE_INPUT_RE = /user|login|pass|mst|tax|phone|email|search|tim.?kiem|tìm.?kiếm|otp|sms|zip|postal/i;
  const IMG_HINT_RE = /captcha|capcha|kaptcha|cvalue|verif|imagecode|imgcode|checkcode|validatecode|validcode|securitycode|seccode|jcaptcha|servlet|random|getcode|vcode|yzm|authcode/i;
  const TRUSTED_HOST = /(^|\.)(gdt\.gov\.vn|baohiemxahoi\.gov\.vn|dichvucong\.gov\.vn)$/i.test(location.hostname);

  const inputState = new WeakMap();
  const boundImages = new WeakSet();
  let enabled = true;
  let timer = null;

  chrome.storage.sync.get({ enabled: true, disabledSites: [] }, (s) => {
    enabled = s.enabled !== false && !(s.disabledSites || []).includes(location.hostname);
    if (enabled) schedule();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && (changes.enabled || changes.disabledSites)) {
      chrome.storage.sync.get({ enabled: true, disabledSites: [] }, (s) => {
        enabled = s.enabled !== false && !(s.disabledSites || []).includes(location.hostname);
        if (enabled) schedule();
      });
    }
  });

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
  }

  function getAttrText(el) {
    return [
      el.id,
      el.name,
      el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className,
      el.getAttribute("placeholder"),
      el.getAttribute("aria-label"),
      el.getAttribute("formcontrolname"),
      el.getAttribute("alt"),
      el.getAttribute("title"),
      el.getAttribute("ng-model"),
      el.getAttribute("data-testid")
    ]
      .filter(Boolean)
      .join(" ");
  }

  function getLabelText(input) {
    let text = "";
    if (input.id) {
      const lb = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
      if (lb) text += " " + lb.textContent;
    }
    const wrap = input.closest("label");
    if (wrap) text += " " + wrap.textContent;
    if (!text.trim()) {
      let node = input;
      for (let i = 0; i < 3 && node && !text.trim(); i++) {
        let sib = node.previousElementSibling;
        while (sib && !text.trim()) {
          if (sib.matches("label") && sib.textContent.trim().length <= 40) {
            text += " " + sib.textContent;
          }
          sib = sib.previousElementSibling;
        }
        node = node.parentElement;
      }
    }
    return text;
  }

  function classifyInput(el) {
    if (el.disabled || el.readOnly) return null;
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (!["text", "tel", "search", "number", ""].includes(type)) return null;
    if (el.getAttribute("autocomplete") === "one-time-code") return null;

    const attrs = getAttrText(el);
    if (STRONG_INPUT_RE.test(attrs)) return "strong";
    if (EXCLUDE_INPUT_RE.test(attrs)) return null;

    const label = getLabelText(el);
    if (STRONG_INPUT_RE.test(label)) return "strong";
    if (WEAK_INPUT_RE.test(attrs) || WEAK_INPUT_RE.test(label)) return "weak";
    return null;
  }

  function getBgImageUrl(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === "img" || tag === "canvas" || tag === "svg") return "";
    let bg = "";
    try {
      bg = getComputedStyle(el).backgroundImage || "";
    } catch {
      return "";
    }
    const match = bg.match(/^url\(["']?(.*?)["']?\)$/);
    if (!match || !match[1]) return "";
    try {
      return new URL(match[1], location.href).href;
    } catch {
      return "";
    }
  }

  function isCaptchaSize(el) {
    const r = el.getBoundingClientRect();
    return r.width >= 40 && r.width <= 450 && r.height >= 15 && r.height <= 160;
  }

  function isImageCandidate(el) {
    if (!isVisible(el) || !isCaptchaSize(el)) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === "img" || tag === "canvas" || tag === "svg") return true;
    const url = getBgImageUrl(el);
    return Boolean(url) && (IMG_HINT_RE.test(url) || IMG_HINT_RE.test(getAttrText(el)));
  }

  function scoreImage(el) {
    let score = 0;
    const src = el.tagName.toLowerCase() === "img" ? el.getAttribute("src") || "" : getBgImageUrl(el);
    if (IMG_HINT_RE.test(getAttrText(el))) score += 3;
    if (src && !src.startsWith("data:") && IMG_HINT_RE.test(src)) score += 3;
    if (src.startsWith("data:image/")) score += 1;
    return score;
  }

  function findImageForInput(input) {
    const ir = input.getBoundingClientRect();
    let node = input.parentElement;
    for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
      if (node === document.body || node === document.documentElement) break;
      let cands = Array.from(
        node.querySelectorAll("img, canvas, svg, div, span, a, i, button, label")
      ).filter(isImageCandidate);
      if (depth >= 5) cands = cands.filter((c) => scoreImage(c) > 0);
      if (!cands.length) continue;

      cands.sort((a, b) => {
        const diff = scoreImage(b) - scoreImage(a);
        if (diff !== 0) return diff;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return Math.hypot(ra.x - ir.x, ra.y - ir.y) - Math.hypot(rb.x - ir.x, rb.y - ir.y);
      });
      return cands[0];
    }
    return null;
  }

  function getSignature(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === "img") return "img:" + (el.currentSrc || el.src || "");
    if (tag === "svg") {
      const h = el.innerHTML;
      return "svg:" + h.length + ":" + h.slice(0, 150) + h.slice(-150);
    }
    if (tag === "canvas") {
      try {
        const d = el.toDataURL();
        return "cv:" + d.length + ":" + d.slice(-150);
      } catch {
        return "cv:?";
      }
    }
    return "bg:" + getBgImageUrl(el);
  }

  async function extractImagePayload(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === "svg") {
      const svg = el.cloneNode(true);
      if (!svg.getAttribute("xmlns")) svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      const r = el.getBoundingClientRect();
      if (!svg.getAttribute("width")) svg.setAttribute("width", String(Math.round(r.width)));
      if (!svg.getAttribute("height")) svg.setAttribute("height", String(Math.round(r.height)));
      const xml = new XMLSerializer().serializeToString(svg);
      return { dataUrl: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml) };
    }
    if (tag === "canvas") {
      return { dataUrl: el.toDataURL("image/png") };
    }
    if (tag !== "img") {
      const url = getBgImageUrl(el);
      if (!url) throw new Error("Không lấy được ảnh nền captcha");
      if (url.startsWith("data:")) return { dataUrl: url };
      let img = Array.from(document.images).find(
        (i) => i.complete && i.naturalWidth && (i.currentSrc || i.src) === url
      );
      if (!img) {
        img = new Image();
        img.src = url;
        await new Promise((resolve) => {
          img.onload = resolve;
          img.onerror = resolve;
          setTimeout(resolve, 3000);
        });
      }
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d").drawImage(img, 0, 0);
        return { dataUrl: c.toDataURL("image/png") };
      } catch {
        return { url };
      }
    }

    const src = el.currentSrc || el.src || "";
    if (src.startsWith("data:")) return { dataUrl: src };
    if (!el.complete || !el.naturalWidth) {
      await new Promise((resolve) => {
        el.addEventListener("load", resolve, { once: true });
        setTimeout(resolve, 3000);
      });
    }
    if (!el.naturalWidth) throw new Error("Ảnh captcha chưa tải xong");
    try {
      const c = document.createElement("canvas");
      c.width = el.naturalWidth;
      c.height = el.naturalHeight;
      c.getContext("2d").drawImage(el, 0, 0);
      return { dataUrl: c.toDataURL("image/png") };
    } catch {
      return { url: src };
    }
  }

  function setInputValue(input, value) {
    const proto = Object.getPrototypeOf(input);
    const desc =
      Object.getOwnPropertyDescriptor(proto, "value") ||
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    desc.set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function flashOutline(input, ok) {
    const prevOutline = input.style.outline;
    input.style.outline = ok ? "2px solid #16a34a" : "2px solid #dc2626";
    setTimeout(() => {
      input.style.outline = prevOutline;
    }, 1000);
  }

  async function solvePair(input, img, force) {
    if (!self.alive()) return self.stop();
    const st = inputState.get(input) || {};
    inputState.set(input, st);

    const sig = getSignature(img);
    if (st.busy) {
      st.pending = true;
      return;
    }
    if (!force && st.sig === sig) return;
    if (!force && input.value && input.value !== input.dataset.hobuuCaptchaFilled) return;

    st.busy = true;
    st.pending = false;
    try {
      const payload = await extractImagePayload(img);
      const res = await chrome.runtime.sendMessage({ type: "OCR", ...payload });
      st.sig = getSignature(img) === sig ? sig : null;

      if (res && res.ok && res.text) {
        let text = res.text;
        try {
          const tt = getComputedStyle(input).textTransform;
          if (tt === "uppercase") text = text.toUpperCase();
          else if (tt === "lowercase") text = text.toLowerCase();
        } catch {}
        if (st.sig) {
          input.dataset.hobuuCaptchaFilled = text;
          setInputValue(input, text);
          flashOutline(input, true);
        }
      } else {
        flashOutline(input, false);
        if (res && res.error) console.warn("[HobuuCaptcha]", res.error);
      }
    } catch (e) {
      console.warn("[HobuuCaptcha]", e);
    } finally {
      st.busy = false;
    }

    if (!st.sig || st.pending) {
      st.pending = false;
      schedule();
    }
  }

  function bindImageRefresh(input, img) {
    if (boundImages.has(img)) return;
    boundImages.add(img);
    if (img.tagName.toLowerCase() === "img") {
      img.addEventListener("load", () => solvePair(input, img, false));
    }
  }

  function scan(force = false) {
    if (!enabled && !force) return 0;
    let found = 0;
    for (const input of document.querySelectorAll("input")) {
      const kind = classifyInput(input);
      if (!kind || !isVisible(input)) continue;
      const img = findImageForInput(input);
      if (!img) continue;
      if (kind === "weak" && !TRUSTED_HOST && !force && scoreImage(img) < 1) continue;

      found++;
      bindImageRefresh(input, img);
      if (force) inputState.delete(input);
      solvePair(input, img, force);
    }
    return found;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => scan(false), 300);
  }

  const observer = new MutationObserver(() => {
    if (!self.alive()) return self.stop();
    if (enabled) schedule();
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "style", "class"]
  });

  self.stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    enabled = false;
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "SCAN_NOW") {
      sendResponse({ ok: true, found: scan(true) });
    }
  });
})();

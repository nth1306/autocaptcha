const enabledEl = document.getElementById("enabled");
const enabledLabelEl = document.getElementById("enabledLabel");
const siteRowEl = document.getElementById("siteRow");
const siteHostEl = document.getElementById("siteHost");
const siteEnabledEl = document.getElementById("siteEnabled");
const siteCaseRowEl = document.getElementById("siteCaseRow");
const siteCaseEl = document.getElementById("siteCase");
const statusBoxEl = document.getElementById("statusBox");
const lastInfoEl = document.getElementById("lastInfo");
const countInfoEl = document.getElementById("countInfo");
const scanNowBtn = document.getElementById("scanNow");

let currentHost = "";

function setSegmentedActive(groupId, value) {
  const btns = document.querySelectorAll(`#${groupId} button`);
  btns.forEach((b) => b.classList.toggle("active", b.dataset.val === value));
}

function bindSegmented(groupId, key) {
  document.querySelectorAll(`#${groupId} button`).forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.val;
      setSegmentedActive(groupId, val);
      chrome.storage.sync.set({ [key]: val });
    });
  });
}

async function refreshStatus() {
  const { last, lastError, count = 0 } = await chrome.storage.local.get(["last", "lastError", "count"]);
  if (lastError) {
    statusBoxEl.classList.add("err");
    lastInfoEl.textContent = `Lỗi: ${lastError}`;
  } else {
    statusBoxEl.classList.remove("err");
    if (last && last.text) {
      lastInfoEl.innerHTML = `Gần nhất: <strong>${last.text}</strong> (${last.ms}ms)`;
    } else {
      lastInfoEl.textContent = "Chưa đọc captcha nào.";
    }
  }
  countInfoEl.textContent = count > 0 ? `${count} lượt` : "";
}

async function load() {
  const settings = await chrome.storage.sync.get({
    enabled: true,
    charset: "alnum",
    letterCase: "keep",
    disabledSites: [],
    siteCase: {}
  });

  enabledEl.checked = settings.enabled;
  enabledLabelEl.textContent = settings.enabled ? "Đang bật" : "Đang tắt";
  setSegmentedActive("charsetGroup", settings.charset);
  setSegmentedActive("caseGroup", settings.letterCase);

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url && /^https?:/i.test(tab.url)) {
    try {
      currentHost = new URL(tab.url).hostname;
      siteHostEl.textContent = currentHost;
      siteEnabledEl.checked = !settings.disabledSites.includes(currentHost);
      siteCaseEl.value = settings.siteCase[currentHost] || "";
      siteRowEl.style.display = "flex";
      siteCaseRowEl.style.display = "flex";
    } catch {}
  }

  await refreshStatus();
}

enabledEl.addEventListener("change", () => {
  const on = enabledEl.checked;
  enabledLabelEl.textContent = on ? "Đang bật" : "Đang tắt";
  chrome.storage.sync.set({ enabled: on });
});

siteEnabledEl.addEventListener("change", async () => {
  if (!currentHost) return;
  const { disabledSites = [] } = await chrome.storage.sync.get("disabledSites");
  const next = siteEnabledEl.checked
    ? disabledSites.filter((h) => h !== currentHost)
    : Array.from(new Set([...disabledSites, currentHost]));
  await chrome.storage.sync.set({ disabledSites: next });
});

siteCaseEl.addEventListener("change", async () => {
  if (!currentHost) return;
  const { siteCase = {} } = await chrome.storage.sync.get("siteCase");
  if (siteCaseEl.value) siteCase[currentHost] = siteCaseEl.value;
  else delete siteCase[currentHost];
  await chrome.storage.sync.set({ siteCase });
});

bindSegmented("charsetGroup", "charset");
bindSegmented("caseGroup", "letterCase");

scanNowBtn.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  scanNowBtn.textContent = "Đang đọc...";
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "SCAN_NOW" });
  } catch {
    await chrome.scripting
      .executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] })
      .catch(() => {});
    await chrome.tabs.sendMessage(tab.id, { type: "SCAN_NOW" }).catch(() => {});
  }
  setTimeout(async () => {
    await refreshStatus();
    scanNowBtn.textContent = "↻ Đọc lại captcha trên trang này";
  }, 700);
});

load();

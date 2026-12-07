const pathMatch = window.location.pathname.match(/^\/desk\/([^/]+)/);
const shopId = pathMatch ? decodeURIComponent(pathMatch[1]) : "default";
const pinStorageKey = `xerosmart_pin_${shopId}`;
let shopPin = sessionStorage.getItem(pinStorageKey) || "";
let activeEventSource = null;

let jobs = [];
let config = {};
let scanUrl = "";
let qrDataUrl = "";
let soundEnabled = true;

const jobsListEl = document.getElementById("jobsList");
const sseStatusEl = document.getElementById("sseStatus");
const printSurface = document.getElementById("printSurface");
const settingsForm = document.getElementById("settingsForm");

function playDing() {
  if (!soundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // Ignore autoplay restriction before first user click
  }
}

document.getElementById("soundToggleBtn").addEventListener("click", (e) => {
  soundEnabled = !soundEnabled;
  e.target.textContent = `Sound: ${soundEnabled ? "ON" : "OFF"}`;
});

async function loadQrAndConfig() {
  const cfgRes = await fetch(`/api/config?shopId=${encodeURIComponent(shopId)}`).then((r) => r.json());
  config = cfgRes.config;
  scanUrl = cfgRes.scanUrl;

  const newShopBtn = document.getElementById("newShopBtn");
  if (newShopBtn) newShopBtn.style.display = shopId === "default" ? "inline-flex" : "none";

  const custLink = document.getElementById("openCustomerLink");
  if (custLink) custLink.href = shopId === "default" ? "/scan" : `/s/${encodeURIComponent(shopId)}`;

  const deskBookmarkEl = document.getElementById("deskBookmarkText");
  if (deskBookmarkEl && cfgRes.deskUrl) {
    deskBookmarkEl.textContent = `Desk URL: ${cfgRes.deskUrl}`;
  }
  const qrHelpEl = document.getElementById("qrHelpText");
  if (qrHelpEl) {
    qrHelpEl.textContent = scanUrl.startsWith("https://")
      ? "Scan this QR with any phone camera (works on 4G/5G & Wi-Fi)."
      : "Connect your phone to the same Wi-Fi and scan this QR with your camera.";
  }

  applyConfigToUi();

  const qrRes = await fetch(`/api/qr?shopId=${encodeURIComponent(shopId)}&url=${encodeURIComponent(scanUrl)}`).then((r) => r.json());
  qrDataUrl = qrRes.dataUrl;
  document.getElementById("qrImg").src = qrDataUrl;
  document.getElementById("qrUrlText").textContent = scanUrl;
}

document.getElementById("copyDeskLinkBtn")?.addEventListener("click", async (e) => {
  try {
    await navigator.clipboard.writeText(window.location.href);
    e.target.textContent = "Copied!";
    setTimeout(() => { e.target.textContent = "Copy Desk Link"; }, 1800);
  } catch {
    // ignore
  }
});

function applyConfigToUi() {
  document.getElementById("shopTitle").textContent = config.shopName || "XeroSmart Print Desk";
  const sub = [config.shopPhone, config.tagline].filter(Boolean).join(" · ");
  document.getElementById("shopTagline").textContent = sub;
  document.getElementById("qrShopName").textContent = config.shopName || "XeroSmart Print Desk";
  settingsForm.shopName.value = config.shopName || "";
  settingsForm.shopPhone.value = config.shopPhone || "";
  settingsForm.shopEmail.value = config.shopEmail || "";
  settingsForm.bwPrice.value = config.bwPrice ?? 2;
  settingsForm.colorPrice.value = config.colorPrice ?? 10;
  settingsForm.idCardPrice.value = config.idCardPrice ?? 10;
  settingsForm.passportSheetPrice.value = config.passportSheetPrice ?? 40;
  settingsForm.upiId.value = config.upiId || "";
  settingsForm.autoDeleteAfterPrint.checked = config.autoDeleteAfterPrint !== false;
  settingsForm.enablePassportMode.checked = Boolean(config.enablePassportMode);
}

function renderStats() {
  const queued = jobs.filter((j) => j.status === "queued").length;
  const printed = jobs.filter((j) => j.status === "printed").length;
  const revenue = jobs.reduce((sum, j) => sum + (Number(j.estimatedPrice) || 0), 0);
  document.getElementById("statQueued").textContent = queued;
  document.getElementById("statPrinted").textContent = printed;
  document.getElementById("statRevenue").textContent = `₹${revenue.toFixed(0)}`;
}

function withPinUrl(url) {
  if (!url || !shopPin) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}pin=${encodeURIComponent(shopPin)}`;
}

function pinHeaders(extra = {}) {
  return shopPin ? { ...extra, "x-shop-pin": shopPin } : extra;
}

function renderJobs() {
  renderStats();
  if (!jobs.length) {
    jobsListEl.innerHTML = `<p style="color:var(--muted);">No print jobs yet. Ask a customer to scan the QR code!</p>`;
    return;
  }

  jobsListEl.innerHTML = jobs
    .map((job) => {
      const modeLabel =
        job.mode === "id-card" ? "ID Card A4" : job.mode === "passport" ? "Passport Sheet" : "Document";
      const thumbs = job.wiped
        ? `<span class="badge">Files wiped for customer privacy</span>`
        : job.files
            .map((f) => {
              const fileUrl = withPinUrl(f.url);
              return f.mimetype.startsWith("image/")
                ? `<img class="thumb" src="${fileUrl}" alt="${f.name}" />`
                : `<a class="btn btn-sm" href="${fileUrl}" target="_blank">PDF: ${f.name}</a>`;
            })
            .join("");

      return `
        <div class="job-card ${job.status}">
          <div class="job-header">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="token-pill">${job.id}</span>
              <strong>${escapeHtml(job.customerName)}</strong>
              <span class="badge">${modeLabel}</span>
              <span class="badge ${job.status}">${job.status.toUpperCase()}</span>
            </div>
            <strong>₹${Number(job.estimatedPrice || 0).toFixed(0)}</strong>
          </div>
          <div class="job-meta">
            <span>${job.colorMode === "color" ? "Color" : "B&W"}</span>
            <span>${job.sides === "duplex" ? "Double-sided" : "Single-sided"}</span>
            <span>${job.pages || 1} pg</span>
            <span>${job.copies} cop${job.copies > 1 ? "ies" : "y"}</span>
            <span>${job.files.length} file(s)</span>
            <span>${new Date(job.createdAt).toLocaleTimeString()}</span>
          </div>
          ${job.notes ? `<div style="font-size:13px;color:var(--text);margin-bottom:8px;">Note: ${escapeHtml(job.notes)}</div>` : ""}
          <div class="thumb-row">${thumbs}</div>
          <div class="actions">
            ${
              !job.wiped
                ? `<button class="btn btn-primary btn-sm" onclick="printJob('${job.id}')">Print Preview / Print</button>`
                : ""
            }
            ${
              job.status !== "printed"
                ? `<button class="btn btn-success btn-sm" onclick="markPrinted('${job.id}')">Mark Printed</button>`
                : ""
            }
            <a class="btn btn-sm" target="_blank" href="https://mail.google.com/mail/?view=cm&to=${encodeURIComponent(job.customerEmail || "")}&su=${encodeURIComponent(`${config.shopName || "XeroSmart"} - Print Token ${job.id}`)}&body=${encodeURIComponent(`Hello ${job.customerName},\n\nYour print order ${job.id} (${job.copies} copy, ₹${job.estimatedPrice}) is ready at ${config.shopName || "our shop"}${config.shopPhone ? ` (${config.shopPhone})` : ""}.`)}">Gmail</a>
            <button class="btn btn-danger btn-sm" onclick="deleteJob('${job.id}')">Delete</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

window.printJob = (id) => {
  const job = jobs.find((j) => j.id === id);
  if (!job || job.wiped) return;

  const images = job.files.filter((f) => f.mimetype.startsWith("image/"));
  const pdfs = job.files.filter((f) => f.mimetype === "application/pdf");

  if (images.length > 0) {
    printSurface.innerHTML = images
      .map((img) => `<div class="print-page"><img src="${withPinUrl(img.url)}" /></div>`)
      .join("");
    window.print();
  }
  for (const pdf of pdfs) {
    window.open(withPinUrl(pdf.url), "_blank");
  }
};

window.markPrinted = async (id) => {
  await fetch(`/api/jobs/${id}`, {
    method: "PATCH",
    headers: pinHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ status: "printed" }),
  });
};

window.deleteJob = async (id) => {
  await fetch(`/api/jobs/${id}`, { method: "DELETE", headers: pinHeaders() });
};

document.getElementById("printQrPosterBtn").addEventListener("click", () => {
  printSurface.innerHTML = `
    <div class="print-page" style="text-align:center;padding:24mm;">
      <h1 style="font-size:34pt;margin-bottom:8px;">${escapeHtml(config.shopName)}</h1>
      ${config.shopPhone ? `<p style="font-size:15pt;font-weight:600;margin:0 0 8px;">📞 ${escapeHtml(config.shopPhone)}</p>` : ""}
      <p style="font-size:15pt;color:#475569;margin-bottom:20px;">Scan QR to Upload, Scan &amp; Print — No WhatsApp Needed</p>
      <img src="${qrDataUrl}" style="width:110mm;height:110mm;border:2px solid #0f172a;border-radius:12px;padding:8px;" />
      <p style="font-size:14pt;margin-top:18px;font-weight:700;">Supports: ID Card Front+Back · Passport Photos · PDFs</p>
      <p style="font-size:11pt;color:#64748b;">Files auto-delete after printing for your privacy.</p>
    </div>
  `;
  window.print();
});

settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = {
    shopName: settingsForm.shopName.value.trim(),
    shopPhone: settingsForm.shopPhone.value.trim(),
    shopEmail: settingsForm.shopEmail.value.trim(),
    bwPrice: Number(settingsForm.bwPrice.value),
    colorPrice: Number(settingsForm.colorPrice.value),
    idCardPrice: Number(settingsForm.idCardPrice.value),
    passportSheetPrice: Number(settingsForm.passportSheetPrice.value),
    upiId: settingsForm.upiId.value.trim(),
    autoDeleteAfterPrint: settingsForm.autoDeleteAfterPrint.checked,
    enablePassportMode: settingsForm.enablePassportMode.checked,
    newPin: settingsForm.newPin.value.trim(),
  };
  const res = await fetch(`/api/config?shopId=${encodeURIComponent(shopId)}`, {
    method: "PUT",
    headers: pinHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  }).then((r) => r.json());
  if (res.ok && payload.newPin) {
    shopPin = payload.newPin;
    sessionStorage.setItem(pinStorageKey, shopPin);
    settingsForm.newPin.value = "";
  }
});

// Create New Shop modal
const newShopModal = document.getElementById("newShopModal");
document.getElementById("newShopBtn")?.addEventListener("click", () => newShopModal.classList.add("open"));
document.getElementById("closeNewShopBtn")?.addEventListener("click", () => newShopModal.classList.remove("open"));
document.getElementById("newShopForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const chosenPin = f.ownerPin.value.trim() || "1234";
  const res = await fetch("/api/shops", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      shopName: f.shopName.value.trim(),
      shopPhone: f.shopPhone.value.trim(),
      shopEmail: f.shopEmail.value.trim(),
      ownerPin: chosenPin,
    }),
  }).then((r) => r.json());
  if (res.ok && res.shopId) {
    sessionStorage.setItem(`xerosmart_pin_${res.shopId}`, chosenPin);
    window.location.href = `/desk/${encodeURIComponent(res.shopId)}`;
  } else {
    alert(res.error || "Could not create shop");
  }
});

function connectEvents() {
  if (activeEventSource) activeEventSource.close();
  const es = new EventSource(withPinUrl(`/api/events?shopId=${encodeURIComponent(shopId)}`));
  activeEventSource = es;
  es.onopen = () => {
    sseStatusEl.textContent = "Live";
    sseStatusEl.style.color = "#16a34a";
  };
  es.onerror = () => {
    sseStatusEl.textContent = "Reconnecting...";
    sseStatusEl.style.color = "#d97706";
  };
  es.addEventListener("init", (e) => {
    const data = JSON.parse(e.data);
    jobs = data.jobs || [];
    config = data.config || config;
    applyConfigToUi();
    renderJobs();
  });
  es.addEventListener("job:created", (e) => {
    const job = JSON.parse(e.data);
    jobs.unshift(job);
    playDing();
    renderJobs();
  });
  es.addEventListener("job:updated", (e) => {
    const updated = JSON.parse(e.data);
    const idx = jobs.findIndex((j) => j.id === updated.id);
    if (idx !== -1) jobs[idx] = updated;
    renderJobs();
  });
  es.addEventListener("job:deleted", (e) => {
    const { id } = JSON.parse(e.data);
    jobs = jobs.filter((j) => j.id !== id);
    renderJobs();
  });
  es.addEventListener("config:updated", (e) => {
    config = JSON.parse(e.data);
    applyConfigToUi();
  });
}

async function verifyAndStart() {
  await loadQrAndConfig();
  const pinOverlay = document.getElementById("pinOverlay");
  const pinErr = document.getElementById("pinError");
  document.getElementById("pinShopTitle").textContent = `Unlock ${config.shopName || "Shop Desk"}`;

  if (!config.hasPin) {
    pinOverlay.classList.remove("open");
    connectEvents();
    return;
  }

  if (shopPin) {
    const check = await fetch("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shopId, pin: shopPin }),
    }).then((r) => r.json());
    if (check.ok) {
      pinOverlay.classList.remove("open");
      connectEvents();
      return;
    }
    shopPin = "";
    sessionStorage.removeItem(pinStorageKey);
  }

  let lookupMode = false;
  const lookupWrap = document.getElementById("shopLookupWrap");
  const toggleBtn = document.getElementById("toggleShopLookupBtn");
  const submitBtn = document.getElementById("pinSubmitBtn");
  const helpText = document.getElementById("pinHelpText");

  toggleBtn.onclick = () => {
    lookupMode = !lookupMode;
    lookupWrap.style.display = lookupMode ? "block" : "none";
    document.getElementById("pinShopTitle").textContent = lookupMode
      ? "Shop Owner Login"
      : `Unlock ${config.shopName || "Shop Desk"}`;
    helpText.textContent = lookupMode
      ? "Enter your Shop Phone or Name + your 4-digit PIN"
      : "Enter your 4-digit Shop PIN";
    submitBtn.textContent = lookupMode ? "Open My Shop" : "Unlock Desk";
    toggleBtn.textContent = lookupMode
      ? "Back to Current Shop"
      : "Login to Another Shop (by Phone / Name)";
    pinErr.style.display = "none";
  };

  pinOverlay.classList.add("open");
  document.getElementById("pinForm").onsubmit = async (e) => {
    e.preventDefault();
    pinErr.style.display = "none";
    const candidate = document.getElementById("pinInput").value.trim();

    if (lookupMode) {
      const q = document.getElementById("lookupQueryInput").value.trim();
      const res = await fetch("/api/auth/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, pin: candidate }),
      }).then((r) => r.json());
      if (res.ok && res.shopId) {
        sessionStorage.setItem(`xerosmart_pin_${res.shopId}`, candidate);
        window.location.href = res.shopId === "default" ? "/" : `/desk/${encodeURIComponent(res.shopId)}`;
      } else {
        pinErr.textContent = res.error || "Shop not found";
        pinErr.style.display = "block";
      }
      return;
    }

    const res = await fetch("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shopId, pin: candidate }),
    }).then((r) => r.json());
    if (res.ok) {
      shopPin = candidate;
      sessionStorage.setItem(pinStorageKey, shopPin);
      pinOverlay.classList.remove("open");
      connectEvents();
    } else {
      pinErr.textContent = res.error || "Incorrect PIN";
      pinErr.style.display = "block";
    }
  };
}

document.getElementById("lockDeskBtn")?.addEventListener("click", () => {
  shopPin = "";
  sessionStorage.removeItem(pinStorageKey);
  if (activeEventSource) activeEventSource.close();
  jobs = [];
  renderJobs();
  verifyAndStart();
});

verifyAndStart();

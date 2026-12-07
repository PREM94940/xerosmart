const scanMatch = window.location.pathname.match(/^\/s\/([^/]+)/);
const shopId = scanMatch ? decodeURIComponent(scanMatch[1]) : "default";

let shopConfig = {
  bwPrice: 2,
  colorPrice: 10,
  duplexMultiplier: 1.8,
  idCardPrice: 10,
  passportSheetPrice: 40,
  enablePassportMode: false,
};
let currentMode = "id-card";

const fullCrop = () => ({ x: 0, y: 0, w: 1, h: 1 });
const idState = {
  frontImg: null,
  backImg: null,
  frontCrop: fullCrop(),
  backCrop: fullCrop(),
  rotFront: 0,
  rotBack: 0,
  filter: "magic",
  includeBack: true,
  activeSide: "front", // "front" | "back"
};
const passState = { img: null, rot: 0, count: 12 };
const docState = { items: [], activeIdx: 0, filter: "magic", totalPages: 0 };

const idCanvas = document.getElementById("idPreviewCanvas");
const idCtx = idCanvas.getContext("2d");
const docCanvas = document.getElementById("docPreviewCanvas");
const docCtx = docCanvas.getContext("2d");
const docPdfFrame = document.getElementById("docPdfFrame");
const docEmptyState = document.getElementById("docEmptyState");
const passCanvas = document.getElementById("passPreviewCanvas");
const passCtx = passCanvas.getContext("2d");

async function loadShopConfig() {
  const res = await fetch(`/api/config?shopId=${encodeURIComponent(shopId)}`).then((r) => r.json());
  shopConfig = res.config;
  document.getElementById("shopTitle").textContent = shopConfig.shopName || "XeroSmart Print Desk";
  const subEl = document.getElementById("shopSub");
  if (subEl) {
    subEl.textContent = shopConfig.shopPhone
      ? `📞 ${shopConfig.shopPhone} · Auto-deletes after print`
      : "Upload, preview & print · Auto-deletes after print";
  }
  const gmailBtn = document.getElementById("gmailShopBtn");
  const emailBox = document.getElementById("shopEmailBox");
  const emailText = document.getElementById("shopEmailText");
  if (shopConfig.shopEmail) {
    if (gmailBtn) {
      gmailBtn.href = `https://mail.google.com/mail/?view=cm&to=${encodeURIComponent(shopConfig.shopEmail)}&su=${encodeURIComponent(`Print Request - ${shopConfig.shopName || "XeroSmart"}`)}`;
      gmailBtn.style.display = "inline-flex";
    }
    if (emailBox && emailText) {
      emailText.textContent = shopConfig.shopEmail;
      emailBox.style.display = "block";
    }
  } else {
    if (gmailBtn) gmailBtn.style.display = "none";
    if (emailBox) emailBox.style.display = "none";
  }

  const passTab = document.getElementById("passportTabBtn");
  const tabsWrap = document.getElementById("modeTabs");
  if (shopConfig.enablePassportMode) {
    passTab.style.display = "block";
    tabsWrap.style.gridTemplateColumns = "repeat(3, minmax(0, 1fr))";
  } else {
    passTab.style.display = "none";
    tabsWrap.style.gridTemplateColumns = "repeat(2, minmax(0, 1fr))";
    if (currentMode === "passport") switchMode("id-card");
  }
  updatePrice();
}

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = reject;
    img.src = url;
  });
}

function filterString(kind, brightnessPct = 105) {
  if (kind === "bw") return `grayscale(100%) contrast(165%) brightness(${brightnessPct}%)`;
  if (kind === "magic") return `contrast(128%) saturate(120%) brightness(${brightnessPct}%)`;
  if (kind === "contrast") return `contrast(145%) brightness(${brightnessPct}%)`;
  return `brightness(${brightnessPct}%)`;
}

function drawRotatedFit(ctx, img, x, y, w, h, rotDeg, filterCss, crop = fullCrop()) {
  const sx = Math.round(crop.x * img.width);
  const sy = Math.round(crop.y * img.height);
  const sw = Math.max(1, Math.round(crop.w * img.width));
  const sh = Math.max(1, Math.round(crop.h * img.height));

  ctx.save();
  ctx.filter = filterCss;
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((rotDeg * Math.PI) / 180);
  const rotated90 = rotDeg % 180 !== 0;
  const targetW = rotated90 ? h : w;
  const targetH = rotated90 ? w : h;
  const scale = Math.min(targetW / sw, targetH / sh);
  const drawW = sw * scale;
  const drawH = sh * scale;
  ctx.drawImage(img, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function renderIdPreview(forPrint = false) {
  idCtx.fillStyle = "#ffffff";
  idCtx.fillRect(0, 0, idCanvas.width, idCanvas.height);

  const brightVal = Number(document.getElementById("idBrightRange").value);
  const sets = Number(document.getElementById("idSetsSelect").value);
  const filterCss = filterString(idState.filter, brightVal);

  const cardW = 504;
  const cardH = 318;
  const gapX = 56;
  const gapY = 48;
  const startY = 120;

  const drawCardOutline = (x, y, selected) => {
    idCtx.save();
    if (!forPrint && selected) {
      idCtx.strokeStyle = "#0071e3";
      idCtx.lineWidth = 6;
      idCtx.strokeRect(x - 3, y - 3, cardW + 6, cardH + 6);
    } else {
      idCtx.strokeStyle = "#cbd5e1";
      idCtx.lineWidth = 2;
      idCtx.strokeRect(x, y, cardW, cardH);
    }
    idCtx.restore();
  };

  for (let row = 0; row < sets; row++) {
    const y = startY + row * (cardH + gapY);
    if (idState.includeBack) {
      const startX = (idCanvas.width - (cardW * 2 + gapX)) / 2;
      drawCardOutline(startX, y, row === 0 && idState.activeSide === "front");
      drawCardOutline(startX + cardW + gapX, y, row === 0 && idState.activeSide === "back");

      if (idState.frontImg) {
        drawRotatedFit(
          idCtx,
          idState.frontImg,
          startX + 4,
          y + 4,
          cardW - 8,
          cardH - 8,
          idState.rotFront,
          filterCss,
          idState.frontCrop
        );
      } else {
        idCtx.fillStyle = idState.activeSide === "front" && !forPrint ? "#0071e3" : "#94a3b8";
        idCtx.font = "600 24px sans-serif";
        idCtx.fillText("FRONT SIDE", startX + 178, y + 165);
      }

      if (idState.backImg) {
        drawRotatedFit(
          idCtx,
          idState.backImg,
          startX + cardW + gapX + 4,
          y + 4,
          cardW - 8,
          cardH - 8,
          idState.rotBack,
          filterCss,
          idState.backCrop
        );
      } else {
        idCtx.fillStyle = idState.activeSide === "back" && !forPrint ? "#0071e3" : "#94a3b8";
        idCtx.font = "600 24px sans-serif";
        idCtx.fillText("BACK SIDE", startX + cardW + gapX + 185, y + 165);
      }
    } else {
      const startX = (idCanvas.width - cardW) / 2;
      drawCardOutline(startX, y, row === 0);
      if (idState.frontImg) {
        drawRotatedFit(
          idCtx,
          idState.frontImg,
          startX + 4,
          y + 4,
          cardW - 8,
          cardH - 8,
          idState.rotFront,
          filterCss,
          idState.frontCrop
        );
      } else {
        idCtx.fillStyle = !forPrint ? "#0071e3" : "#94a3b8";
        idCtx.font = "600 24px sans-serif";
        idCtx.fillText("FRONT SIDE", startX + 178, y + 165);
      }
    }
  }
}

function renderDocumentPreview() {
  const pager = document.getElementById("docPager");
  if (!docState.items.length) {
    docCanvas.style.display = "none";
    docPdfFrame.style.display = "none";
    docEmptyState.style.display = "block";
    pager.style.display = "none";
    return;
  }

  docEmptyState.style.display = "none";
  pager.style.display = docState.items.length > 1 ? "flex" : "none";
  document.getElementById("docPageInfo").textContent = `${docState.activeIdx + 1} / ${docState.items.length}`;

  const item = docState.items[docState.activeIdx];
  if (item.type === "pdf") {
    docCanvas.style.display = "none";
    docPdfFrame.style.display = "block";
    if (docPdfFrame.src !== item.pdfUrl) docPdfFrame.src = item.pdfUrl;
  } else {
    docPdfFrame.style.display = "none";
    docCanvas.style.display = "block";
    docCtx.fillStyle = "#ffffff";
    docCtx.fillRect(0, 0, docCanvas.width, docCanvas.height);
    drawRotatedFit(
      docCtx,
      item.img,
      40,
      40,
      docCanvas.width - 80,
      docCanvas.height - 80,
      item.rot,
      filterString(docState.filter, 108),
      item.crop || fullCrop()
    );
  }
}

function renderPassportPreview() {
  passCtx.fillStyle = "#ffffff";
  passCtx.fillRect(0, 0, passCanvas.width, passCanvas.height);

  const count = passState.count;
  const cols = 4;
  const rows = Math.ceil(count / cols);
  const photoW = 207;
  const photoH = 266;
  const gap = 36;
  const totalW = cols * photoW + (cols - 1) * gap;
  const startX = (passCanvas.width - totalW) / 2;
  const startY = 80;

  let drawn = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (drawn >= count) break;
      const x = startX + c * (photoW + gap);
      const y = startY + r * (photoH + gap);
      passCtx.strokeStyle = "#cbd5e1";
      passCtx.lineWidth = 2;
      passCtx.strokeRect(x, y, photoW, photoH);
      if (passState.img) {
        drawRotatedFit(passCtx, passState.img, x + 2, y + 2, photoW - 4, photoH - 4, passState.rot, "contrast(105%)");
      } else if (drawn === 0) {
        passCtx.fillStyle = "#94a3b8";
        passCtx.font = "600 20px sans-serif";
        passCtx.fillText("PHOTO", x + 68, y + 140);
      }
      drawn++;
    }
  }
}

function updatePrice() {
  const copies = Math.max(1, Number(document.getElementById("copiesInput").value) || 1);
  const color = document.getElementById("colorModeSelect").value;
  const sides = document.getElementById("sidesSelect").value;
  let total = 0;
  let breakdown = "";

  if (currentMode === "id-card") {
    const sets = Number(document.getElementById("idSetsSelect").value) || 1;
    const perSet = color === "color" ? Math.max(shopConfig.idCardPrice, shopConfig.colorPrice) : shopConfig.idCardPrice;
    total = perSet * sets * copies;
    breakdown = `${sets} Set${sets > 1 ? "s" : ""} × ₹${perSet} × ${copies} cop${copies > 1 ? "ies" : "y"}`;
  } else if (currentMode === "passport") {
    total = shopConfig.passportSheetPrice * copies;
    breakdown = `Passport Sheet (${passState.count}) × ${copies}`;
  } else {
    const pages = Math.max(1, docState.totalPages || docState.items.length);
    const rate = color === "color" ? shopConfig.colorPrice : shopConfig.bwPrice;
    const effective = sides === "duplex" ? Math.ceil(pages / 2) * rate * shopConfig.duplexMultiplier : pages * rate;
    total = Math.round(effective * copies);
    breakdown = `${pages} pg × ${copies} cop${copies > 1 ? "ies" : "y"} (${color.toUpperCase()})`;
  }

  document.getElementById("estimatedPriceText").textContent = `₹${total}`;
  document.getElementById("priceBreakdown").textContent = breakdown;
  return total;
}

function switchMode(mode) {
  currentMode = mode;
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
  });
  ["id-card", "document", "passport"].forEach((m) => {
    document.getElementById(`upload-${m}`).style.display = m === mode ? "block" : "none";
    document.getElementById(`edit-${m}`).style.display = m === mode ? "block" : "none";
  });

  idCanvas.style.display = mode === "id-card" ? "block" : "none";
  passCanvas.style.display = mode === "passport" ? "block" : "none";
  if (mode === "document") {
    renderDocumentPreview();
  } else {
    docCanvas.style.display = "none";
    docPdfFrame.style.display = "none";
    docEmptyState.style.display = "none";
    document.getElementById("docPager").style.display = "none";
  }

  if (mode === "passport") {
    document.getElementById("colorModeSelect").value = "color";
  }
  updatePrice();
}

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchMode(btn.dataset.mode));
});

function setActiveSide(side) {
  idState.activeSide = side;
  const btn = document.getElementById("activeSideToggleBtn");
  btn.textContent = side === "front" ? "Editing: Front ⇄" : "Editing: Back ⇄";
  renderIdPreview();
}

function setIncludeBack(include) {
  idState.includeBack = include;
  document.getElementById("idFrontOnlyBtn").classList.toggle("active", !include);
  document.getElementById("idBothSidesBtn").classList.toggle("active", include);
  document.getElementById("backTile").style.display = include ? "flex" : "none";
  document.getElementById("activeSideToggleBtn").style.display = include ? "inline-flex" : "none";
  document.getElementById("idUploadGrid").style.gridTemplateColumns = include ? "repeat(2, minmax(0, 1fr))" : "1fr";
  if (!include) idState.activeSide = "front";
  setActiveSide(idState.activeSide);
}

document.getElementById("idFrontOnlyBtn").addEventListener("click", () => setIncludeBack(false));
document.getElementById("idBothSidesBtn").addEventListener("click", () => setIncludeBack(true));

document.getElementById("activeSideToggleBtn").addEventListener("click", () => {
  if (!idState.includeBack) return;
  setActiveSide(idState.activeSide === "front" ? "back" : "front");
});

// Tap directly on Front or Back card in the A4 preview to select & highlight it
idCanvas.addEventListener("click", (e) => {
  if (!idState.includeBack) return;
  const rect = idCanvas.getBoundingClientRect();
  const relX = (e.clientX - rect.left) / rect.width;
  setActiveSide(relX < 0.5 ? "front" : "back");
});

document.getElementById("idFrontInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (file) {
    idState.frontImg = await loadImageFile(file);
    idState.frontCrop = fullCrop();
    document.getElementById("frontTile").classList.add("has-file");
    document.getElementById("frontTileTitle").textContent = "Front Added";
    document.getElementById("frontTileSub").textContent = file.name;
    setActiveSide("front");
    openCropModal("Crop Front Side", idState.frontImg, idState.frontCrop, (r) => {
      idState.frontCrop = r;
      renderIdPreview();
    });
  }
});

document.getElementById("idBackInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (file) {
    idState.backImg = await loadImageFile(file);
    idState.backCrop = fullCrop();
    document.getElementById("backTile").classList.add("has-file");
    document.getElementById("backTileTitle").textContent = "Back Added";
    document.getElementById("backTileSub").textContent = file.name;
    setActiveSide("back");
    openCropModal("Crop Back Side", idState.backImg, idState.backCrop, (r) => {
      idState.backCrop = r;
      renderIdPreview();
    });
  }
});

document.getElementById("rotActiveBtn").addEventListener("click", () => {
  if (idState.activeSide === "back" && idState.includeBack) {
    idState.rotBack = (idState.rotBack + 90) % 360;
  } else {
    idState.rotFront = (idState.rotFront + 90) % 360;
  }
  renderIdPreview();
});

document.querySelectorAll("[data-id-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-id-filter]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    idState.filter = btn.dataset.idFilter;
    renderIdPreview();
  });
});

document.getElementById("idSetsSelect").addEventListener("change", () => {
  renderIdPreview();
  updatePrice();
});

document.getElementById("idBrightRange").addEventListener("input", (e) => {
  document.getElementById("idBrightVal").textContent = `${e.target.value}%`;
  renderIdPreview();
});

// Document / PDF listeners
document.getElementById("docInput").addEventListener("change", async (e) => {
  for (const item of docState.items) {
    if (item.pdfUrl) URL.revokeObjectURL(item.pdfUrl);
  }
  const files = Array.from(e.target.files || []);
  docState.items = [];
  docState.totalPages = 0;
  for (const file of files) {
    if (file.type === "application/pdf") {
      docState.items.push({ file, type: "pdf", pdfUrl: URL.createObjectURL(file), rot: 0, pages: 1 });
      docState.totalPages += 1;
    } else if (file.type.startsWith("image/")) {
      const img = await loadImageFile(file);
      docState.items.push({ file, type: "image", img, rot: 0, crop: fullCrop(), pages: 1 });
      docState.totalPages += 1;
    }
  }
  docState.activeIdx = 0;

  if (docState.items.length) {
    document.getElementById("docTile").classList.add("has-file");
    document.getElementById("docTileTitle").textContent = `${docState.items.length} File(s) Ready`;
    document.getElementById("docTileSub").textContent = "Tap to replace";
  }
  renderDocumentPreview();
  updatePrice();

  const pdfItems = docState.items.filter((it) => it.type === "pdf");
  if (pdfItems.length) {
    try {
      const fd = new FormData();
      for (const it of pdfItems) fd.append("files", it.file, it.file.name);
      const info = await fetch("/api/inspect-pdf", { method: "POST", body: fd }).then((r) => r.json());
      const imgCount = docState.items.filter((it) => it.type === "image").length;
      docState.totalPages = (info.totalPages || pdfItems.length) + imgCount;
      updatePrice();
    } catch {
      // keep fallback count
    }
  }
});

document.getElementById("docPrevBtn").addEventListener("click", () => {
  if (!docState.items.length) return;
  docState.activeIdx = (docState.activeIdx - 1 + docState.items.length) % docState.items.length;
  renderDocumentPreview();
});

document.getElementById("docNextBtn").addEventListener("click", () => {
  if (!docState.items.length) return;
  docState.activeIdx = (docState.activeIdx + 1) % docState.items.length;
  renderDocumentPreview();
});

document.getElementById("rotDocBtn").addEventListener("click", () => {
  const item = docState.items[docState.activeIdx];
  if (item && item.type === "image") {
    item.rot = (item.rot + 90) % 360;
    renderDocumentPreview();
  }
});

document.querySelectorAll("[data-doc-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-doc-filter]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    docState.filter = btn.dataset.docFilter;
    renderDocumentPreview();
  });
});

// ================= MANUAL INTERACTIVE CROP MODAL =================
const cropModal = document.getElementById("cropModal");
const cropCanvas = document.getElementById("cropCanvas");
const cropCtx = cropCanvas.getContext("2d");
let cropSession = null; // { img, rect: {x,y,w,h}, onApply, dragMode, startPt, startRect }

function openCropModal(title, img, currentCrop, onApply) {
  if (!img) {
    alert("Please upload an image first.");
    return;
  }
  const maxW = 580;
  const maxH = 440;
  const scale = Math.min(1, maxW / img.width, maxH / img.height);
  cropCanvas.width = Math.max(200, Math.round(img.width * scale));
  cropCanvas.height = Math.max(150, Math.round(img.height * scale));
  cropSession = {
    img,
    rect: { ...currentCrop },
    onApply,
    dragMode: null,
    startPt: null,
    startRect: null,
  };
  document.getElementById("cropModalTitle").textContent = title;
  cropModal.classList.add("open");
  drawCropOverlay();
}

function drawCropOverlay() {
  if (!cropSession) return;
  const { img, rect } = cropSession;
  const cw = cropCanvas.width;
  const ch = cropCanvas.height;
  cropCtx.clearRect(0, 0, cw, ch);
  cropCtx.drawImage(img, 0, 0, cw, ch);

  const rx = rect.x * cw;
  const ry = rect.y * ch;
  const rw = rect.w * cw;
  const rh = rect.h * ch;

  // Dim outside crop area
  cropCtx.fillStyle = "rgba(15, 23, 42, 0.55)";
  cropCtx.fillRect(0, 0, cw, ry);
  cropCtx.fillRect(0, ry + rh, cw, ch - (ry + rh));
  cropCtx.fillRect(0, ry, rx, rh);
  cropCtx.fillRect(rx + rw, ry, cw - (rx + rw), rh);

  // Crop border + rule-of-thirds guides
  cropCtx.strokeStyle = "#38bdf8";
  cropCtx.lineWidth = 2.5;
  cropCtx.strokeRect(rx, ry, rw, rh);

  cropCtx.strokeStyle = "rgba(255,255,255,0.35)";
  cropCtx.lineWidth = 1;
  cropCtx.beginPath();
  cropCtx.moveTo(rx + rw / 3, ry); cropCtx.lineTo(rx + rw / 3, ry + rh);
  cropCtx.moveTo(rx + (2 * rw) / 3, ry); cropCtx.lineTo(rx + (2 * rw) / 3, ry + rh);
  cropCtx.moveTo(rx, ry + rh / 3); cropCtx.lineTo(rx + rw, ry + rh / 3);
  cropCtx.moveTo(rx, ry + (2 * rh) / 3); cropCtx.lineTo(rx + rw, ry + (2 * rh) / 3);
  cropCtx.stroke();

  // 4 corner handles
  const corners = [
    [rx, ry],
    [rx + rw, ry],
    [rx, ry + rh],
    [rx + rw, ry + rh],
  ];
  cropCtx.fillStyle = "#ffffff";
  cropCtx.strokeStyle = "#0071e3";
  cropCtx.lineWidth = 2.5;
  for (const [cx, cy] of corners) {
    cropCtx.beginPath();
    cropCtx.arc(cx, cy, 8, 0, Math.PI * 2);
    cropCtx.fill();
    cropCtx.stroke();
  }
}

function getNormPoint(e) {
  const box = cropCanvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)),
    y: Math.max(0, Math.min(1, (e.clientY - box.top) / box.height)),
  };
}

cropCanvas.addEventListener("pointerdown", (e) => {
  if (!cropSession) return;
  cropCanvas.setPointerCapture(e.pointerId);
  const pt = getNormPoint(e);
  const r = cropSession.rect;
  const hit = 0.06;
  const nearLeft = Math.abs(pt.x - r.x) < hit;
  const nearRight = Math.abs(pt.x - (r.x + r.w)) < hit;
  const nearTop = Math.abs(pt.y - r.y) < hit;
  const nearBottom = Math.abs(pt.y - (r.y + r.h)) < hit;

  let mode = null;
  if (nearLeft && nearTop) mode = "tl";
  else if (nearRight && nearTop) mode = "tr";
  else if (nearLeft && nearBottom) mode = "bl";
  else if (nearRight && nearBottom) mode = "br";
  else if (pt.x > r.x && pt.x < r.x + r.w && pt.y > r.y && pt.y < r.y + r.h) mode = "move";

  cropSession.dragMode = mode;
  cropSession.startPt = pt;
  cropSession.startRect = { ...r };
});

cropCanvas.addEventListener("pointermove", (e) => {
  if (!cropSession || !cropSession.dragMode) return;
  const pt = getNormPoint(e);
  const dx = pt.x - cropSession.startPt.x;
  const dy = pt.y - cropSession.startPt.y;
  const s = cropSession.startRect;
  const minSize = 0.1;
  let { x, y, w, h } = s;

  if (cropSession.dragMode === "move") {
    x = Math.max(0, Math.min(1 - w, s.x + dx));
    y = Math.max(0, Math.min(1 - h, s.y + dy));
  } else {
    if (cropSession.dragMode.includes("l")) {
      const nx = Math.max(0, Math.min(s.x + s.w - minSize, s.x + dx));
      w = s.x + s.w - nx;
      x = nx;
    }
    if (cropSession.dragMode.includes("r")) {
      w = Math.max(minSize, Math.min(1 - s.x, s.w + dx));
    }
    if (cropSession.dragMode.includes("t")) {
      const ny = Math.max(0, Math.min(s.y + s.h - minSize, s.y + dy));
      h = s.y + s.h - ny;
      y = ny;
    }
    if (cropSession.dragMode.includes("b")) {
      h = Math.max(minSize, Math.min(1 - s.y, s.h + dy));
    }
  }
  cropSession.rect = { x, y, w, h };
  drawCropOverlay();
});

cropCanvas.addEventListener("pointerup", () => {
  if (cropSession) cropSession.dragMode = null;
});

document.getElementById("cropResetBtn").addEventListener("click", () => {
  if (!cropSession) return;
  cropSession.rect = fullCrop();
  drawCropOverlay();
});

document.getElementById("cropCloseBtn").addEventListener("click", () => {
  cropModal.classList.remove("open");
  cropSession = null;
});

document.getElementById("cropApplyBtn").addEventListener("click", () => {
  if (!cropSession) return;
  cropSession.onApply({ ...cropSession.rect });
  cropModal.classList.remove("open");
  cropSession = null;
});

document.getElementById("cropActiveBtn").addEventListener("click", () => {
  if (idState.activeSide === "back" && idState.includeBack) {
    openCropModal("Crop Back Side", idState.backImg, idState.backCrop, (r) => {
      idState.backCrop = r;
      renderIdPreview();
    });
  } else {
    openCropModal("Crop Front Side", idState.frontImg, idState.frontCrop, (r) => {
      idState.frontCrop = r;
      renderIdPreview();
    });
  }
});

document.getElementById("cropDocBtn").addEventListener("click", () => {
  const item = docState.items[docState.activeIdx];
  if (!item || item.type !== "image") {
    alert("Select an image page to crop.");
    return;
  }
  openCropModal("Crop Document Image", item.img, item.crop || fullCrop(), (r) => {
    item.crop = r;
    renderDocumentPreview();
  });
});

// Passport listeners
document.getElementById("passInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (file) {
    passState.img = await loadImageFile(file);
    document.getElementById("passTile").classList.add("has-file");
    document.getElementById("passTileTitle").textContent = "Photo Added";
    document.getElementById("passTileSub").textContent = file.name;
    renderPassportPreview();
  }
});

document.getElementById("rotPassBtn").addEventListener("click", () => {
  passState.rot = (passState.rot + 90) % 360;
  renderPassportPreview();
});

document.querySelectorAll("[data-pass-count]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-pass-count]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    passState.count = Number(btn.dataset.passCount);
    renderPassportPreview();
    updatePrice();
  });
});

["colorModeSelect", "sidesSelect", "copiesInput"].forEach((id) => {
  document.getElementById(id).addEventListener("change", updatePrice);
});

function canvasToBlob(canvas) {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
}

async function processDocumentItem(item) {
  const crop = item.crop || fullCrop();
  const sw = Math.max(1, Math.round(crop.w * item.img.width));
  const sh = Math.max(1, Math.round(crop.h * item.img.height));
  const c = document.createElement("canvas");
  const rotated90 = item.rot % 180 !== 0;
  c.width = rotated90 ? sh : sw;
  c.height = rotated90 ? sw : sh;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  drawRotatedFit(ctx, item.img, 0, 0, c.width, c.height, item.rot, filterString(docState.filter, 108), crop);
  return canvasToBlob(c);
}

async function buildOrderFiles() {
  const out = [];
  if (currentMode === "id-card") {
    if (!idState.frontImg && (!idState.includeBack || !idState.backImg)) {
      throw new Error("Please upload your ID card image first.");
    }
    renderIdPreview(true);
    const blob = await canvasToBlob(idCanvas);
    renderIdPreview(false);
    out.push(new File([blob], "id-card-a4.jpg", { type: "image/jpeg" }));
  } else if (currentMode === "passport") {
    if (!passState.img) throw new Error("Please upload a passport photo first.");
    const blob = await canvasToBlob(passCanvas);
    out.push(new File([blob], "passport-sheet-a4.jpg", { type: "image/jpeg" }));
  } else {
    if (!docState.items.length) throw new Error("Please choose at least one PDF or image.");
    for (const item of docState.items) {
      if (item.type === "image") {
        const processed = await processDocumentItem(item);
        const fname = item.file.name.replace(/\.[^.]+$/, ".jpg");
        out.push(new File([processed], fname, { type: "image/jpeg" }));
      } else {
        out.push(item.file);
      }
    }
  }
  return out;
}

async function copyShopEmail() {
  if (!shopConfig.shopEmail) return false;
  try {
    await navigator.clipboard.writeText(shopConfig.shopEmail);
    return true;
  } catch {
    return false;
  }
}

async function shareAttachedFiles(hintEl) {
  try {
    const files = await buildOrderFiles();
    const copied = await copyShopEmail();
    if (copied && hintEl) {
      hintEl.textContent = `Copied ${shopConfig.shopEmail} — pick Gmail & paste in "To" (file attached).`;
    }

    if (navigator.canShare && navigator.canShare({ files })) {
      await navigator.share({
        files,
        title: `Print Request - ${shopConfig.shopName || "XeroSmart"}`,
        text: shopConfig.shopEmail
          ? `Shop Email: ${shopConfig.shopEmail}`
          : "Ready to print via XeroSmart",
      });
    } else {
      // Desktop fallback: download prepared file + open Gmail pre-addressed to shop
      const url = URL.createObjectURL(files[0]);
      const a = document.createElement("a");
      a.href = url;
      a.download = files[0].name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      if (shopConfig.shopEmail) {
        window.open(
          `https://mail.google.com/mail/?view=cm&to=${encodeURIComponent(shopConfig.shopEmail)}&su=${encodeURIComponent(`Print Request - ${shopConfig.shopName || "XeroSmart"}`)}`,
          "_blank"
        );
      }
    }
  } catch (err) {
    if (err.name !== "AbortError") alert(err.message);
  }
}

document.getElementById("copyShopEmailBtn")?.addEventListener("click", async (e) => {
  const ok = await copyShopEmail();
  e.target.textContent = ok ? "Copied!" : "Copy Email";
  setTimeout(() => {
    e.target.textContent = "Copy Email";
  }, 1800);
});

document.getElementById("shareFileBtn")?.addEventListener("click", () => {
  shareAttachedFiles(document.getElementById("shareHintText"));
});

document.getElementById("tokenShareBtn")?.addEventListener("click", () => {
  shareAttachedFiles(document.getElementById("tokenShareHint"));
});

document.getElementById("submitOrderBtn").addEventListener("click", async () => {
  const btn = document.getElementById("submitOrderBtn");
  btn.disabled = true;
  btn.textContent = "Uploading to Printer...";

  try {
    const files = await buildOrderFiles();
    const fd = new FormData();
    for (const f of files) {
      fd.append("files", f, f.name);
    }

    const total = updatePrice();
    fd.append("mode", currentMode);
    fd.append("colorMode", document.getElementById("colorModeSelect").value);
    fd.append("sides", document.getElementById("sidesSelect").value);
    fd.append("copies", document.getElementById("copiesInput").value);
    fd.append("customerName", document.getElementById("customerNameInput").value || "Walk-in Customer");
    fd.append("customerEmail", document.getElementById("customerEmailInput").value || "");
    fd.append("notes", document.getElementById("notesInput").value);
    fd.append("estimatedPrice", String(total));
    if (currentMode === "document" && docState.totalPages > 0) {
      fd.append("pages", String(docState.totalPages));
    }

    const res = await fetch(`/api/jobs?shopId=${encodeURIComponent(shopId)}`, { method: "POST", body: fd }).then((r) => r.json());
    if (!res.ok) throw new Error(res.error || "Upload failed");

    document.getElementById("tokenIdText").textContent = res.job.id;
    document.getElementById("tokenPriceText").textContent = `₹${res.job.estimatedPrice}`;
    if (shopConfig.upiId && res.job.estimatedPrice > 0) {
      const upiUrl = `upi://pay?pa=${encodeURIComponent(shopConfig.upiId)}&pn=${encodeURIComponent(shopConfig.shopName)}&am=${res.job.estimatedPrice}&cu=INR&tn=${encodeURIComponent(res.job.id)}`;
      document.getElementById("upiPayLink").href = upiUrl;
      document.getElementById("upiPayWrap").style.display = "block";
    } else {
      document.getElementById("upiPayWrap").style.display = "none";
    }
    const tokenShareWrap = document.getElementById("tokenShareWrap");
    if (tokenShareWrap) {
      tokenShareWrap.style.display = shopConfig.shopEmail ? "block" : "none";
    }
    document.getElementById("orderFormWrap").style.display = "none";
    document.getElementById("tokenScreen").style.display = "block";
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Send to Shop Printer";
  }
});

document.getElementById("newOrderBtn").addEventListener("click", () => {
  document.getElementById("tokenScreen").style.display = "none";
  document.getElementById("orderFormWrap").style.display = "grid";
});

loadShopConfig();
renderIdPreview();
renderPassportPreview();

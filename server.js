const express = require("express");
const multer = require("multer");
const QRCode = require("qrcode");
const { PDFDocument } = require("pdf-lib");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3456;
const DATABASE_URL = String(process.env.DATABASE_URL || "").trim();
const dbPool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl:
        DATABASE_URL.includes("localhost") || DATABASE_URL.includes("127.0.0.1")
          ? false
          : { rejectUnauthorized: false },
    })
  : null;

const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const UPLOADS_DIR = path.join(ROOT_DIR, "uploads");
const LEGACY_CONFIG_PATH = path.join(ROOT_DIR, "shop-config.json");
const SHOPS_PATH = path.join(ROOT_DIR, "shops.json");
const AUTO_WIPE_MS = 30 * 60 * 1000; // 30 minutes
const ADMIN_PIN = String(process.env.ADMIN_PIN || "9494").trim();

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const DEFAULT_CONFIG = {
  shopName: "XeroSmart Print Desk",
  shopPhone: "",
  shopEmail: "",
  ownerPin: "1234",
  tagline: "Scan QR · Upload & Crop · Zero WhatsApp Clutter",
  bwPrice: 2,
  colorPrice: 10,
  duplexMultiplier: 1.8,
  idCardPrice: 10,
  passportSheetPrice: 40,
  upiId: "",
  autoDeleteAfterPrint: true,
  enablePassportMode: false,
};

function sanitizeShopId(raw) {
  const slug = String(raw || "default")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "default";
}

function loadShops() {
  try {
    if (fs.existsSync(SHOPS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SHOPS_PATH, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.default) {
        return parsed;
      }
      return { default: { ...DEFAULT_CONFIG }, ...parsed };
    }
    if (fs.existsSync(LEGACY_CONFIG_PATH)) {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_CONFIG_PATH, "utf8"));
      const initial = { default: { ...DEFAULT_CONFIG, ...legacy } };
      fs.writeFileSync(SHOPS_PATH, JSON.stringify(initial, null, 2), "utf8");
      return initial;
    }
  } catch (err) {
    console.error("Failed to load shops, using default:", err.message);
  }
  return { default: { ...DEFAULT_CONFIG } };
}

function saveShops(data) {
  fs.writeFileSync(SHOPS_PATH, JSON.stringify(data, null, 2), "utf8");
}

function dbRun(sql, params = []) {
  if (!dbPool) return;
  dbPool.query(sql, params).catch((err) => {
    console.error("PostgreSQL write error:", err.message);
  });
}

function dbUpsertShop(id, cfg) {
  saveShops(shops);
  dbRun(
    "INSERT INTO shops (id, config) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config",
    [id, JSON.stringify(cfg)]
  );
}

function dbDeleteShop(id) {
  saveShops(shops);
  dbRun("DELETE FROM shops WHERE id = $1", [id]);
  dbRun("DELETE FROM jobs WHERE shop_id = $1", [id]);
}

function dbUpsertJob(job) {
  dbRun(
    "INSERT INTO jobs (id, shop_id, data) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data",
    [job.id, job.shopId, JSON.stringify(job)]
  );
}

function dbDeleteJob(id) {
  dbRun("DELETE FROM jobs WHERE id = $1", [id]);
}

async function initDatabase() {
  if (!dbPool) return;
  await dbPool.query(`
    CREATE TABLE IF NOT EXISTS shops (
      id TEXT PRIMARY KEY,
      config JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await dbPool.query(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const shopRows = await dbPool.query("SELECT id, config FROM shops");
  for (const row of shopRows.rows) {
    shops[row.id] = { ...DEFAULT_CONFIG, ...row.config };
  }

  const jobRows = await dbPool.query("SELECT data FROM jobs ORDER BY created_at DESC LIMIT 500");
  for (const row of jobRows.rows) {
    const job = row.data;
    if (!job || !job.id) continue;
    const jobDir = path.join(UPLOADS_DIR, job.shopId || "default", job.id);
    if (!job.wiped && !fs.existsSync(jobDir)) {
      job.wiped = true;
      job.files = (job.files || []).map((f) => ({ ...f, url: null }));
    }
    jobs.push(job);
    const m = String(job.id).match(/^XS-(\d+)$/);
    if (m) nextTokenNum = Math.max(nextTokenNum, Number(m[1]) + 1);
  }
  console.log(`PostgreSQL connected: loaded ${shopRows.rows.length} shop(s), ${jobs.length} job(s).`);
}

let shops = loadShops();
let nextTokenNum = 101;
const jobs = [];
const sseClients = new Set(); // { res, shopId }

function getShopConfig(shopId) {
  const id = sanitizeShopId(shopId);
  if (!shops[id]) return null;
  return { ...DEFAULT_CONFIG, ...shops[id] };
}

function getLanIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    const lower = name.toLowerCase();
    if (lower.includes("vethernet") || lower.includes("wsl") || lower.includes("docker") || lower.includes("vmware")) {
      continue;
    }
    for (const addr of addrs) {
      if (addr.family === "IPv4" && !addr.internal) {
        candidates.push({ name: lower, ip: addr.address });
      }
    }
  }
  const wifi = candidates.find((c) => c.name.includes("wi-fi") || c.name.includes("wlan"));
  return (wifi || candidates[0] || { ip: "127.0.0.1" }).ip;
}

function buildShopUrls(req, shopId) {
  const id = sanitizeShopId(shopId);
  const lanIp = getLanIp();
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "http";
  const hostHeader = req.headers.host || `${lanIp}:${PORT}`;
  const isLocalhost = hostHeader.startsWith("localhost") || hostHeader.startsWith("127.0.0.1");
  const base = isLocalhost ? `http://${lanIp}:${PORT}` : `${proto}://${hostHeader}`;
  const scanPath = id === "default" ? "/scan" : `/s/${id}`;
  const deskPath = id === "default" ? "/" : `/desk/${id}`;
  return {
    lanIp,
    scanUrl: `${base}${scanPath}`,
    deskUrl: `${base}${deskPath}`,
  };
}

function broadcast(shopId, event, payload) {
  const id = sanitizeShopId(shopId);
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    if (client.shopId === id) {
      client.res.write(data);
    }
  }
}

function safeRemoveDir(dirPath) {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch (err) {
    console.error("Cleanup error:", err.message);
  }
}

async function countPdfPagesBuffer(buf) {
  try {
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
    return Math.max(1, doc.getPageCount());
  } catch {
    return 1;
  }
}

async function countPdfPagesFile(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    return await countPdfPagesBuffer(buf);
  } catch {
    return 1;
  }
}

// Periodic 30-minute auto-cleanup for abandoned/unwiped files
setInterval(() => {
  const cutoff = Date.now() - AUTO_WIPE_MS;
  for (const job of jobs) {
    if (!job.wiped && new Date(job.createdAt).getTime() < cutoff) {
      safeRemoveDir(path.join(UPLOADS_DIR, job.shopId, job.id));
      job.wiped = true;
      job.files = job.files.map((f) => ({ ...f, url: null }));
      dbUpsertJob(job);
      broadcast(job.shopId, "job:updated", job);
    }
  }
}, 5 * 60 * 1000).unref();

const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const shopId = sanitizeShopId(req.query.shopId || req.body?.shopId || "default");
    req.shopId = shopId;
    if (!req.jobToken) {
      req.jobToken = `XS-${nextTokenNum++}`;
    }
    const dir = path.join(UPLOADS_DIR, shopId, req.jobToken);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const clean = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    cb(null, `${Date.now()}-${clean}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024, files: 20 },
});
const memUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 20 },
});

function publicConfig(cfg) {
  const { ownerPin, ...safe } = { ...DEFAULT_CONFIG, ...cfg };
  return { ...safe, hasPin: Boolean(ownerPin) };
}

function isAuthorized(req, shopId) {
  const cfg = getShopConfig(shopId);
  if (!cfg || !cfg.ownerPin) return true;
  const provided = String(req.headers["x-shop-pin"] || req.query.pin || "").trim();
  return provided === String(cfg.ownerPin);
}

function requireShopPin(req, res, shopId) {
  if (!isAuthorized(req, shopId)) {
    res.status(401).json({ error: "Invalid or missing Shop PIN", pinRequired: true });
    return false;
  }
  return true;
}

app.use(express.json());
app.use(express.static(PUBLIC_DIR, { index: false }));
app.use("/uploads/:shopId", (req, res, next) => {
  const shopId = sanitizeShopId(req.params.shopId);
  if (!requireShopPin(req, res, shopId)) return;
  if (req.query.download === "1") {
    const rawName = String(req.query.name || path.basename(req.path || "file")).replace(/[^a-zA-Z0-9._ -]/g, "_");
    res.setHeader("Content-Disposition", `attachment; filename="${rawName || "file"}"`);
  }
  express.static(path.join(UPLOADS_DIR, shopId))(req, res, next);
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "portal.html"));
});

app.get("/admin", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});

app.get("/desk/:shopId", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

function requireAdmin(req, res) {
  const provided = String(req.headers["x-admin-pin"] || req.query.adminPin || "").trim();
  if (provided !== ADMIN_PIN) {
    res.status(401).json({ error: "Invalid Founder Admin PIN" });
    return false;
  }
  return true;
}

app.post("/api/admin/verify", (req, res) => {
  const pin = String(req.body?.pin || "").trim();
  if (pin !== ADMIN_PIN) return res.status(401).json({ error: "Incorrect Founder Admin PIN" });
  res.json({ ok: true });
});

app.get("/api/admin/overview", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const shopList = Object.entries(shops)
    .filter(([id, cfg]) => !(id === "default" && !cfg.shopPhone && cfg.shopName === DEFAULT_CONFIG.shopName && jobs.every((j) => j.shopId !== "default")))
    .map(([id, rawCfg]) => {
      const cfg = { ...DEFAULT_CONFIG, ...rawCfg };
      const shopJobs = jobs.filter((j) => j.shopId === id);
      const waitingCount = shopJobs.filter((j) => j.status !== "printed").length;
      const printedCount = shopJobs.filter((j) => j.status === "printed").length;
      const revenue = shopJobs.reduce((sum, j) => sum + (Number(j.estimatedPrice) || 0), 0);
      const urls = buildShopUrls(req, id);
      return {
        id,
        shopName: cfg.shopName,
        shopPhone: cfg.shopPhone || "",
        shopEmail: cfg.shopEmail || "",
        bwPrice: cfg.bwPrice,
        colorPrice: cfg.colorPrice,
        idCardPrice: cfg.idCardPrice,
        passportSheetPrice: cfg.passportSheetPrice,
        waitingCount,
        printedCount,
        revenue,
        deskUrl: urls.deskUrl,
        scanUrl: urls.scanUrl,
        createdAt: cfg.createdAt || null,
      };
    });

  const totals = shopList.reduce(
    (acc, s) => {
      acc.totalShops += 1;
      acc.totalWaiting += s.waitingCount;
      acc.totalPrinted += s.printedCount;
      acc.totalRevenue += s.revenue;
      return acc;
    },
    { totalShops: 0, totalWaiting: 0, totalPrinted: 0, totalRevenue: 0 }
  );

  res.json({ totals, shops: shopList });
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, storage: dbPool ? "postgres" : "json" });
});

app.delete("/api/admin/shops/:shopId", (req, res) => {
  if (!requireAdmin(req, res)) return;
  const id = sanitizeShopId(req.params.shopId);
  if (!shops[id]) return res.status(404).json({ error: "Shop not found" });
  delete shops[id];
  dbDeleteShop(id);
  safeRemoveDir(path.join(UPLOADS_DIR, id));
  for (let i = jobs.length - 1; i >= 0; i -= 1) {
    if (jobs[i].shopId === id) jobs.splice(i, 1);
  }
  res.json({ ok: true });
});

app.get(["/scan", "/s/:shopId"], (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "customer.html"));
});

app.get("/api/shops", (_req, res) => {
  const list = Object.entries(shops).map(([id, cfg]) => ({
    id,
    shopName: cfg.shopName,
    shopPhone: cfg.shopPhone || "",
  }));
  res.json({ shops: list });
});

app.post("/api/auth/lookup", (req, res) => {
  const query = String(req.body?.query || "").trim().toLowerCase();
  const pin = String(req.body?.pin || "").trim();
  if (!query || !pin) {
    return res.status(400).json({ error: "Enter your Shop Phone / Name and PIN." });
  }
  const cleanDigits = query.replace(/\D+/g, "");
  for (const [id, rawCfg] of Object.entries(shops)) {
    const cfg = { ...DEFAULT_CONFIG, ...rawCfg };
    const nameMatch = cfg.shopName.toLowerCase() === query || id === sanitizeShopId(query);
    const phoneDigits = String(cfg.shopPhone || "").replace(/\D+/g, "");
    const phoneMatch = cleanDigits.length >= 6 && phoneDigits.endsWith(cleanDigits);
    if (nameMatch || phoneMatch) {
      if (!cfg.ownerPin || String(cfg.ownerPin) === pin) {
        return res.json({ ok: true, shopId: id, shopName: cfg.shopName });
      }
      return res.status(401).json({ error: "Incorrect Shop PIN." });
    }
  }
  return res.status(404).json({ error: "No shop found with that phone number or name." });
});

app.post("/api/shops", (req, res) => {
  const rawName = String(req.body.shopName || "").trim();
  if (!rawName) return res.status(400).json({ error: "Shop name is required." });

  let shopId = sanitizeShopId(req.body.shopId || rawName);
  if (shops[shopId]) {
    shopId = `${shopId}-${Math.floor(100 + Math.random() * 900)}`;
  }

  shops[shopId] = {
    ...DEFAULT_CONFIG,
    shopName: rawName.slice(0, 80),
    shopPhone: String(req.body.shopPhone || "").trim().slice(0, 30),
    shopEmail: String(req.body.shopEmail || "").trim().slice(0, 120),
    ownerPin: String(req.body.ownerPin || "1234").trim().slice(0, 12) || "1234",
    bwPrice: Number(req.body.bwPrice) || DEFAULT_CONFIG.bwPrice,
    colorPrice: Number(req.body.colorPrice) || DEFAULT_CONFIG.colorPrice,
    idCardPrice: Number(req.body.idCardPrice) || DEFAULT_CONFIG.idCardPrice,
    createdAt: new Date().toISOString(),
  };
  dbUpsertShop(shopId, shops[shopId]);

  const urls = buildShopUrls(req, shopId);
  res.status(201).json({ ok: true, shopId, config: publicConfig(shops[shopId]), ...urls });
});

app.post("/api/auth/verify", (req, res) => {
  const shopId = sanitizeShopId(req.body?.shopId || req.query.shopId || "default");
  const cfg = getShopConfig(shopId);
  if (!cfg) return res.status(404).json({ error: "Shop not found" });
  if (!cfg.ownerPin || String(req.body?.pin || "").trim() === String(cfg.ownerPin)) {
    return res.json({ ok: true, shopId });
  }
  return res.status(401).json({ ok: false, error: "Incorrect Shop PIN" });
});

app.get("/api/config", (req, res) => {
  const shopId = sanitizeShopId(req.query.shopId || "default");
  const config = getShopConfig(shopId);
  if (!config) return res.status(404).json({ error: "Shop not found" });
  const urls = buildShopUrls(req, shopId);
  res.json({ shopId, config: publicConfig(config), port: PORT, ...urls });
});

app.put("/api/config", (req, res) => {
  const shopId = sanitizeShopId(req.query.shopId || req.body?.shopId || "default");
  if (!shops[shopId]) return res.status(404).json({ error: "Shop not found" });
  if (!requireShopPin(req, res, shopId)) return;

  const allowed = [
    "shopName",
    "shopPhone",
    "shopEmail",
    "tagline",
    "bwPrice",
    "colorPrice",
    "duplexMultiplier",
    "idCardPrice",
    "passportSheetPrice",
    "upiId",
    "autoDeleteAfterPrint",
    "enablePassportMode",
  ];
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      shops[shopId][key] = req.body[key];
    }
  }
  if (typeof req.body.newPin === "string" && req.body.newPin.trim()) {
    shops[shopId].ownerPin = req.body.newPin.trim().slice(0, 12);
  }
  dbUpsertShop(shopId, shops[shopId]);
  const safeCfg = publicConfig(shops[shopId]);
  broadcast(shopId, "config:updated", safeCfg);
  res.json({ ok: true, shopId, config: safeCfg });
});

app.get("/api/qr", async (req, res) => {
  try {
    const shopId = sanitizeShopId(req.query.shopId || "default");
    const { scanUrl } = buildShopUrls(req, shopId);
    const targetUrl = req.query.url || scanUrl;
    const dataUrl = await QRCode.toDataURL(targetUrl, {
      width: 512,
      margin: 2,
      color: { dark: "#0f172a", light: "#ffffff" },
    });
    res.json({ url: targetUrl, dataUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/inspect-pdf", memUpload.array("files", 20), async (req, res) => {
  const results = [];
  let totalPages = 0;
  for (const file of req.files || []) {
    const pages = file.mimetype === "application/pdf" ? await countPdfPagesBuffer(file.buffer) : 1;
    totalPages += pages;
    results.push({ name: file.originalname, pages });
  }
  res.json({ totalPages, files: results });
});

app.get("/api/events", (req, res) => {
  const shopId = sanitizeShopId(req.query.shopId || "default");
  if (!requireShopPin(req, res, shopId)) return;
  const config = publicConfig(getShopConfig(shopId) || DEFAULT_CONFIG);
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const shopJobs = jobs.filter((j) => j.shopId === shopId);
  res.write(`event: init\ndata: ${JSON.stringify({ shopId, jobs: shopJobs, config })}\n\n`);
  const client = { res, shopId };
  sseClients.add(client);
  req.on("close", () => sseClients.delete(client));
});

app.get("/api/jobs", (req, res) => {
  const shopId = sanitizeShopId(req.query.shopId || "default");
  if (!requireShopPin(req, res, shopId)) return;
  res.json({ jobs: jobs.filter((j) => j.shopId === shopId) });
});

app.post("/api/jobs", upload.array("files", 20), async (req, res) => {
  const shopId = req.shopId || sanitizeShopId(req.query.shopId || req.body?.shopId || "default");
  const token = req.jobToken || `XS-${nextTokenNum++}`;

  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: "Please attach at least one image or PDF." });
  }

  let totalPages = 0;
  const files = [];
  for (const f of req.files) {
    const pageCount = f.mimetype === "application/pdf" ? await countPdfPagesFile(f.path) : 1;
    totalPages += pageCount;
    files.push({
      name: f.originalname,
      mimetype: f.mimetype,
      size: f.size,
      pages: pageCount,
      url: `/uploads/${shopId}/${token}/${f.filename}`,
    });
  }

  const job = {
    id: token,
    shopId,
    customerName: (req.body.customerName || "Walk-in Customer").trim().slice(0, 60),
    customerEmail: (req.body.customerEmail || "").trim().slice(0, 120),
    mode: req.body.mode || "document",
    colorMode: req.body.colorMode || "bw",
    sides: req.body.sides || "single",
    copies: Math.max(1, Math.min(100, Number(req.body.copies) || 1)),
    pages: Math.max(1, Number(req.body.pages) || totalPages),
    estimatedPrice: Number(req.body.estimatedPrice) || 0,
    notes: (req.body.notes || "").trim().slice(0, 300),
    files,
    status: "queued",
    wiped: false,
    createdAt: new Date().toISOString(),
  };

  jobs.unshift(job);
  dbUpsertJob(job);
  broadcast(shopId, "job:created", job);
  res.status(201).json({ ok: true, job });
});

app.patch("/api/jobs/:id", (req, res) => {
  const job = jobs.find((j) => j.id === req.params.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  if (!requireShopPin(req, res, job.shopId)) return;

  const cfg = getShopConfig(job.shopId) || DEFAULT_CONFIG;
  if (req.body.status) {
    job.status = req.body.status;
  }
  if (job.status === "printed" && cfg.autoDeleteAfterPrint && !job.wiped) {
    safeRemoveDir(path.join(UPLOADS_DIR, job.shopId, job.id));
    job.wiped = true;
    job.files = job.files.map((f) => ({ ...f, url: null }));
  }

  dbUpsertJob(job);
  broadcast(job.shopId, "job:updated", job);
  res.json({ ok: true, job });
});

app.delete("/api/jobs/:id", (req, res) => {
  const idx = jobs.findIndex((j) => j.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: "Job not found" });
  if (!requireShopPin(req, res, jobs[idx].shopId)) return;
  const [removed] = jobs.splice(idx, 1);
  safeRemoveDir(path.join(UPLOADS_DIR, removed.shopId, removed.id));
  dbDeleteJob(removed.id);
  broadcast(removed.shopId, "job:deleted", { id: removed.id });
  res.json({ ok: true });
});

initDatabase()
  .catch((err) => {
    console.error("Database init warning (continuing with local JSON):", err.message);
  })
  .finally(() => {
    app.listen(PORT, "0.0.0.0", () => {
      const lanIp = getLanIp();
      console.log(`XeroSmart Multi-Shop running:`);
      console.log(`  Storage   : ${dbPool ? "PostgreSQL" : "Local JSON"}`);
      console.log(`  Shop Desk : http://localhost:${PORT}`);
      console.log(`  Phone QR  : http://${lanIp}:${PORT}/scan`);
    });
  });

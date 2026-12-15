// Strategy Arena - Zero-Dependency Local LAN HTTP Server
// Built-ins only: http, fs, path, os, url. Listens on 0.0.0.0:3895.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, 'web');
const DATA_DIR = path.resolve(__dirname, 'data');
const PROGRESS_FILE = path.join(DATA_DIR, 'progress.json');
const PROGRESS_BAK = path.join(DATA_DIR, 'progress.bak.json');
const PORT = Number(process.env.PORT || 3895);
const HOST = '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function createDefaultProfile() {
  return {
    schema_version: '1.0.0',
    updated_at: new Date().toISOString(),
    current_level: 1,
    unlocked_level: 1,
    streak: 0,
    total_rounds: 0,
    settings: {
      color_scheme: 'intl',
      show_hints: true,
      blind_mode_strict: true,
    },
    regime_mastery: {
      goldilocks: 50,
      reflation: 50,
      stagflation: 50,
      deflation_bust: 50,
      liquidity_crunch: 50,
      choppy_range: 50,
    },
    strategy_mastery: {
      cash_tbill: 50,
      classic_60_40: 50,
      all_weather: 50,
      tsmom: 50,
      turtle_breakout: 50,
      equity_value: 50,
      equity_momentum: 50,
      equity_quality: 50,
      low_beta_bab: 50,
      fx_carry: 50,
      mean_reversion: 50,
      overfit_micro_alpha: 50,
    },
    history: [],
  };
}

function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const candidates = [];
  const virtualRe = /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Loopback|ZeroTier|Tailscale|Clash|Mihomo|Meta|utun|tun/i;

  for (const [name, addrs] of Object.entries(nets)) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const ip = addr.address;
      if (ip.startsWith('169.254.')) continue;
      const isPrivate =
        ip.startsWith('192.168.') ||
        ip.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
      const priority =
        (virtualRe.test(name) ? 10 : 0) +
        (ip.startsWith('192.168.') ? 0 : isPrivate ? 1 : 5);
      candidates.push({ ip, name, priority });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  const urls = candidates.map((c) => `http://${c.ip}:${port}`);
  if (urls.length === 0) urls.push(`http://127.0.0.1:${port}`);
  return urls;
}

// ---------------- Minimal ISO/IEC 18004 QR Code Generator (V2/V3, ECC-L, Byte Mode) ----------------
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsEncode(data, ecCount) {
  let gen = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(gen.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], factor);
    }
    gen = next;
  }
  const rem = new Uint8Array(ecCount);
  for (const b of data) {
    const factor = b ^ rem[0];
    for (let i = 0; i < ecCount - 1; i++) rem[i] = rem[i + 1];
    rem[ecCount - 1] = 0;
    for (let i = 0; i < ecCount; i++) rem[i] ^= gfMul(gen[i + 1], factor);
  }
  return rem;
}

function encodeQrMatrix(text) {
  const bytes = Buffer.from(text, 'utf8');
  // Version 2-L: 25x25, 34 data codewords, 10 EC codewords (fits up to 32 bytes)
  // Version 3-L: 29x29, 55 data codewords, 15 EC codewords (fits up to 53 bytes)
  const ver = bytes.length <= 32 ? 2 : 3;
  const size = ver === 2 ? 25 : 29;
  const dataCW = ver === 2 ? 34 : 55;
  const ecCW = ver === 2 ? 10 : 15;
  const alignPos = ver === 2 ? 18 : 22;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  pushBits(0, Math.min(4, dataCW * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    codewords.push(b);
  }
  let padToggle = true;
  while (codewords.length < dataCW) {
    codewords.push(padToggle ? 0xec : 0x11);
    padToggle = !padToggle;
  }
  const ec = rsEncode(codewords, ecCW);
  const fullBits = [];
  for (const b of [...codewords, ...ec]) {
    for (let i = 7; i >= 0; i--) fullBits.push((b >>> i) & 1);
  }

  const mat = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setMod = (r, c, val, func = true) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    mat[r][c] = val ? 1 : 0;
    if (func) isFunc[r][c] = 1;
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setMod(r, c, inOuter && (onBorder || inCenter), true);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment pattern
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      setMod(alignPos + dr, alignPos + dc, dark, true);
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setMod(6, i, i % 2 === 0, true);
    setMod(i, 6, i % 2 === 0, true);
  }

  // Dark module & reserve format info
  setMod(size - 8, 8, 1, true);
  for (let i = 0; i < 9; i++) {
    if (!isFunc[8][i]) setMod(8, i, 0, true);
    if (!isFunc[i][8]) setMod(i, 8, 0, true);
  }
  for (let i = size - 8; i < size; i++) {
    if (!isFunc[8][i]) setMod(8, i, 0, true);
    if (!isFunc[i][8]) setMod(i, 8, 0, true);
  }

  // Place data bits with mask 0 ((r + c) % 2 === 0)
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (!isFunc[r][c]) {
          const bit = bitIdx < fullBits.length ? fullBits[bitIdx++] : 0;
          const masked = (r + c) % 2 === 0 ? bit ^ 1 : bit;
          mat[r][c] = masked;
        }
      }
    }
    upward = !upward;
  }

  // Format bits for ECC Level L (01) + Mask 0 (000) -> 0b111011111000100 (0x77C4)
  // ISO/IEC 18004: i=0 is MSB (bit 14), i=14 is LSB (bit 0)
  const fmt = 0x77c4;
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >>> (14 - i)) & 1;
    // Copy 1: around top-left finder
    if (i < 6) setMod(8, i, bit, true);
    else if (i === 6) setMod(8, 7, bit, true);
    else if (i === 7) setMod(8, 8, bit, true);
    else if (i === 8) setMod(7, 8, bit, true);
    else setMod(14 - i, 8, bit, true);

    // Copy 2: bottom-left (7 bits: i=0..6) & top-right (8 bits: i=7..14), preserving dark module at (size-8, 8)
    if (i < 7) setMod(size - 1 - i, 8, bit, true);
    else setMod(8, size - 15 + i, bit, true);
  }

  return mat;
}

function renderAsciiQr(text) {
  try {
    const mat = encodeQrMatrix(text);
    const size = mat.length;
    const quiet = 4;
    const total = size + quiet * 2;
    const get = (r, c) => {
      const mr = r - quiet;
      const mc = c - quiet;
      if (mr < 0 || mr >= size || mc < 0 || mc >= size) return 0;
      return mat[mr][mc] === 1 ? 1 : 0;
    };
    const lines = [];
    for (let r = 0; r < total; r += 2) {
      let line = '  ';
      for (let c = 0; c < total; c++) {
        const top = get(r, c);
        const bot = r + 1 < total ? get(r + 1, c) : 0;
        // Inverted for dark terminal: light quiet zone = white block, dark module = space
        if (!top && !bot) line += '█';
        else if (top && bot) line += ' ';
        else if (!top && bot) line += '▀';
        else line += '▄';
      }
      lines.push(line);
    }
    return lines.join('\n');
  } catch {
    return '  (QR 渲染跳过，请直接在手机浏览器输入上方 URL)';
  }
}

// ---------------- Persistence Helpers ----------------
function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readProgress() {
  ensureDataDir();
  if (!fs.existsSync(PROGRESS_FILE)) {
    return createDefaultProfile();
  }
  try {
    return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
  } catch {
    return createDefaultProfile();
  }
}

function writeProgressAtomic(profileObj) {
  ensureDataDir();
  const payload = {
    ...profileObj,
    updated_at: new Date().toISOString(),
  };
  const tmpFile = `${PROGRESS_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpFile, PROGRESS_FILE);
  return payload;
}

function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBodyJson(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw || '{}'));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// ---------------- HTTP Router ----------------
const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  // API Routes
  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      mode: 'lan-server',
      lan_urls: getLanUrls(PORT),
    });
  }

  if (pathname === '/api/progress' && req.method === 'GET') {
    return sendJson(res, 200, readProgress());
  }

  if (pathname === '/api/progress' && req.method === 'PUT') {
    try {
      const body = await readBodyJson(req);
      if (!body || typeof body !== 'object' || !body.regime_mastery) {
        return sendJson(res, 400, { ok: false, error: 'Invalid PlayerProfile payload' });
      }
      const saved = writeProgressAtomic(body);
      return sendJson(res, 200, { ok: true, updated_at: saved.updated_at });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/reset' && req.method === 'POST') {
    try {
      ensureDataDir();
      if (fs.existsSync(PROGRESS_FILE)) {
        fs.copyFileSync(PROGRESS_FILE, PROGRESS_BAK);
      }
      const fresh = writeProgressAtomic(createDefaultProfile());
      return sendJson(res, 200, fresh);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  // Static Files (strict path traversal guard)
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end('Method Not Allowed');
    return;
  }

  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(WEB_DIR, relPath);
  if (!fullPath.startsWith(WEB_DIR + path.sep) && fullPath !== WEB_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': ext === '.js' && relPath.includes('episodes.js') ? 'public, max-age=3600' : 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(fullPath).pipe(res);
});

server.listen(PORT, HOST, () => {
  const lanUrls = getLanUrls(PORT);
  const primaryUrl = lanUrls[0];
  console.log('\n======================================================');
  console.log('  Strategy Arena · 局域网手机训练场已启动');
  console.log('======================================================');
  console.log(`  本机访问 : http://127.0.0.1:${PORT}`);
  for (const u of lanUrls) {
    console.log(`  手机访问 : ${u}`);
  }
  console.log('------------------------------------------------------');
  console.log('  手机同一 Wi-Fi 下扫码直开（微信/系统相机）：\n');
  console.log(renderAsciiQr(primaryUrl));
  console.log('\n======================================================\n');
});

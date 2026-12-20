// Zero-dependency ISO/IEC 18004 Byte-mode QR Code encoder (Versions 1..10, ECC-L)
// rendered as a strict-CSP-safe inline SVG (single <path>, zero inline style=).

// Version specs for Error Correction Level L: [totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCenters]
const VERSION_SPECS = [
  null,
  [26, 7, 1, 19, 0, 0, []],
  [44, 10, 1, 34, 0, 0, [6, 18]],
  [70, 15, 1, 55, 0, 0, [6, 22]],
  [100, 20, 1, 80, 0, 0, [6, 26]],
  [134, 26, 1, 108, 0, 0, [6, 30]],
  [172, 18, 2, 68, 0, 0, [6, 34]],
  [196, 20, 2, 78, 0, 0, [6, 22, 38]],
  [242, 24, 2, 97, 0, 0, [6, 24, 42]],
  [292, 30, 2, 116, 0, 0, [6, 26, 46]],
  [346, 18, 2, 68, 2, 69, [6, 28, 50]],
];

// GF(256) lookup tables for primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsGenerator(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i++) rem[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return rem;
}

function toUtf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str || ''));
  const s = unescape(encodeURIComponent(String(str || '')));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function pickVersion(byteLen) {
  for (let v = 1; v < VERSION_SPECS.length; v++) {
    const [, , g1b, g1d, g2b, g2d] = VERSION_SPECS[v];
    const dataBytes = g1b * g1d + g2b * g2d;
    const countBits = v >= 10 ? 16 : 8;
    const capacityBits = dataBytes * 8;
    if (4 + countBits + byteLen * 8 <= capacityBits) return v;
  }
  return -1;
}

function encodeDataCodewords(bytes, version) {
  const [, , g1b, g1d, g2b, g2d] = VERSION_SPECS[version];
  const totalData = g1b * g1d + g2b * g2d;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  // Mode 0100 (Byte), char count (8 bits for v1..9, 16 bits for v10)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalData * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(totalData);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    out[idx++] = byte;
  }
  const pad = [0xec, 0x11];
  let p = 0;
  while (idx < totalData) out[idx++] = pad[p++ & 1];
  return out;
}

function interleaveCodewords(data, version) {
  const [totalCw, ecPerBlock, g1b, g1d, g2b, g2d] = VERSION_SPECS[version];
  const blocks = [];
  const ecs = [];
  let offset = 0;
  for (let i = 0; i < g1b; i++) {
    const slice = data.subarray(offset, offset + g1d);
    offset += g1d;
    blocks.push(slice);
    ecs.push(rsRemainder(slice, ecPerBlock));
  }
  for (let i = 0; i < g2b; i++) {
    const slice = data.subarray(offset, offset + g2d);
    offset += g2d;
    blocks.push(slice);
    ecs.push(rsRemainder(slice, ecPerBlock));
  }
  const out = new Uint8Array(totalCw);
  let k = 0;
  const maxDataLen = Math.max(g1d, g2d);
  for (let col = 0; col < maxDataLen; col++) {
    for (const blk of blocks) if (col < blk.length) out[k++] = blk[col];
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (const ec of ecs) out[k++] = ec[col];
  }
  return out;
}

function formatBits(mask) {
  // ECC Level L = 01
  const data = (0b01 << 3) | (mask & 7);
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version) {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if (rem & (1 << i)) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

const MASK_FNS = [
  (r, c) => ((r + c) & 1) === 0,
  (r) => (r & 1) === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (((r >> 1) + Math.floor(c / 3)) & 1) === 0,
  (r, c) => ((r * c) & 1) + ((r * c) % 3) === 0,
  (r, c) => ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0,
  (r, c) => ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0,
];

function buildBaseGrid(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        setFunc(r, c, inOuter && (inBorder || inCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, (i & 1) === 0);
    setFunc(i, 6, (i & 1) === 0);
  }

  // Alignment patterns
  const centers = VERSION_SPECS[version][6];
  for (const r0 of centers) {
    for (const c0 of centers) {
      if ((r0 < 9 && c0 < 9) || (r0 < 9 && c0 > size - 10) || (r0 > size - 10 && c0 < 9)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(r0 + dr, c0 + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
    setFunc(size - 1 - i, 8, false);
  }
  setFunc(size - 8, 8, true);

  // Version info for v >= 7
  if (version >= 7) {
    const vBits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >>> i) & 1);
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFunc(r, c, bit);
      setFunc(c, r, bit);
    }
  }

  return { size, modules, isFunc };
}

function applyFormat(modules, size, mask) {
  const bits = formatBits(mask);
  const bit = (i) => (bits >>> i) & 1;
  // Horizontal top-left + top-right
  for (let i = 0; i <= 5; i++) modules[8][i] = bit(14 - i);
  modules[8][7] = bit(8);
  modules[8][8] = bit(7);
  modules[7][8] = bit(6);
  for (let i = 0; i <= 5; i++) modules[5 - i][8] = bit(5 - i);
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bit(i);
  for (let i = 0; i < 7; i++) modules[size - 7 + i][8] = bit(14 - i);
}

function penaltyScore(modules, size) {
  let score = 0;
  // Rule 1: adjacent runs >= 5
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0], runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) runLen++;
      else { if (runLen >= 5) score += 3 + (runLen - 5); runColor = modules[r][c]; runLen = 1; }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c], runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) runLen++;
      else { if (runLen >= 5) score += 3 + (runLen - 5); runColor = modules[r][c]; runLen = 1; }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 4: dark/light balance
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += modules[r][c];
  const pct = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function encodeQrMatrix(text) {
  const bytes = toUtf8Bytes(text);
  const version = pickVersion(bytes.length);
  if (version < 0) return null;
  const data = encodeDataCodewords(bytes, version);
  const codewords = interleaveCodewords(data, version);
  const { size, modules: base, isFunc } = buildBaseGrid(version);

  // Place data bits in standard zig-zag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = (((size - 1 - right) >> 1) & 1) === 0;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        const b = bitIdx < totalBits ? (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1 : 0;
        base[r][c] = b;
        bitIdx++;
      }
    }
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = null;
  for (let mask = 0; mask < 8; mask++) {
    const fn = MASK_FNS[mask];
    const cand = base.map((row, r) => {
      const copy = row.slice();
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && fn(r, c)) copy[c] ^= 1;
      }
      return copy;
    });
    applyFormat(cand, size, mask);
    const sc = penaltyScore(cand, size);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestModules = cand;
    }
  }

  return { version, size, mask: bestMask, modules: bestModules };
}

export function renderQrSvg(text, { label = 'Scan QR code', className = 'remote-qr-svg', quiet = 4 } = {}) {
  const qr = encodeQrMatrix(text);
  if (!qr) return '';
  const total = qr.size + quiet * 2;
  const parts = [];
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c]) parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
    }
  }
  const safeLabel = String(label || 'QR code').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const safeCls = String(className || 'remote-qr-svg').replace(/[^a-z0-9 _-]/gi, '');
  return `<svg class="${safeCls}" viewBox="0 0 ${total} ${total}" role="img" aria-label="${safeLabel}" shape-rendering="crispEdges">`
    + `<rect class="qr-bg" width="${total}" height="${total}" rx="2"/>`
    + `<path class="qr-fg" d="${parts.join('')}"/>`
    + '</svg>';
}

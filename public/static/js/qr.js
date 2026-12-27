// Pure-JS ISO/IEC 18004 QR Code SVG renderer (Byte mode, Versions 1..10, EC Level M)
// Zero external CDN dependencies so it operates cleanly under strict 'self' CSP and offline.

import { escapeHtml } from "./api.js";

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// Version 1..10 specs for Error Correction Level M
// [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, remainderBits, alignCoords]
const QR_M_SPECS = [
  [1, 26, 10, 1, 16, 0, 0, 0, []],
  [2, 44, 16, 1, 28, 0, 0, 7, [6, 18]],
  [3, 70, 26, 1, 44, 0, 0, 7, [6, 22]],
  [4, 100, 18, 2, 32, 0, 0, 7, [6, 26]],
  [5, 134, 24, 2, 43, 0, 0, 7, [6, 30]],
  [6, 172, 16, 4, 27, 0, 0, 7, [6, 34]],
  [7, 196, 18, 4, 31, 0, 0, 0, [6, 22, 38]],
  [8, 242, 22, 2, 38, 2, 39, 0, [6, 24, 42]],
  [9, 292, 22, 3, 36, 2, 37, 0, [6, 26, 46]],
  [10, 346, 26, 4, 43, 1, 44, 0, [6, 28, 50]],
];

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r, _c) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function computeFormatBits(maskIdx) {
  // EC Level M = 00
  const data = (0b00 << 3) | (maskIdx & 0x7);
  let rem = data << 10;
  const poly = 0x537;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 12);
    }
  }
  return (version << 12) | rem;
}

function encodeDataBits(bytes, spec) {
  const [version, , , g1Blocks, g1Data, g2Blocks, g2Data] = spec;
  const totalDataBytes = g1Blocks * g1Data + g2Blocks * g2Data;
  const totalDataBits = totalDataBytes * 8;
  const bits = [];

  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };

  // Byte mode indicator 0100
  pushBits(0b0100, 4);
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }

  // Terminator
  const termLen = Math.min(4, totalDataBits - bits.length);
  pushBits(0, termLen);

  // Byte-align
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  // Pad codewords 0xEC / 0x11
  const out = new Uint8Array(totalDataBytes);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let b = 0;
    for (let bit = 0; bit < 8; bit += 1) {
      b = (b << 1) | bits[i * 8 + bit];
    }
    out[i] = b;
  }
  let padToggle = true;
  for (let i = bits.length / 8; i < totalDataBytes; i += 1) {
    out[i] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }
  return out;
}

function buildCodewordBitStream(dataBytes, spec) {
  const [, , ecLen, g1Blocks, g1Data, g2Blocks, g2Data, remainderBits] = spec;
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let i = 0; i < g1Blocks; i += 1) {
    const blk = dataBytes.slice(offset, offset + g1Data);
    offset += g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecLen));
  }
  for (let i = 0; i < g2Blocks; i += 1) {
    const blk = dataBytes.slice(offset, offset + g2Data);
    offset += g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecLen));
  }

  const stream = [];
  const pushByte = (b) => {
    for (let bit = 7; bit >= 0; bit -= 1) {
      stream.push((b >> bit) & 1);
    }
  };

  const maxDataLen = Math.max(g1Data, g2Data);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) pushByte(blk[i]);
    }
  }
  for (let i = 0; i < ecLen; i += 1) {
    for (const blk of ecBlocks) {
      pushByte(blk[i]);
    }
  }
  for (let i = 0; i < remainderBits; i += 1) {
    stream.push(0);
  }
  return stream;
}

function buildMatrixForSpec(bitStream, spec) {
  const [version, , , , , , , , alignCoords] = spec;
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    modules[r][c] = dark ? 1 : 0;
    isFunction[r][c] = 1;
  };

  const placeFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      const r = top + dr;
      if (r < 0 || r >= size) continue;
      for (let dc = -1; dc <= 7; dc += 1) {
        const c = left + dc;
        if (c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, dark);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns
  for (const rCenter of alignCoords) {
    for (const cCenter of alignCoords) {
      if (isFunction[rCenter][cCenter]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(rCenter + dr, cCenter + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    if (!isFunction[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunction[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Dark module
  setFunc(4 * version + 9, 8, true);

  // Reserve format info cells
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      isFunction[8][i] = 1;
      isFunction[i][8] = 1;
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    isFunction[8][i] = 1;
    if (i >= size - 7) isFunction[i][8] = 1;
  }

  // Reserve version info cells (V >= 7)
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = Boolean((vBits >> i) & 1);
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  // Place data bits
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = right - dx;
        if (!isFunction[r][c]) {
          modules[r][c] = bitIdx < bitStream.length ? bitStream[bitIdx] : 0;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks and apply best
  let bestMask = 0;
  let bestPenalty = Infinity;
  for (let m = 0; m < 8; m += 1) {
    const masked = applyMaskAndFormat(modules, isFunction, size, m);
    const penalty = evaluatePenalty(masked, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = m;
    }
  }

  return applyMaskAndFormat(modules, isFunction, size, bestMask);
}

function applyMaskAndFormat(baseModules, isFunction, size, maskIdx) {
  const fn = MASK_FNS[maskIdx];
  const grid = Array.from({ length: size }, (_, r) => {
    const row = new Uint8Array(size);
    for (let c = 0; c < size; c += 1) {
      row[c] = isFunction[r][c] ? baseModules[r][c] : baseModules[r][c] ^ (fn(r, c) ? 1 : 0);
    }
    return row;
  });

  const fmt = computeFormatBits(maskIdx);
  for (let i = 0; i <= 5; i += 1) {
    grid[8][i] = (fmt >> i) & 1;
    grid[size - 1 - i][8] = (fmt >> i) & 1;
  }
  grid[8][7] = (fmt >> 6) & 1;
  grid[size - 7][8] = (fmt >> 6) & 1;
  grid[8][8] = (fmt >> 7) & 1;
  grid[8][size - 8] = (fmt >> 7) & 1;
  grid[7][8] = (fmt >> 8) & 1;
  grid[8][size - 7] = (fmt >> 8) & 1;
  grid[size - 8][8] = 1;
  for (let i = 9; i < 15; i += 1) {
    grid[14 - i][8] = (fmt >> i) & 1;
    grid[8][size - 15 + i] = (fmt >> i) & 1;
  }
  return grid;
}

function evaluatePenalty(grid, size) {
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in row/col
  for (let r = 0; r < size; r += 1) {
    let runColor = grid[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (grid[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = grid[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (grid[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: 1:1:3:1:1 finder-like patterns
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c <= size - 11; c += 1) {
      const rowSlice =
        (grid[r][c] << 10) |
        (grid[r][c + 1] << 9) |
        (grid[r][c + 2] << 8) |
        (grid[r][c + 3] << 7) |
        (grid[r][c + 4] << 6) |
        (grid[r][c + 5] << 5) |
        (grid[r][c + 6] << 4) |
        (grid[r][c + 7] << 3) |
        (grid[r][c + 8] << 2) |
        (grid[r][c + 9] << 1) |
        grid[r][c + 10];
      if (rowSlice === 0b10111010000 || rowSlice === 0b00001011101) penalty += 40;
    }
  }
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r <= size - 11; r += 1) {
      const colSlice =
        (grid[r][c] << 10) |
        (grid[r + 1][c] << 9) |
        (grid[r + 2][c] << 8) |
        (grid[r + 3][c] << 7) |
        (grid[r + 4][c] << 6) |
        (grid[r + 5][c] << 5) |
        (grid[r + 6][c] << 4) |
        (grid[r + 7][c] << 3) |
        (grid[r + 8][c] << 2) |
        (grid[r + 9][c] << 1) |
        grid[r + 10][c];
      if (colSlice === 0b10111010000 || colSlice === 0b00001011101) penalty += 40;
    }
  }

  // Rule 4: dark module ratio
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      darkCount += grid[r][c];
    }
  }
  const pct = (darkCount * 100) / (size * size);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function encodeQRMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  let selectedSpec = null;

  for (const spec of QR_M_SPECS) {
    const [version, , , g1Blocks, g1Data, g2Blocks, g2Data] = spec;
    const dataBitsCap = (g1Blocks * g1Data + g2Blocks * g2Data) * 8;
    const headerBits = 4 + (version >= 10 ? 16 : 8);
    if (headerBits + bytes.length * 8 <= dataBitsCap) {
      selectedSpec = spec;
      break;
    }
  }

  if (!selectedSpec) {
    throw new Error("QR payload exceeds Version 10-M capacity");
  }

  const dataBytes = encodeDataBits(bytes, selectedSpec);
  const bitStream = buildCodewordBitStream(dataBytes, selectedSpec);
  return buildMatrixForSpec(bitStream, selectedSpec);
}

export function renderQRPassSVG(token, size = 220) {
  const cleanToken = String(token || "");
  if (typeof window !== "undefined" && typeof window.qrcode === "function") {
    const qr = window.qrcode(0, "M");
    qr.addData(cleanToken);
    qr.make();

    const count = qr.getModuleCount();
    const margin = 4;
    const total = count + margin * 2;
    const rects = [];
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.isDark(r, c)) {
          rects.push(`<rect x="${c + margin}" y="${r + margin}" width="1" height="1"/>`);
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR Pass for ${escapeHtml(cleanToken)}">
      <rect width="${total}" height="${total}" fill="#ffffff"/>
      <g fill="#000000">${rects.join("")}</g>
    </svg>`;
  }

  const grid = encodeQRMatrix(cleanToken);
  const count = grid.length;
  const margin = 4;
  const total = count + margin * 2;
  const rects = [];

  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (grid[r][c]) {
        rects.push(`<rect x="${c + margin}" y="${r + margin}" width="1" height="1"/>`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR Pass for ${escapeHtml(cleanToken)}">
    <rect width="${total}" height="${total}" fill="#ffffff"/>
    <g fill="#000000">${rects.join("")}</g>
  </svg>`;
}

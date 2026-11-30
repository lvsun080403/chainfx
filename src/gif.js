/* ============================================================
   GIF89a 编码器（含调色板量化与 LZW）
   —— 无第三方依赖，输入 ImageData[]，输出 Blob
   ============================================================ */

export function encodeGIF(frames, w, h, delayMs = 80) {
  const palette = buildPalette();
  const lut = buildLUT(palette);
  const bytes = [];
  const push = (...b) => bytes.push(...b);
  const pushStr = (s) => { for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i)); };
  const u16 = (v) => { bytes.push(v & 255, (v >> 8) & 255); };

  pushStr('GIF89a');
  u16(w); u16(h);
  bytes.push(0xF7, 0, 0);            // GCT 256 色, 8bit 分辨率
  for (const c of palette) push(c[0], c[1], c[2]);

  // NETSCAPE 循环
  push(0x21, 0xFF, 0x0B); pushStr('NETSCAPE2.0');
  push(0x03, 0x01); u16(0); push(0x00);

  for (const img of frames) {
    push(0x21, 0xF9, 0x04, 0x00);
    u16(Math.max(2, Math.round(delayMs / 10)));
    push(0x00, 0x00);

    push(0x2C);
    u16(0); u16(0); u16(w); u16(h); push(0x00);

    const idx = new Uint8Array(w * h);
    const d = img.data;
    for (let i = 0, p = 0; i < idx.length; i++, p += 4) {
      const key = ((d[p] >> 3) << 10) | ((d[p + 1] >> 3) << 5) | (d[p + 2] >> 3);
      idx[i] = lut[key];
    }
    const data = lzwEncode(idx, 8);
    bytes.push(8);
    for (let i = 0; i < data.length; i += 255) {
      const chunk = data.slice(i, i + 255);
      bytes.push(chunk.length);
      for (const v of chunk) bytes.push(v);
    }
    bytes.push(0x00);
  }
  bytes.push(0x3B);
  return new Blob([new Uint8Array(bytes)], { type: 'image/gif' });
}

function buildPalette() {
  const p = [];
  for (let r = 0; r < 6; r++)
    for (let g = 0; g < 6; g++)
      for (let b = 0; b < 6; b++)
        p.push([r * 51, g * 51, b * 51]);
  for (let i = 0; i < 40; i++) {
    const v = Math.round((i / 39) * 255);
    p.push([v, v, v]);
  }
  while (p.length < 256) p.push([0, 0, 0]);
  return p.slice(0, 256);
}

function buildLUT(palette) {
  const lut = new Uint8Array(32768);
  for (let key = 0; key < 32768; key++) {
    const r = ((key >> 10) & 31) * 8 + 4;
    const g = ((key >> 5) & 31) * 8 + 4;
    const b = (key & 31) * 8 + 4;
    let best = 0, bd = 1e9;
    for (let i = 0; i < palette.length; i++) {
      const c = palette[i];
      const dr = r - c[0], dg = g - c[1], db = b - c[2];
      const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
      if (d < bd) { bd = d; best = i; if (d === 0) break; }
    }
    lut[key] = best;
  }
  return lut;
}

function lzwEncode(pixels, minCodeSize) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  const dict = new Map();
  const out = [];
  let acc = 0, bits = 0;

  const emit = (code) => {
    acc |= code << bits;
    bits += codeSize;
    while (bits >= 8) { out.push(acc & 255); acc >>= 8; bits -= 8; }
  };

  emit(clear);
  let prefix = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const k = pixels[i];
    const key = (prefix << 8) | k;
    const found = dict.get(key);
    if (found !== undefined) { prefix = found; continue; }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > (1 << codeSize) && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      dict.clear();
      next = eoi + 1;
      codeSize = minCodeSize + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) out.push(acc & 255);
  return new Uint8Array(out);
}

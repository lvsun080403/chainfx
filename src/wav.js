/* ============================================================
   WAV（16bit PCM 立体声）与下载工具
   ============================================================ */

export function encodeWAV(L, R, sr = 44100) {
  const n = L.length;
  const bytes = 44 + n * 4;
  const buf = new ArrayBuffer(bytes);
  const v = new DataView(buf);

  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF');
  v.setUint32(4, bytes - 8, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);       // PCM
  v.setUint16(22, 2, true);       // 立体声
  v.setUint32(24, sr, true);
  v.setUint32(28, sr * 4, true);  // byteRate
  v.setUint16(32, 4, true);       // blockAlign
  v.setUint16(34, 16, true);      // bits
  str(36, 'data');
  v.setUint32(40, n * 4, true);

  let o = 44;
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, L[i]));
    const r = Math.max(-1, Math.min(1, R[i]));
    v.setInt16(o, l < 0 ? l * 0x8000 : l * 0x7fff, true); o += 2;
    v.setInt16(o, r < 0 ? r * 0x8000 : r * 0x7fff, true); o += 2;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function canvasToBlob(canvas) {
  return new Promise((res) => canvas.toBlob(b => res(b), 'image/png'));
}

/** 把多帧 128×128 canvas 拼成横向精灵图 */
export function buildSheet(frames, w, h) {
  const c = document.createElement('canvas');
  c.width = w * frames.length;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#04060b';
  ctx.fillRect(0, 0, c.width, c.height);
  frames.forEach((f, i) => ctx.drawImage(f, i * w, 0));
  return c;
}

/** 单帧导出：黑底合成 */
export function flattenFrame(src, scale = 4) {
  const c = document.createElement('canvas');
  c.width = src.width * scale;
  c.height = src.height * scale;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#04060b';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

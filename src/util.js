/* 通用小工具：颜色、噪声、随机、格式化 */

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => t * t * (3 - 2 * t);

/** '#rrggbb' -> [r,g,b] */
export function hex2rgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mixRGB(a, b, t) {
  const u = clamp(t, 0, 1);
  return [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ];
}

export function rgba(c, a = 1) {
  return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
}

export function cssRgb(c) {
  return `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
}

/** 稳定二维哈希，返回 [0,1) */
export function hash2(x, y, s = 0) {
  let h = (x | 0) * 374761393 + (y | 0) * 668265263 + (s | 0) * 2147483647;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

/** 确定性随机数发生器（用于可复现的颗粒/错位/切片） */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fmtMs(ms) {
  return (Math.round(ms * 10) / 10).toFixed(ms < 10 ? 1 : 0);
}

export function clamp01(t) { return clamp(t, 0, 1); }

/** 二次贝塞尔求值 + 切线/法线 */
export function quadPoint(p0, c, p1, u) {
  const iu = 1 - u;
  const x = iu * iu * p0.x + 2 * iu * u * c.x + u * u * p1.x;
  const y = iu * iu * p0.y + 2 * iu * u * c.y + u * u * p1.y;
  let tx = 2 * iu * (c.x - p0.x) + 2 * u * (p1.x - c.x);
  let ty = 2 * iu * (c.y - p0.y) + 2 * u * (p1.y - c.y);
  const len = Math.hypot(tx, ty) || 1;
  tx /= len; ty /= len;
  return { x, y, tx, ty, nx: -ty, ny: tx };
}

export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

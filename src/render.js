/* ============================================================
   像素 VFX 渲染器（heat-field 管线）
   —— 学 Pixelfx / Scenario Pixel VFX Forge 的做法：
      每个图层（slash / ring / rays / burst / particles / flash）
      都往一张 float heat 场里"加热"，
      最后统一把 heat 量化成 6 档硬色带，再补外描边、抖动、杂点清理。
      —— 硬色带 + 硬边 + 逐帧独立可复现，才是"手绘像素特效"的观感。
   ============================================================ */

import { clamp, clamp01, hex2rgb, mixRGB, hash2, mulberry32 } from './util.js';
import { GOLD_PIXELS, GOLD_W, GOLD_H } from './golden.js';

/* 参考图逐像素采样缓存：o 是「左上→右下」的扫描权重，用来做扫出动画 */
let _goldCache = null;
function goldPixels() {
  if (_goldCache) return _goldCache;
  const den = GOLD_W * 0.55 + GOLD_H;
  _goldCache = GOLD_PIXELS.split(';').map(s => {
    const [x, y, b] = s.split(',').map(Number);
    return { x, y, b, o: (x * 0.55 + y) / den };
  });
  return _goldCache;
}

/* 前半段节奏曲线（front 版）：
   0.20 之前一律不扫（交给 chargeSpark 的起笔火星）；
   0.20–0.343 只放出 10%（引而不发，让观众以为还要再蓄一会儿）；
   0.343–0.46 把剩下 90% 一口气劈完（3–5 帧）。
   前后加速度比 ≈ 11:1 —— 速度差本身就是力量感，比任何发光/抖动都管用。 */
function frontSweep(P) {
  if (P < 0.20) return 0;
  const u = clamp01((P - 0.20) / 0.26);
  const base = 0.004;                               // 起手瞬间给一个最小可见量，避免出现空帧
  if (u < 0.55) return base + 0.10 * (u / 0.55);
  return 0.10 + 0.90 * Math.pow((u - 0.55) / 0.45, 1.55);
}

export const CANVAS = 128;
export const BANDS = 6;          // 色带档数（1..6，0 = 透明）

/* 4×4 Bayer 有序抖动矩阵 */
const BAYER = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

/* 命名色带：0 最暗 → 6 白热（末位永远是白，用于冲击闪） */
export const RAMPS = {
  slash: ['#141046', '#32176e', '#6d3fd8', '#2f8fe8', '#7fe3ff', '#d8f6ff', '#ffffff'],
  gold: ['#2a1204', '#6b2c06', '#b8620c', '#f0a02a', '#ffd166', '#fff0b8', '#ffffff'],
  fire: ['#1c0603', '#5c1505', '#a82d08', '#e8541a', '#ff8c2b', '#ffd166', '#fff4cf'],
  ice: ['#06182c', '#0d3350', '#166a94', '#31a8cc', '#7fe0f0', '#cdf6ff', '#ffffff'],
  thunder: ['#1a1030', '#3b1f6e', '#6b34b8', '#a86be8', '#d9b3ff', '#f0e0ff', '#ffffff'],
  void: ['#0a0614', '#221040', '#4a1f78', '#7a3fb0', '#b070e0', '#e0c0ff', '#ffffff'],
  mono: ['#0b0d12', '#262b36', '#4a5260', '#7d8797', '#b9c2d0', '#e8eef7', '#ffffff'],
};

/* 元素 → 色带 */
const ELEMENT_RAMP = {
  fire: 'fire',
  frost: 'ice',
  thunder: 'thunder',
  void: 'void',
};

/* 元素 → 描边底色（描边是画面最外一圈，必须跟元素同温） */
const ELEM_OUTLINE = {
  fire: [42, 8, 2],
  frost: [2, 18, 30],
  thunder: [16, 10, 42],
  void: [24, 6, 32],
};

/* 元素 → 质感：抖动幅度与整体增益的微差（冰干净、电噪声大、虚空更沉） */
const ELEM_TEXTURE = {
  fire: { dither: 0.38, gain: 1.02 },
  frost: { dither: 0.12, gain: 0.96 },
  thunder: { dither: 0.50, gain: 1.08 },
  void: { dither: 0.26, gain: 0.90 },
};

export class VfxRenderer {
  constructor(w = CANVAS, h = CANVAS) {
    this.w = w;
    this.h = h;
    this.heat = new Float32Array(w * h);
    this.canvas = document.createElement('canvas');
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.baseCache = new Map();
    this.cacheKey = '';
    this._fields = null;
    this._parts = null;
    this._partKey = '';
  }

  reset() { this.heat.fill(0); }

  /* ---------- 距离场：每条弧到像素的最近距离 + 弧参数 ----------
     scale 用于"闭合梭形"从中心张开的动画：几何场是静态的，
     缩放发生在建表阶段，12 帧各自一份，不重复计算。 */
  fieldFor(geom, st, scale = 1) {
    if (!geom._fields) geom._fields = new Map();
    const key = `${st.di}@${scale.toFixed(2)}`;
    if (geom._fields.has(key)) return geom._fields.get(key);

    const w = this.w, h = this.h;
    const d2arr = new Float32Array(w * h).fill(1e9);
    const uarr = new Float32Array(w * h);
    const sgn = new Int8Array(w * h);
    const pts = st.all || [];
    const R = st.w * 1.2 * scale + 5;
    const cx = 64, cy = 64;

    for (const p of pts) {
      const px = cx + (p.x - cx) * scale;
      const py = cy + (p.y - cy) * scale;
      const x0 = Math.max(0, Math.floor(px - R));
      const x1 = Math.min(w - 1, Math.ceil(px + R));
      const y0 = Math.max(0, Math.floor(py - R));
      const y1 = Math.min(h - 1, Math.ceil(py + R));
      for (let y = y0; y <= y1; y++) {
        const dy = y - py;
        for (let x = x0; x <= x1; x++) {
          const dx = x - px;
          const d2 = dx * dx + dy * dy;
          const i = y * w + x;
          if (d2 < d2arr[i]) {
            d2arr[i] = d2;
            uarr[i] = p.u;
            // 法向哪一侧：外凸(+1) / 内凹(-1)，剑气的外缘要更锐
            sgn[i] = (dx * p.nx + dy * p.ny) > 0 ? 1 : -1;
          }
        }
      }
    }
    const f = { d2: d2arr, u: uarr, sgn };
    geom._fields.set(key, f);
    return f;
  }

  /* ---------- 六层剑气（拖尾 / 刀光 / 粒子 / 残影 / 受击 / 速度） ----------
     按参考思路：一次挥砍拆成六个可独立调参的图层，叠在一起才有重量。 */
  bladeSlash(o = {}) {
    const P = o.P ?? 0.5;
    const gain = o.gain ?? 1;
    const step = o.step ?? 0;
    if (gain <= 0.02) return;

    const x0 = 16, y0 = 112, x1 = 112, y1 = 26;      // 左下 → 右上
    const dx = x1 - x0, dy = y1 - y0;
    const L = Math.hypot(dx, dy);
    const ux = dx / L, uy = dy / L;
    const nx = -uy, ny = ux;                          // 法线
    const prog = clamp01((P - 0.16) / 0.24);
    if (prog <= 0) return;
    const end = L * prog;
    const rnd = (i) => hash2(i, step, 77);

    // ① 拖尾：刀光后方铺开的淡带（越靠后越宽越淡）
    for (let k = 3; k >= 1; k--) {
      const w = k * 1.7, g = 0.24 / k;
      for (let s = 0; s <= end; s += 0.9) {
        const t = s / L;
        const x = x0 + ux * s, y = y0 + uy * s;
        this.setPx(x + nx * w, y + ny * w, g * (1 - t) * gain);
        this.setPx(x - nx * w, y - ny * w, g * (1 - t) * gain);
      }
    }

    // ② 残影：整体沿法线偏移的暗副本
    for (let k = 1; k <= 2; k++) {
      for (let s = 0; s <= end; s += 0.8) {
        const x = x0 + ux * s + nx * k * 2.4;
        const y = y0 + uy * s + ny * k * 2.4;
        this.setPx(x, y, (0.34 / k) * gain);
      }
    }

    // ③ 刀光：核心白线（3px，中心最亮，头部更亮）
    for (let s = 0; s <= end; s += 0.4) {
      const t = s / L;
      const head = 0.58 + 0.42 * Math.pow(t, 0.6);
      const x = x0 + ux * s, y = y0 + uy * s;
      this.setPx(x, y, head * gain);
      this.setPx(x + nx, y + ny, head * 0.62 * gain);
      this.setPx(x - nx, y - ny, head * 0.62 * gain);
      if ((Math.round(s) & 3) === 0) {
        this.setPx(x + nx * 2, y + ny * 2, head * 0.28 * gain);
        this.setPx(x - nx * 2, y - ny * 2, head * 0.28 * gain);
      }
    }

    // ④ 速度：三条平行细线，跟着刀光走
    const sp = clamp01((P - 0.24) / 0.2) * (P < 0.7 ? 1 : Math.max(0, 1 - (P - 0.7) / 0.25));
    if (sp > 0.02) {
      for (let k = -1; k <= 1; k++) {
        const off = k * 5;
        const len = end * (0.5 + 0.18 * Math.abs(k));
        for (let s = Math.max(0, end - len); s <= end; s += 0.9) {
          const x = x0 + ux * s + nx * off, y = y0 + uy * s + ny * off;
          this.setPx(x, y, 0.42 * sp * gain);
        }
      }
    }

    // ⑤ 受击：头部白闪
    const hit = clamp01((P - 0.38) / 0.1) * (1 - clamp01((P - 0.56) / 0.2));
    if (hit > 0.02) {
      const hx = x0 + ux * end, hy = y0 + uy * end;
      for (let d = -4; d <= 4; d++) {
        for (let e = -4; e <= 4; e++) {
          const r = Math.hypot(d, e) / 5;
          if (r < 1) this.setPx(hx + d, hy + e, (1 - r) * hit * gain);
        }
      }
    }

    // ⑥ 粒子：碎屑沿法线飞出、带一点下落
    if (P > 0.26) {
      const age = clamp01((P - 0.3) / 0.5);
      for (let k = 0; k < 22; k++) {
        const s = rnd(k) * end;
        const spread = (rnd(k + 40) - 0.5) * 7;
        const dist = 4 + age * 18 * rnd(k + 80);
        const x = x0 + ux * s + nx * (spread + dist * 0.8);
        const y = y0 + uy * s + ny * (spread + dist * 0.8) + age * 9;
        const v = (1 - age) * (0.7 + 0.3 * rnd(k + 120));
        if (v <= 0.05) continue;
        this.setPx(x, y, v * gain);
        if (rnd(k + 160) > 0.55) this.setPx(x + 1, y, v * 0.55 * gain);
      }
    }
  }

  /* ---------- 金色剑气：参考图逐像素复刻 ----------
     GOLD_PIXELS 是从参考图里按「暖色 + 亮度」筛出来的 1961 个像素，
     每个像素带 1..7 的档位。渲染时按 o（左上→右下）扫出，
     其余部分不动 —— 所以形状和参考图逐像素一致。 */
  goldenBurst(o = {}) {
    const P = o.P ?? 0.5;
    const gain = o.gain ?? 1;
    const step = o.step ?? 0;
    if (gain <= 0.02) return;
    const legacy = o.curve === 'legacy';
    // 旧曲线：0.10→0.50 线性扫出（匀速 = 没有加速度 = 没有力）
    // 新曲线：frontSweep()，蓄力 20% + 引而不发 10% + 一口气劈完 90%
    const sweep = legacy ? clamp01((P - 0.10) / 0.40) : frontSweep(P);
    // sweep 为 0 时一个像素都不该亮：边界像素的 o 恰好等于 O0，
    // 不早退的话它会以 1.12 的亮度常亮成一粒白点（蓄力段"无故冒白"的根源）
    if (sweep <= 0) return;
    const out = P > 0.82 ? 1 - (P - 0.82) / 0.18 : 1;
    const pix = goldPixels();
    // 关键：把扫出参数归一化到 GOLD_PIXELS 真实的 o 区间（0.1646 → 0.8823）。
    // 不归一化的话 sweep 前 16% 一个像素都点不亮 —— 前半段会整段空白。
    const O0 = 0.1646, O1 = 0.8823;
    const edge = legacy ? sweep * 1.04 : O0 + sweep * (O1 - O0);
    const tail = legacy ? 0 : 0.060;                // 刀锋后方的余辉宽度（归一化尺度）
    let head = null, headO = -1;
    const dxo = o.dx || 0, dyo = o.dy || 0;         // 残影副本整体位移
    for (let i = 0; i < pix.length; i++) {
      const p = pix[i];
      if (p.o > edge) continue;                     // 还没扫到
      const q = legacy ? sweep : (p.o - O0) / (O1 - O0);
      let v = (p.b / 7) * 1.12 * gain * out;
      if (tail > 0 && q <= sweep) {
        const d = sweep - q;
        v *= 1 + 0.55 * Math.exp(-d / tail);        // 刚扫过的地方过曝一点（别过曝成纯白，会丢金色层次）
      }
      this.setPx(p.x + dxo, p.y + dyo, v);
      if (q > headO) { headO = q; head = p; }
    }
    if (!legacy && head && sweep > 0.001 && sweep < 0.999 && !dxo && !dyo) {
      this.burstFront(head, sweep, gain, step);
    }
  }

  /* 爆发帧的"刀锋"：白热核 + 尾焰 + 两道气流线。
     三样都只在扫出瞬间存在，作用是把 3–5 帧里的位移读成「一次劈」而不是「慢慢长出来」。 */
  burstFront(head, sweep, gain, step) {
    const dx = 0.482, dy = 0.876;                   // o=(0.55x+y) 的梯度方向 = 扫出方向
    const hx = head.x, hy = head.y;
    const hot = 1.02 + 0.26 * Math.sin(Math.PI * clamp01(sweep));
    const R = 2 + Math.round(1.5 * clamp01(sweep * 2));   // 核半径 2 → 3
    // ① 白热核：实心 + 一圈羽化
    for (let a = -R; a <= R; a++) {
      for (let b = -R; b <= R; b++) {
        const r = Math.hypot(a, b) / (R + 1);
        if (r >= 1) continue;
        this.setPx(hx + a, hy + b, Math.pow(1 - r, 1.4) * hot * gain);
      }
    }
    // ② 尾焰：从核心沿反扫向拖出的渐隐线，长度随 sweep 增长（读作"越来越快"）
    const len = 4 + 13 * clamp01(sweep * 1.6);
    for (let s = 1; s < len; s += 0.5) {
      const f = 1 - s / len;
      const x = hx - dx * s, y = hy - dy * s;
      this.setPx(x, y, f * f * 0.85 * gain);
      this.setPx(x + 0.9, y - 0.45, f * f * 0.38 * gain);
      this.setPx(x - 0.9, y + 0.45, f * f * 0.26 * gain);
    }
    // ③ 气流线：两条与刀身平行、偏离刀锋的细线（沿扫向展开，且主要拖在刀锋后方）
    const wipe = clamp01((sweep - 0.15) / 0.35) * (1 - clamp01((sweep - 0.62) / 0.20));
    if (wipe > 0.02) {
      for (let k = 0; k < 2; k++) {
        const off = (k === 0 ? -6 : 5) + hash2(k, step, 91) * 2.5;
        const half = 18 + 22 * wipe;
        const a0 = -half, a1 = half * 0.55;       // 向后拉长、向前只留一截
        for (let s = a0; s <= a1; s += 0.8) {
          const f = (a1 - s) / (a1 - a0);          // 越靠近刀锋越暗 = 拖尾
          // 沿扫向 (dx,dy) 展开，垂直方向 (-dy,dx) 做偏移
          const x = hx + dx * s - dy * off;
          const y = hy + dy * s + dx * off;
          this.setPx(x, y, f * f * 0.52 * wipe * gain);
        }
      }
    }
  }

  /* ---------- 蓄力：只剩一颗烧红的火星 ----------
     0–0.20 段画面上不出现任何"图形"（早先的横线 / 压缩条纹 / 斜线会被读成准星或 HUD，
     那是 UI 语言，不是特效语言）。只留起笔点 (23,20) 一颗 2×2 的火星：
     三次心跳脉冲把亮度顶到 0.55，位置每帧抖 ±0.5px —— 读作"刀在颤"，
     其余全是黑场。黑场越长，第 18 帧那一下越响。
     mods.charge === 'none' 时连这颗火星也去掉，纯黑 8 帧。 */
  chargeSpark(o = {}) {
    const P = o.P ?? 0;
    const gain = o.gain ?? 1;
    const step = o.step ?? 0;
    const c = clamp01(P / 0.20);
    // 0.20 → 0.22 淡出，和"起手白热点"重叠一帧，避免蓄力结束时画面突然空掉
    const out = 1 - clamp01((P - 0.20) / 0.02);
    if (out <= 0) return;
    const G = gain * out;

    const cx = 23, cy = 20;                          // 斩击的起笔处
    const jit = (hash2(step, 3, 17) - 0.5) * 1.0;
    const beat = 0.35 + 0.65 * Math.pow(Math.abs(Math.sin(c * 9.42)), 3);
    const v = (0.45 + 0.55 * c) * beat * G;

    this.setPx(cx + jit, cy, v);
    this.setPx(cx + jit + 1, cy, v * 0.62);
    this.setPx(cx + jit, cy + 1, v * 0.50);
    this.setPx(cx + jit + 1, cy + 1, v * 0.34);

    // 最后 2 帧的过曝：把这颗火星顶白，作为起手前的"钉子"
    if (c > 0.86) {
      const w = (c - 0.86) / 0.14;
      this.setPx(cx + jit, cy, Math.max(v, w * 1.15) * G);
      this.setPx(cx + jit + 1, cy, Math.max(v, w * 0.95) * G);
    }
  }

  /* ---------- 元素视觉层 ----------
     四个元素不是"换个色带"：每个元素都有自己的物理语言。
       fire    沿刀轨撒火星（热）      frost   刀锋外侧结霜晶（冷、迟滞）
       thunder 随机跳变的电弧（脆）    void    像素被拽向中心（引力、吞噬） */
  elementField(id, o = {}) {
    const P = o.P ?? 0.5;
    const gain = o.gain ?? 1;
    const step = o.step ?? 0;
    const strokes = (o.frame && o.frame.strokes) || [];
    if (!strokes.length) return;

    if (id === 'fire') {
      const sparks = [];
      for (const st of strokes) {
        for (let n = 0; n < st.pts.length; n += 2) {
          const p = st.pts[n];
          const hv = hash2(n, step, 55);
          if (hv < 0.55) continue;
          const r = 1 + hash2(n, step, 57) * 2.2;
          const d = 1 + hash2(n, step, 59) * 7;
          sparks.push({
            x: p.x + p.nx * d, y: p.y + p.ny * d - (step % 5) * 0.8, r, v: 0.55 + hv * 0.5,
          });
        }
      }
      if (sparks.length) this.blobs(sparks, gain);
      return;
    }

    if (id === 'frost') {
      // 结霜：沿刀锋外侧结出 2×2 十字晶粒，越到后段越往下垂
      const droop = clamp01((P - 0.45) / 0.35) * 3;
      for (const st of strokes) {
        for (let n = 0; n < st.pts.length; n += 3) {
          const p = st.pts[n];
          const hv = hash2(n, step, 61);
          if (hv < 0.70) continue;
          const d = 2 + hash2(n, step, 63) * 5;
          const x = p.x + p.nx * d;
          const y = p.y + p.ny * d + droop;
          const v = (0.5 + hash2(n, step, 65) * 0.5) * gain;
          this.setPx(x, y, v);
          this.setPx(x + 1, y, v * 0.62);
          this.setPx(x, y + 1, v * 0.46);
        }
      }
      return;
    }

    if (id === 'thunder') {
      // 电弧：45% 的帧不出现（读作闪烁），出现时从刀锋甩出 2 条锯齿
      if (hash2(step, 3, 71) < 0.45) return;
      for (let b = 0; b < 2; b++) {
        const st = strokes[b % strokes.length];
        const idx = Math.floor(hash2(step, b, 73) * st.pts.length) % st.pts.length;
        const p = st.pts[idx];
        const len = 9 + hash2(step, b, 75) * 20;
        const ang = hash2(step, b, 77) * Math.PI * 2;
        let x = p.x, y = p.y;
        for (let s = 0; s < len; s++) {
          x += Math.cos(ang) * 1.15 + (hash2(s, step + b, 79) - 0.5) * 1.7;
          y += Math.sin(ang) * 1.15 + (hash2(s, step + b, 81) - 0.5) * 1.7;
          this.setPx(x, y, (0.85 - (s / len) * 0.45) * gain);
        }
      }
      return;
    }

    if (id === 'void') {
      // 引力：刀锋上的像素被拽向画面中心，拖出短迹（像被吸进去）
      for (const st of strokes) {
        for (let n = 0; n < st.pts.length; n += 4) {
          const p = st.pts[n];
          if (hash2(n, step, 83) < 0.68) continue;
          const dx = (64 - p.x) * 0.06;
          const dy = (64 - p.y) * 0.06;
          for (let s = 1; s <= 4; s++) {
            this.setPx(p.x + dx * s * 2, p.y + dy * s * 2, (0.55 - s * 0.1) * gain);
          }
        }
      }
      return;
    }
  }

  /* ---------- 剑围（旧方案，保留备用） ----------
     一条沿椭圆参数行走的发光带：4 层同心椭圆构成带宽，
     沿角度方向"头亮尾暗"，头部再压一个白热核。 */
  swordRing(o = {}) {
    const P = o.P ?? 0.5;
    const gain = o.gain ?? 1;
    const step = o.step ?? 0;
    if (gain <= 0.02) return;
    const sweep = clamp01((P - 0.14) / 0.30);
    if (sweep <= 0) return;
    const cx = 56, cy = 58;
    const R = 46, TH = 12;                       // 半径 / 半带宽
    const A = R, B = R;                          // 正圆（保留 A/B 供头部与地面环使用）
    const cosR = 1, sinR = 0;
    const a0 = -1.95;                            // 起笔：左上
    const a1 = a0 - sweep * 1.15 * Math.PI;      // 逆时针扫到右下

    /* 改为极坐标逐像素填充：r 落在 [R-TH, R+TH] 且角度在扫出区间内才画。
       这样得到的是实心带，不会出现"多层 1px 线"的条纹感。 */
    const TAU = Math.PI * 2;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const dx = x - cx, dy = y - cy;
        const r = Math.hypot(dx, dy);
        if (r < R - TH - 2 || r > R + TH + 2) continue;

        const raw = Math.atan2(dy, dx);
        // 把角度归一到 (a0-2π, a0]，避免 while 来回震荡
        const dAng = ((a0 - raw) % TAU + TAU) % TAU;
        const a = a0 - dAng;
        if (a < a1) continue;                       // 还没扫到这里
        const head = clamp01((a0 - a) / Math.max(0.001, a0 - a1));

        // 径向：中心最亮，两侧羽化
        const rad = (r - (R - TH)) / (2 * TH);      // 0 内 → 1 外
        const band = 1 - Math.abs(rad - 0.42) / 0.58;
        if (band <= 0) continue;

        // 角向：起笔淡、收尾亮，两端再收窄
        const taper = 0.55 + 0.45 * Math.sin(Math.PI * clamp(head, 0.02, 0.98));
        // 内侧（靠圆心）白热、外侧金色
        const side = rad < 0.30 ? 1.75 : 0.86;
        const v = Math.pow(band, 0.7) * (0.45 + 0.55 * Math.pow(head, 0.9)) * taper * side;
        this.setPx(x, y, v * gain);
      }
    }

    // 内圈正圆环：位置偏右下，穿过月牙收尾处（对齐参考图）
    const icx = cx + 34, icy = cy + 10, ir = 26;
    const ringIn = clamp01((P - 0.24) / 0.2);
    if (ringIn > 0.02) {
      for (let a = 0; a < TAU; a += 0.010) {
        const x = icx + Math.cos(a) * ir;
        const y = icy + Math.sin(a) * ir;
        this.setPx(x, y, 0.85 * ringIn * gain);
        this.setPx(x, y + 1, 0.35 * ringIn * gain);
        this.setPx(x, y - 1, 0.22 * ringIn * gain);
      }
    }

    // 头部白热核（弧的收尾处，最亮）
    if (sweep > 0.3) {
      const ca = Math.cos(a1) * A * 0.95, sa = Math.sin(a1) * B * 0.95;
      const hx = cx + ca * cosR - sa * sinR;
      const hy = cy + ca * sinR + sa * cosR;
      for (let d = -4; d <= 4; d++) {
        for (let e = -4; e <= 4; e++) {
          const r = Math.hypot(d, e) / 5;
          if (r < 1) this.setPx(hx + d, hy + e, (1 - r) * 1.0 * gain);
        }
      }
      // 能量丝：从头部沿法向甩出的细线
      for (let k = 0; k < 7; k++) {
        const ang = -0.4 + hash2(k, step, 31) * 1.4;
        const len = 10 + hash2(k, step, 57) * 26;
        for (let s2 = 3; s2 < len; s2 += 0.7) {
          const x = hx + Math.cos(a1 + ang) * s2 * 0.9;
          const y = hy + Math.sin(a1 + ang) * s2 * 0.9;
          this.setPx(x, y, (1 - s2 / len) * 0.55 * gain);
        }
      }
    }

    // 地面冲击环：椭圆细线，跟着挥砍收尾出现
    const ringP = clamp01((P - 0.3) / 0.18);
    if (ringP > 0.02) {
      const rx = 34 + ringP * 16, ry = rx * 0.24;
      for (let a = 0; a < Math.PI * 2; a += 0.014) {
        const x = 62 + Math.cos(a) * rx;
        const y = 112 + Math.sin(a) * ry;
        this.setPx(x, y, 0.62 * (1 - ringP * 0.4) * gain);
      }
    }
  }

  /* ---------- 横斩 + 冲击弧（旧方案，保留备用） ----------
     三个东西叠在一起：
     ① 一条水平刃光从左侧射出，末端一个白热点；
     ② 右侧一道半月弧（开口朝左），带两层向左偏移的残影；
     ③ 三条水平速度线。 */
  setPx(x, y, v) {
    const xi = Math.round(x), yi = Math.round(y);
    if (xi < 0 || xi >= this.w || yi < 0 || yi >= this.h) return;
    const i = yi * this.w + xi;
    if (v > this.heat[i]) this.heat[i] = v;
  }

  crescentCut(o = {}) {
    const P = o.P ?? 0.5;
    const gain = o.gain ?? 1;
    const step = o.step ?? 0;
    if (gain <= 0.02) return;
    const cx = 92, cy = 64;

    // ① 水平刃光：从 x=6 射到 cx
    const reach = clamp01((P - 0.16) / 0.20);
    if (reach > 0) {
      const endX = 6 + reach * (cx - 10);
      for (let x = 6; x <= endX; x++) {
        const t = (x - 6) / (cx - 10);
        const core = 0.55 + 0.45 * Math.pow(t, 0.55) * reach;
        const flick = 0.92 + 0.08 * hash2(x >> 1, 3, step);
        const v = core * flick * gain;
        this.setPx(x, cy, v);
        this.setPx(x, cy - 1, v * 0.5);
        this.setPx(x, cy + 1, v * 0.5);
        if ((x & 1) === 0) this.setPx(x, cy + 2, v * 0.22);
      }
      // 末端白热星芒
      const sx = Math.round(endX), sy = cy;
      for (let d = -7; d <= 7; d++) {
        const f = 1 - Math.abs(d) / 8;
        this.setPx(sx + d, sy, f * gain);
        this.setPx(sx, sy + d, f * 0.8 * gain);
      }
      this.setPx(sx, sy, 1.0 * gain);
    }

    // ② 半月弧 + 两层残影（向左偏移、逐层变暗）
    const open = clamp01((P - 0.26) / 0.24);
    if (open > 0) {
      const R = 30 * (0.55 + 0.45 * open);
      for (let k = 2; k >= 0; k--) {
        const ox = -k * 11;
        const g = k === 0 ? 1 : Math.pow(0.42, k) * open;
        const rr = R * (1 - k * 0.03);
        const thick = k === 0 ? 1 : 0.6;
        for (let a = -1.22; a <= 1.22; a += 0.0075) {
          const edge = 1 - Math.pow(Math.abs(a) / 1.22, 3);   // 两端收尖
          const v = (k === 0 ? 0.9 : 0.5) * g * edge * gain;
          // 径向厚度：从内到外 4px，中心最亮
          const span = k === 0 ? 4 : 2;
          for (let d = 0; d <= span; d++) {
            const rr2 = rr + d;
            const fall = 1 - d / (span + 1);
            const x = cx + ox + Math.cos(a) * rr2;
            const y = cy + Math.sin(a) * rr2;
            this.setPx(x, y, v * fall);
          }
        }
      }
    }

    // ③ 水平速度线：三条长短不一，只在冲击期出现
    const sp = clamp01((P - 0.3) / 0.2) * (P < 0.72 ? 1 : Math.max(0, 1 - (P - 0.72) / 0.2));
    if (sp > 0.02) {
      for (let k = 0; k < 3; k++) {
        const yy = cy + [-15, 0, 15][k];
        const len = (46 + k * 14) * sp;
        for (let x = Math.round(cx - 22 - len); x <= cx - 22; x++) {
          const fade2 = (x - (cx - 22 - len)) / len;
          this.setPx(x, yy, 0.75 * fade2 * sp * gain);
        }
      }
    }
  }

  /* ---------- 图层 1：刀光（沿几何场扫出的月牙） ----------
     gain     整体强度
     width    带宽倍率
     ox/oy    整体偏移（用于多抽头残影）
     phase    该图层在本帧的"存在度"（<1 表示正在淡出）
     trail    尾部溶解强度（0..1，越大尾部越散） */
  slash(geom, st, o = {}) {
    const gain = o.gain ?? 1;
    const width = o.width ?? 1;
    const ox = o.ox ?? 0;
    const oy = o.oy ?? 0;
    const phase = o.phase ?? 1;
    const trail = o.trail ?? 0;
    const step = o.step ?? 0;
    const scale = o.scale ?? 1;
    if (phase <= 0.01) return;

    const pts = st.all || st.pts || [];
    const sweep = Math.max(0.03, st.p);
    const half0 = st.w * 0.5 * width * scale;
    const w = this.w, h = this.h;
    const heat = this.heat;
    const cx = 64, cy = 64;

    /* 按 AE 那套「形状动画 → 模糊 → 残影复制」重做：
       不是一根粗带，而是 12 层细弧，逐层旋转一点点、出场稍晚、亮度递减。
       叠起来就是一条白刃 + 一层紫雾，边缘天然发散（等价于方向模糊）。 */
    const layers = o.layers ?? 8;
    for (let k = layers - 1; k >= 0; k--) {
      const f = k / Math.max(1, layers - 1);         // 0 = 主刃，1 = 最外层
      const ang = f * 0.10;                           // 最多扇开 ~5.7°
      const cosA = Math.cos(ang), sinA = Math.sin(ang);
      const gGain = k === 0 ? 1 : Math.pow(0.82, k) * 0.9;
      if (gGain < 0.02) continue;
      const sw = Math.max(0.05, sweep - f * 0.10);    // 外层出场更晚（残留更短）
      const push = f * half0 * 0.9;                   // 层间沿法向推开（向外发散）

      const rot = (pt) => {
        const dx = pt.x - cx, dy = pt.y - cy;
        return [
          cx + (dx * cosA - dy * sinA) * scale + (pt.nx || 0) * push + ox,
          cy + (dx * sinA + dy * cosA) * scale + (pt.ny || 0) * push + oy,
        ];
      };

      for (let n = 0; n < pts.length; n++) {
        const p = pts[n];
        if (p.u > sw) continue;
        const q = pts[Math.min(n + 1, pts.length - 1)];
        const rel = p.u / sw;
        const head = 0.55 + 0.45 * Math.pow(rel, 0.75);
        const prof = Math.pow(Math.sin(Math.PI * clamp(rel, 0.002, 0.998)), 0.45);

        const [ax, ay] = rot(p);
        const [bx, by] = rot(q);
        const SUB = 4;                                 // 相邻采样点之间插值，保证线连续

        // 主刃纯白；残影层是稀疏的紫雾（不是实心块）
        let v = k === 0 ? 1.0 : 0.56 * Math.pow(0.95, k);
        v *= (0.55 + 0.45 * prof) * head * gGain * gain * phase;

        if (trail > 0 && rel < 0.22) {
          if (hash2(n, k, 91) < trail * (1 - rel / 0.22)) continue;
        }

        for (let s = 0; s < SUB; s++) {
          const t2 = s / SUB;
          const x = Math.round(ax + (bx - ax) * t2);
          const y = Math.round(ay + (by - ay) * t2);
          if (x < 0 || x >= w || y < 0 || y >= h) continue;
          const o2 = y * w + x;
          if (v > heat[o2]) heat[o2] = v;

          // 毛边：外侧概率补一格弱像素
          if (k > 0 && hash2(n * SUB + s, k, 53) > 0.5) {
            const mx = x + Math.round(p.nx || 0), my = y + Math.round(p.ny || 0);
            if (mx >= 0 && mx < w && my >= 0 && my < h) {
              const o3 = my * w + mx;
              const v2 = v * 0.55;
              if (v2 > heat[o3]) heat[o3] = v2;
            }
          }
        }
      }
    }
  }

  /* ---------- 图层 2：空间裂口（1:1 复刻自原视频的"眼形"） ----------
     边界是尖点叶形：v = ±(1-u²)^0.72，u=±1 处厚度归零 → 两端必须是尖的。
     沿法向分层：外缘白（1.0）→ 描边内缘青（0.75）→ 青内圈（0.62→0.18）。
     这样才能同时得到"白边 + 青内圈 + 深色内核"三层，距离场做不出这种结构。 */
  lensBand(o = {}) {
    const cx = o.cx ?? 64, cy = o.cy ?? 64;
    const A = Math.max(4, o.a ?? 58), B = Math.max(3, o.b ?? 19);
    const rot = o.rot ?? -0.34;
    const thick = Math.max(1.5, o.thick ?? 5);
    const gain = o.gain ?? 1;
    const hatch = o.hatch ?? 0;
    const halo = o.halo ?? 0;
    const step = o.step ?? 0;
    if (gain <= 0.02) return;

    const w = this.w, h = this.h, heat = this.heat;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const reach = Math.max(A, B) + 8;
    const x0 = Math.max(0, Math.floor(cx - reach)), x1 = Math.min(w - 1, Math.ceil(cx + reach));
    const y0 = Math.max(0, Math.floor(cy - reach)), y1 = Math.min(h - 1, Math.ceil(cy + reach));

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx, dy = y - cy;
        const u = (dx * cos + dy * sin) / A;
        const v = (-dx * sin + dy * cos) / B;

        // 尖端拉丝：|u|>1 之后还留一段 1px 细线，像被划开的口子
        if (u <= -1 || u >= 1) {
          const tail = (Math.abs(u) - 1) * A;
          if (tail > 16) continue;
          const thin = 1 - tail / 16;
          if (Math.abs(v) * B > 1.1) continue;
          if (hash2(x, y, 61 + step) < 0.25) continue;
          const val = 0.42 * thin * gain;
          const i = y * w + x;
          if (val > heat[i]) heat[i] = val;
          continue;
        }

        // 沿 u 的一维低频噪声：让裂口边缘是"撕开的"，不是光滑椭圆
        const s = (u + 1) * 0.5;
        const fq = s * 22;
        const f0 = Math.floor(fq), fr = fq - f0;
        const nA = hash2(f0, 5, step) - 0.5;
        const nB = hash2(f0 + 1, 5, step) - 0.5;
        const lowf = (nA * (1 - fr) + nB * fr) * 2;      // -1..1
        // 幂次 1.35：中间饱满、两端收敛更快，比 0.72 锐利得多
        const edge = Math.pow(1 - u * u, 1.35) * (1 + lowf * 0.16);
        let dPix = (edge - Math.abs(v)) * B + (hash2(x, y, 5 + step) - 0.5) * 1.4;
        if (dPix < -9) continue;

        let val;
        if (dPix < 0) {
          // 外缘：稀疏碎屑，越远越淡
          if (halo <= 0) continue;
          const fall = 1 + dPix / 9;
          if (hash2(x, y, 31 + step) < 0.84 + (1 - fall) * 0.1) continue;
          val = halo * fall * 0.5;
        } else if (dPix < thick) {
          // 描边：1px 白热 → 内侧亮青
          const t = dPix / thick;
          val = t < 0.55 ? 1.0 : 0.78;
        } else {
          // 内部：深色底 + 规则横向裂纹，不做大面积色块
          const inner = clamp01((dPix - thick) / Math.max(6, B * 0.9));
          const line = (y & 2) === 0 ? 1 : 0;              // 每 2px 一条横纹
          const broken = hash2(x >> 2, y, 19 + step) > 0.45 ? 1 : 0;
          if (inner < 0.42) val = 0.42 + 0.12 * line * broken;
          else val = 0.24 + 0.14 * line * broken;
          if (hatch > 0 && inner < 0.3) val += 0.04;
        }

        const i = y * w + x;
        const vv = val * gain;
        if (vv > heat[i]) heat[i] = vv;
      }
    }
  }

  /* ---------- 图层 3：冲击环 ---------- */
  ring(cx, cy, r, thick, gain = 1) {    const w = this.w, h = this.h, heat = this.heat;
    const R = r + thick + 2;
    const x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(w - 1, Math.ceil(cx + R));
    const y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(h - 1, Math.ceil(cy + R));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy);
        let v = 1 - Math.abs(d - r) / thick;
        if (v <= 0) continue;
        v = Math.pow(v, 1.6) * gain;
        const i = y * w + x;
        if (v > heat[i]) heat[i] = v;
      }
    }
  }

  /* ---------- 图层 3：射线（星芒 / 爆线） ---------- */
  rays(cx, cy, n, len, thick, gain = 1, rot = 0, seed = 7, jitter = 0.35) {
    const w = this.w, h = this.h, heat = this.heat;
    const R = Math.ceil(len + 2);
    const x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(w - 1, Math.ceil(cx + R));
    const y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(h - 1, Math.ceil(cy + R));
    const angs = [];
    for (let k = 0; k < n; k++) {
      angs.push({
        a: rot + (k / n) * Math.PI * 2,
        l: len * (1 - jitter + hash2(k, seed, 33) * jitter * 2),
        w: thick * (0.7 + hash2(k, seed, 37) * 0.7),
      });
    }
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dist = Math.hypot(dx, dy);
        if (dist < 1) continue;
        const ang = Math.atan2(dy, dx);
        const i = y * w + x;
        for (const q of angs) {
          let da = ang - q.a;
          while (da > Math.PI) da -= Math.PI * 2;
          while (da < -Math.PI) da += Math.PI * 2;
          const perp = Math.abs(da) * dist;      // 到射线的垂直距离
          if (perp > q.w) continue;
          const along = dist / q.l;
          if (along > 1) continue;
          let v = (1 - perp / q.w) * (1 - along) * (1 - along);
          v *= gain;
          if (v > heat[i]) heat[i] = v;
        }
      }
    }
  }

  /* ---------- 图层 4：粒子（火星 / 碎屑） ---------- */
  blobs(list, gain = 1) {
    const w = this.w, h = this.h, heat = this.heat;
    for (const p of list) {
      const r = p.r ?? 0.5;
      const x0 = Math.max(0, Math.floor(p.x - r)), x1 = Math.min(w - 1, Math.ceil(p.x + r));
      const y0 = Math.max(0, Math.floor(p.y - r)), y1 = Math.min(h - 1, Math.ceil(p.y + r));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x - p.x, y - p.y);
          if (d > r + 0.35) continue;
          const v = (1 - d / (r + 0.35)) * p.v * gain;
          const i = y * w + x;
          if (v > heat[i]) heat[i] = v;
        }
      }
    }
  }

  /* ---------- 图层 5：全屏闪光 ---------- */
  flash(gain = 1) {
    const heat = this.heat;
    for (let i = 0; i < heat.length; i++) {
      if (gain > heat[i]) heat[i] = gain;
    }
  }

  /* ---------- 量化：heat → 硬色带像素 ---------- */
  quantize(rampName, dither = 0.55, gain = 1, dissolve = 0, pan = null) {
    const ramp = (RAMPS[rampName] || RAMPS.slash).map(hex2rgb);
    const img = this.ctx.createImageData(this.w, this.h);
    const d = img.data;
    const heat = this.heat, w = this.w, h = this.h;
    const n = BANDS;
    // 整体位移：只挪采样源，抖动/溶解噪声仍绑屏幕坐标（颗粒感不跟着抖）
    const px = pan ? Math.round(pan.x) : 0;
    const py = pan ? Math.round(pan.y) : 0;

    for (let y = 0; y < h; y++) {
      const sy = y - py;
      if (sy < 0 || sy >= h) continue;
      for (let x = 0; x < w; x++) {
        const sx = x - px;
        if (sx < 0 || sx >= w) continue;
        const i = sy * w + sx;
        let v = heat[i] * gain;
        if (v <= 0.015) continue;
        // 消散：按噪声逐像素吃掉，形状"碎"掉而不是整体变暗
        if (dissolve > 0 && hash2(x, y, 13) < dissolve * 1.15) continue;
        // 有序抖动：硬色带交界处才会出现棋盘点
        const th = BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5;
        v = clamp01(v + th * dither * 0.15);
        if (v <= 0.02) continue;
        const bi = clamp(Math.round(v * n), 1, n);
        const col = ramp[bi];
        const o = (y * w + x) * 4;
        d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = 255;
      }
    }
    return img;
  }

  /* ---------- 外描边 + 杂点清理 ---------- */
  outlineAndClean(img, outlineRGB, clean = true) {
    const { w, h } = this;
    const d = img.data;
    const opaque = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) opaque[i] = d[i * 4 + 3] > 24 ? 1 : 0;

    // 杂点清理：孤立单像素直接删
    if (clean) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (!opaque[i]) continue;
          let nb = 0;
          if (x > 0 && opaque[i - 1]) nb++;
          if (x < w - 1 && opaque[i + 1]) nb++;
          if (y > 0 && opaque[i - w]) nb++;
          if (y < h - 1 && opaque[i + w]) nb++;
          if (nb === 0) { d[i * 4 + 3] = 0; opaque[i] = 0; }
        }
      }
    }

    // 外描边：不透明像素外侧一圈
    const ring = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (opaque[i]) continue;
        const nb =
          (x > 0 && opaque[i - 1]) || (x < w - 1 && opaque[i + 1]) ||
          (y > 0 && opaque[i - w]) || (y < h - 1 && opaque[i + w]);
        if (nb) ring.push(i);
      }
    }
    for (const i of ring) {
      const o = i * 4;
      d[o] = outlineRGB[0]; d[o + 1] = outlineRGB[1]; d[o + 2] = outlineRGB[2]; d[o + 3] = 255;
    }
    return img;
  }

  /* ---------- 特性：空间故障撕裂 ---------- */
  glitch(img, idx, power = 1) {
    const { w, h } = this;
    const src = new Uint8ClampedArray(img.data);
    const d = img.data;
    const rnd = mulberry32(0x51ed + idx * 97);
    let y = 0;
    while (y < h) {
      const bh = 1 + Math.floor(rnd() * 2);
      const roll = rnd();
      if (roll < 0.62) { y += bh; continue; }
      const amp = (1 + rnd() * 3) * power;
      const dx = Math.round((rnd() > 0.5 ? 1 : -1) * amp);
      const split = rnd() > 0.6 ? 1 : 0;
      for (let yy = y; yy < Math.min(h, y + bh); yy++) {
        for (let x = 0; x < w; x++) {
          const o = (yy * w + x) * 4;
          const sx = clamp(x - dx, 0, w - 1);
          const si = (yy * w + sx) * 4;
          d[o] = src[si]; d[o + 1] = src[si + 1]; d[o + 2] = src[si + 2]; d[o + 3] = src[si + 3];
          if (split) {
            const rx = clamp(x - dx - 1, 0, w - 1);
            d[o] = src[(yy * w + rx) * 4];
            const bx = clamp(x - dx + 1, 0, w - 1);
            d[o + 2] = src[(yy * w + bx) * 4 + 2];
          }
        }
      }
      y += bh;
    }
    return img;
  }

  /* ---------- 特性：冲击帧（全白 → 反相 → 双色丝网版） ----------
     注意：冲击帧挂在白闪前后。白闪那一帧全屏是白的，此时做任何处理都看不出来，
     所以真正的"黑白冲击"放在白闪之后的 2 帧（见 renderAll 里的 impAt + 1/2）。 */
  impact(img, k = 0.6, seed = 0) {
    const d = img.data;
    const w = this.w, h = this.h;
    if (k > 0.98) {
      for (let i = 0; i < w * h; i++) {
        const o = i * 4;
        const on = d[o + 3] > 24;
        if (on) { d[o] = 255; d[o + 1] = 255; d[o + 2] = 255; }
        else { d[o] = 8; d[o + 1] = 10; d[o + 2] = 18; d[o + 3] = 255; }
      }
      return img;
    }
    // 双色丝网：亮的全白、暗的留黑，整行再左右错位 1–2px（读作"印刷错版"的冲击帧）
    const src = new Uint8ClampedArray(d);
    const rnd = mulberry32(0x7a1 + seed * 131);
    let y = 0;
    while (y < h) {
      const bh = 2 + Math.floor(rnd() * 5);
      const dx = Math.round((rnd() - 0.5) * 4 * k);
      for (let yy = y; yy < Math.min(h, y + bh); yy++) {
        for (let x = 0; x < w; x++) {
          const o = (yy * w + x) * 4;
          const sx = clamp(x - dx, 0, w - 1);
          const si = (yy * w + sx) * 4;
          const lum = (src[si] * 0.3 + src[si + 1] * 0.59 + src[si + 2] * 0.11);
          const thr = 84;
          if (lum > thr) { d[o] = 255; d[o + 1] = 255; d[o + 2] = 255; d[o + 3] = 255; }
          else { d[o] = 0; d[o + 1] = 0; d[o + 2] = 0; d[o + 3] = 255; }
        }
      }
      y += bh;
    }
    return img;
  }

  /* ---------- 渲染全部帧 ---------- */
  renderAll(geom, mods = {}) {
    const t0 = performance.now();
    const frames = geom.frames;
    const F = frames.length;
    const out = [];
    let prevCover = 0;
    let impactFrame = 0;
    let bestJump = -1;
    const coverage = [];

    const particles = this.particlesFor(geom, mods);
    // 元素身份：'fire' | 'frost' | 'thunder' | 'void' | null
    const elId = mods.element || (mods.fire && mods.fire.id) || null;

    for (let i = 0; i < F; i++) {
      const frame = frames[i];
      const P = i / (F - 1);                       // 0..1 生命周期
      const fade = P > 0.8 ? 1 - (P - 0.8) / 0.2 * 0.5 : 1;
      const dissolve = P > 0.78 ? (P - 0.78) / 0.22 : 0;
      const grow = clamp01(P / 0.22);              // 前摇：core 蓄力

      this.reset();

      // 1) 前摇
      //    front：0–20% 只有起笔处一颗火星（chargeSpark），画面其余全黑
      //    front + mods.charge==='none'：连火星都不要，纯黑
      //    legacy：一颗越吹越大的点（旧行为，留作对比）
      const front = mods.front !== 'legacy';
      if (front) {
        if (mods.charge !== 'none') this.chargeSpark({ P, gain: 1, step: i });
      } else if (P < 0.3 && frame.strokes.length === 0) {
        this.blobs([{ x: 64, y: 64, r: 2 + P * 16, v: 0.55 + P * 2.2 }]);
      }

      // 2) 刀光本体
      // slash_lens 走横斩方案（水平刃光 + 冲击弧 + 速度线），其余走弧扫方案
      // 链条位置权重：越靠后越弱（信号已经被前面几级处理过一遍）
      // 所以把 afterimage 挪到链尾，残影就会从 4 层掉到 2 层 —— 顺序真的会改画面
      const chain = mods.chain || [];
      const comp = id => {
        const i = chain.indexOf(id);
        return i <= 0 ? 1 : Math.max(0.28, 1 - 0.22 * i);
      };
      const wAfter = mods.afterimage ? comp('afterimage') : 0;
      const taps = mods.afterimage ? 1 + Math.round(3 * wAfter) : 1;
      if (geom.kind === 'slash_lens') {
        // 本体的金色轨迹（不位移）
        this.goldenBurst({ P, gain: fade, step: i, curve: front ? 'front' : 'legacy' });
        // 残影：沿运动矢量倒推的副本，层数 = 链条权重（4 → 2 层）
        if (wAfter > 0) {
          const ghosts = 1 + Math.round(4 * wAfter);      // 链首 5 层 → 链尾 2 层
          const mx = frame.motion.x, my = frame.motion.y;
          for (let k = 1; k < ghosts; k++) {
            const off = k * 3.4;
            this.goldenBurst({
              P: P - k * 0.024,
              gain: fade * Math.pow(0.70, k) * Math.pow(wAfter, 0.7),
              step: i, curve: front ? 'front' : 'legacy',
              dx: -mx * off, dy: -my * off,
            });
          }
        }
      }
      // 闭合梭形：从中心张开到全尺寸（对应视频里 C 弧之后浮现的"眼形"）
      const lensScale = 0.5 + 0.55 * clamp01((P - 0.3) / 0.42);
      for (const st of (geom.kind === 'slash_lens' ? [] : frame.strokes)) {
        const isLens = st.group === 'lens';
        const sc = isLens ? lensScale : 1;
        const wd = isLens ? 1 - 0.45 * dissolve : 1;
        // C 弧在眼形闭合后退场，避免两条轨迹一直叠着
        // C 弧：斩击轨迹，与裂缝共存一段再退场
        const arcOut = st.group === 'arc' ? 1 - clamp01((P - 0.52) / 0.24) : 1;
        if (arcOut <= 0.02) continue;
        for (let k = taps - 1; k >= 0; k--) {
          const off = k * 3.0;
          const dt = k === 0 ? 0 : k * 0.055;
          const gain = k === 0 ? 1 : Math.pow(0.55, k) * 0.85;
          const ph = k === 0 ? 1 : clamp01(1 - dt * 2.2);
          if (ph <= 0.02) continue;
          this.slash(geom, st, {
            gain,
            phase: ph * fade * arcOut,
            width: (k === 0 ? 1 : 0.85) * wd,
            ox: -frame.motion.x * off,
            oy: -frame.motion.y * off,
            trail: k === 0 ? 0.3 : 0.12,
            step: i,
            scale: sc,
          });
        }
      }

      // 3) 空间裂口：从中心张开，晚期变薄并碎裂
      const lensP = clamp01((P - 0.58) / 0.26);
      if (lensP > 0) {
        const g = 0.42 + 0.58 * (1 - Math.pow(1 - lensP, 3));
        this.lensBand({
          a: 46 * g,
          b: 14 * g * (1 - 0.28 * dissolve),
          rot: -0.34,
          thick: 2.6 * (1 - 0.35 * dissolve),
          hatch: lensP > 0.55 ? 0.95 : 0.35,
          halo: 0.42,
          gain: (0.85 + 0.3 * lensP) * fade,
          step: i,
        });
      }

      // 4) 命中冲击：劈完的那两帧
      //    ① 压扁的椭圆冲击波（不是正圆：正圆读成水波），前亮后暗，1px 厚
      //    ② 1 帧全屏过曝：曝光被劈炸的感觉，只闪一帧才不糊
      if (front && geom.kind === 'slash_lens') {
        const hit = clamp01((P - 0.452) / 0.10);
        if (hit > 0 && hit < 1) {
          const g = Math.pow(1 - hit, 1.9);
          const rx = 10 + 26 * Math.pow(hit, 0.75), ry = rx * 0.34;
          for (let a = 0; a < Math.PI * 2; a += 0.018) {
            const x = 64 + Math.cos(a) * rx;
            const y = 64 + Math.sin(a) * ry;
            const front2 = 0.55 + 0.45 * Math.cos(a - 0.6);
            this.setPx(x, y, g * 0.80 * front2);
            this.setPx(x, y + 1, g * 0.30 * front2);
          }
        }
        if (P >= 0.452 && P < 0.474) this.flash(1.15);
      }

      // 4) 粒子碎屑（沿刀轨飞散，只在爆发期出现，避免糊住裂口内部）
      if (particles.length && P < 0.52 && (!front || P > 0.17)) {
        const list = [];
        for (const p of particles) {
          const age = i - p.birth;
          if (age < 0 || age > p.life) continue;
          const t = age / 18;
          const x = p.x + p.vx * t;
          const y = p.y + p.vy * t + 8 * t * t;
          const v = (1 - age / p.life) * p.v * 0.7;
          if (v <= 0.02) continue;
          list.push({ x, y, r: p.r * 0.85, v: elId === 'fire' ? v * 1.25 : v });
        }
        if (list.length) this.blobs(list, 1);
      }

      // 5) 极光星芒
      if (mods.flare) {
        const c = frame.center;
        const pulse = Math.max(0, 1 - Math.abs(P - 0.36) * 4);
        if (pulse > 0.02) {
          this.rays(c.x, c.y, 8, 14 + pulse * 46, 1.5, pulse * 0.95, P * 0.6, 3, 0.4);
          this.rays(c.x, c.y, 4, 22 + pulse * 62, 1.0, pulse * 0.8, P * 0.3, 11, 0.15);
        }
      }

      // 6) 元素层：每个元素有自己的视觉语言（不只是换色带）
      if (elId) this.elementField(elId, { P, frame, gain: fade, step: i, dissolve });

      // 7) 量化（带整体位移）
      //    位移曲线 = 蓄力往后坐 1.9px → 爆发瞬间甩出 4.1px → 12 帧回弹 → 命中余震
      //    像素级位移比发光更能读出"力"，因为它是"整幅画面被推了一下"
      let pan = null;
      if (front) {
        const m = frame.motion || { x: 1, y: -1 };
        const mag = P < 0.20 ? -1.9 * (P / 0.20)
          : P < 0.34 ? -1.9 + 6.0 * clamp01((P - 0.20) / 0.05)
            : P < 0.52 ? 4.1 * (1 - clamp01((P - 0.34) / 0.18))
              : P < 0.62 ? 1.5 * Math.sin((P - 0.52) * 70) * (1 - clamp01((P - 0.52) / 0.10))
                : 0;
        if (Math.abs(mag) > 0.08) pan = { x: -m.x * mag, y: -m.y * mag };
      }
      const rampName = elId
        ? (ELEMENT_RAMP[elId] || 'gold')
        : (geom.kind === 'slash_lens' ? 'gold' : (mods.ramp || 'slash'));
      const img = this.quantize(
        rampName,
        mods.dither ?? ELEM_TEXTURE[elId]?.dither ?? 0.35,
        (mods.gain ?? 1.0) * (ELEM_TEXTURE[elId]?.gain ?? 1),
        dissolve,
        pan,
      );

      // 8) 特性后处理
      if (mods.glitch) this.glitch(img, i, 0.55 + 0.85 * (1 - comp('glitch')));
      // 冲击帧挂在白闪之后 2 帧：白闪那一帧全屏白，做任何处理都看不出来
      if (mods.impact) {
        const impAt = (geom.impactFrames && geom.impactFrames[0]) || 18;
        if (i === impAt + 1 || i === impAt + 2) {
          this.impact(img, 0.45 + 0.55 * comp('impact'), i);
        }
      }

      // 9) 描边 + 杂点清理（描边色跟着元素走，不然火元素的橙边会糊到冰上）
      const outline = elId
        ? (ELEM_OUTLINE[elId] || [6, 8, 26])
        : [6, 8, 26];
      this.outlineAndClean(img, outline);

      // 覆盖率（用于找 impact frame）
      let cov = 0;
      for (let k = 3; k < img.data.length; k += 4) if (img.data[k] > 24) cov++;
      coverage.push(cov);
      if (i > 0) {
        const jump = Math.abs(cov - prevCover);
        if (jump > bestJump) { bestJump = jump; impactFrame = i; }
      }
      prevCover = cov;

      const c = document.createElement('canvas');
      c.width = this.w; c.height = this.h;
      c.getContext('2d').putImageData(img, 0, 0);
      out.push(c);
    }

    return { canvases: out, ms: performance.now() - t0, impactFrame, coverage };
  }

  /* 粒子系统：与帧无关的确定性生成（同 seed 同结果） */
  particlesFor(geom, mods) {
    const elKey = (mods.element || (mods.fire && mods.fire.id) || '-');
    const key = `${geom.signature}|${elKey}`;
    if (this._partKey === key) return this._parts;
    const rnd = mulberry32(0x2f6d + (elKey.charCodeAt(0) || 0) * 7);
    const list = [];
    const base = geom.frames.find(f => f.strokes.length) || geom.frames[6];
    for (const st of base.strokes) {
      for (let n = 0; n < st.pts.length; n += 3) {
        if (rnd() < 0.62) continue;
        const p = st.pts[n];
        const side = rnd() > 0.5 ? 1 : -1;
        list.push({
          x: p.x + p.nx * side * 2,
          y: p.y + p.ny * side * 2,
          vx: (p.nx * side * 2.4 + (rnd() - 0.5) * 3.6) * 1.6,
          vy: (p.ny * side * 2.4 + (rnd() - 0.5) * 3.6) * 1.6 - 1.0,
          birth: 2 + Math.floor(rnd() * 4),
          life: 5 + Math.floor(rnd() * 7),
          r: 0.8 + rnd() * 1.0,
          v: 0.34 + rnd() * 0.34,
        });
      }
    }
    this._parts = list;
    this._partKey = key;
    return list;
  }

  /* 兼容旧接口 */
  baseFrame(geom, idx) {
    const key = `${geom.signature}|${idx}`;
    if (this.cacheKey !== geom.signature) { this.baseCache.clear(); this.cacheKey = geom.signature; }
    if (this.baseCache.has(key)) return this.baseCache.get(key);
    const saved = this.heat;
    this.heat = new Float32Array(this.w * this.h);
    this.reset();
    const frame = geom.frames[idx];
    for (const st of frame.strokes) this.slash(geom, st, { gain: 1, trail: 0.5, step: idx });
    const img = this.quantize('slash', 0.6, 1.08);
    this.outlineAndClean(img, [6, 8, 26]);
    this.heat = saved;
    this.baseCache.set(key, img);
    return img;
  }
}

export { mixRGB };
export const FXRenderer = VfxRenderer;

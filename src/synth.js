/* ============================================================
   主体干声骨架合成
   —— 三连破空斩 + 空间裂口重击；纯程序化，不依赖任何外部素材。
      输出即"原声"：只读、不可变，所有特性在渲染期叠加。

   时序与视觉严格同源：视觉 18 帧 @15fps = 1.200s，
   本文件按同一张时间表排布（前摇 / 三斩 / 重击 / 余韵）。
   ============================================================ */

import { mulberry32 } from './util.js';

const SR = 44100;
export const DRY_DUR = 40 / 26;      // = FRAMES / FPS ≈ 1.538s

/* 三条弧开始扫出的归一化时刻（与 geom.js 的 t0 对齐） */
const SWEEP_AT = [0.16, 0.21, 0.27];
/* 冲击帧时刻（视觉 impact frame ≈ P=0.45） */
const IMPACT_AT = 0.46;

export function synthDry(body, sr = SR, dur = DRY_DUR) {
  const N = Math.round(dur * sr);
  const L = new Float32Array(N);
  const R = new Float32Array(N);
  const rnd = mulberry32(0x51ed);
  const prof = body.dryProfile || {};
  const strikes = Math.max(1, Math.min(3, prof.strikes || 3));

  // ── 前摇：低频抽气 + 高频渐强，占 17%
  charge(L, R, sr, 0, dur * 0.17, rnd);

  // ── 三连斩：三条弧依次扫出，声像从左 → 中 → 右
  const pans = [-0.44, 0.08, 0.46];
  const gains = [0.95, 0.78, 1.0];
  for (let i = 0; i < strikes; i++) {
    const t0 = SWEEP_AT[Math.min(i, SWEEP_AT.length - 1)] * dur;
    whoosh(L, R, sr, t0, 0.19, pans[i], gains[i], rnd);
    blade(L, R, sr, t0 + 0.003, pans[i], gains[i] * 0.5, 0.15);
  }

  // ── 空间裂口重击
  impact(L, R, sr, IMPACT_AT * dur, 1.0);

  // ── 余韵底噪
  air(L, R, sr, dur, 0.0016, rnd);

  normalize(L, R, 0.86);
  return { L, R, length: N, sr, dur };
}

/* 前摇：低频上滑（80→200Hz）+ 滤波噪声渐强，末尾 20ms 收掉 */
function charge(L, R, sr, t0, dur, rnd) {
  const start = Math.floor(t0 * sr);
  const len = Math.floor(dur * sr);
  let ph = 0, lp = 0;
  for (let i = 0; i < len; i++) {
    const u = i / len;
    const t = i / sr;
    const f = 80 + 120 * u * u;
    ph += (2 * Math.PI * f) / sr;
    const env = Math.pow(u, 1.7) * (1 - Math.max(0, (t - dur + 0.02) / 0.02));
    const sub = Math.sin(ph) * env * 0.20;

    const nz = rnd() * 2 - 1;
    lp += (nz - lp) * (0.02 + 0.06 * u);
    const hiss = lp * Math.pow(u, 2.2) * 0.16;

    const s = sub + hiss;
    const idx = start + i;
    if (idx >= L.length) break;
    L[idx] += s * 0.9;
    R[idx] += s * 0.9;
  }
}

/* 破空声：噪声过状态变量带通，中心频率快速下滑 */
function whoosh(L, R, sr, t0, dur, pan, gain, rnd) {
  const start = Math.floor(t0 * sr);
  const len = Math.floor(dur * sr);
  let low = 0, band = 0;
  const gl = pan <= 0 ? 1 : 1 - pan;
  const gr = pan >= 0 ? 1 : 1 + pan;

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const env = Math.min(1, t / 0.0035) * Math.exp(-t * 15.5);
    const cutoff = 3300 * Math.exp(-t * 6.2) + 380;
    const f = 2 * Math.sin(Math.PI * Math.min(cutoff, sr * 0.45) / sr);
    const q1 = 1 / 1.15;
    const input = rnd() * 2 - 1;
    const high = input - low - q1 * band;
    band += f * high;
    low += f * band;
    const s = band * env * gain * 0.9;
    const idx = start + i;
    if (idx >= L.length) break;
    L[idx] += s * gl;
    R[idx] += s * gr;
  }
}

/* 刀锋：下滑正弦 + 轻微二次谐波 */
function blade(L, R, sr, t0, pan, gain, dur = 0.22) {
  const start = Math.floor(t0 * sr);
  const len = Math.floor(dur * sr);
  let ph = 0;
  const gl = pan <= 0 ? 1 : 1 - pan * 0.8;
  const gr = pan >= 0 ? 1 : 1 + pan * 0.8;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const f = 1500 * Math.exp(-t * 8.5) + 360;
    ph += (2 * Math.PI * f) / sr;
    const env = Math.min(1, t / 0.002) * Math.exp(-t * 20);
    const s = (Math.sin(ph) * 0.7 + Math.sin(ph * 2.01) * 0.3) * env * gain * 0.32;
    const idx = start + i;
    if (idx >= L.length) break;
    L[idx] += s * gl;
    R[idx] += s * gr;
  }
}

/* 裂口重击：低频下滑 + 低通噪声冲击 */
function impact(L, R, sr, t0, gain) {
  const start = Math.floor(t0 * sr);
  const len = Math.floor(0.4 * sr);
  let ph = 0;
  let lp = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const f = 78 * Math.exp(-t * 3.6) + 31;
    ph += (2 * Math.PI * f) / sr;
    const env = Math.min(1, t / 0.002) * Math.exp(-t * 8.2);
    const sub = Math.sin(ph) * env * 0.95;

    const nz = (Math.random() * 2 - 1);
    lp += (nz - lp) * 0.09;
    const burst = lp * Math.exp(-t * 22) * 0.55;

    const s = (sub + burst) * gain * 0.85;
    const idx = start + i;
    if (idx >= L.length) break;
    L[idx] += s;
    R[idx] += s * 0.96;
  }
  // 尾随的空气位移
  const tlen = Math.floor(0.55 * sr);
  let lp2 = 0;
  for (let i = 0; i < tlen; i++) {
    const t = i / sr;
    const nz = Math.random() * 2 - 1;
    lp2 += (nz - lp2) * 0.02;
    const s = lp2 * Math.exp(-t * 5.5) * 0.22;
    const idx = start + i;
    if (idx >= L.length) break;
    L[idx] += s;
    R[idx] += s;
  }
}

function air(L, R, sr, dur, amp, rnd) {
  const N = L.length;
  for (let n = 0; n < N; n++) {
    const t = n / sr;
    const tail = Math.max(0, 1 - t / dur);
    L[n] += (rnd() * 2 - 1) * amp * tail;
    R[n] += (rnd() * 2 - 1) * amp * tail;
  }
}

function normalize(L, R, target) {
  let peak = 0;
  for (let i = 0; i < L.length; i++) {
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  }
  if (peak <= 0) return;
  const k = target / peak;
  for (let i = 0; i < L.length; i++) { L[i] *= k; R[i] *= k; }
}

/* ============================================================
   几何场（Geometry Field）
   —— 主体不是贴图，而是「形状 + 时序 + 干声」的参数化场：
      strokes[i].pts 提供位置 / 切线 / 法线 / 强度，
      所有特性节点都以它为输入做形变。
   ============================================================ */

import { quadPoint, clamp01, lerp } from './util.js';

export const CANVAS = 128;
export const FRAMES = 40;   // 对齐源视频：41 帧动作段 / 26fps
export const FPS = 26;

const ARC = [
  { p0: { x: 30, y: 10 }, c: { x: 124, y: 46 }, p1: { x: 82, y: 112 }, w: 19.0, t0: 0.00, t1: 0.50, a: 0, b: 1 },
  { p0: { x: 116, y: 104 }, c: { x: 60, y: 130 }, p1: { x: 14, y: 72 }, w: 13.0, t0: 0.14, t1: 0.66, a: 0, b: 1 },
  { p0: { x: 14, y: 118 }, c: { x: 62, y: 90 }, p1: { x: 112, y: 106 }, w: 8.0, t0: 0.30, t1: 0.84, a: 0, b: 1 },
];

function radialDefs() {
  const cx = 64, cy = 64, defs = [];
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2 + 0.26;
    const len = 34 + (i % 3) * 9;
    const dir = { x: Math.cos(ang), y: Math.sin(ang) };
    defs.push({
      p0: { x: cx + dir.x * 6, y: cy + dir.y * 6 },
      c: { x: cx + dir.x * len * 0.55, y: cy + dir.y * len * 0.55 },
      p1: { x: cx + dir.x * len, y: cy + dir.y * len },
      w: i % 3 === 0 ? 7 : 3.4,
      t0: 0.02 + (i % 4) * 0.05,
      t1: 0.42 + (i % 5) * 0.07,
      a: 0, b: 1,
    });
  }
  defs.push({
    p0: { x: 64, y: 64 }, c: { x: 64, y: 34 }, p1: { x: 64, y: 8 },
    w: 12, t0: 0.3, t1: 0.95, a: 0, b: 1,
  });
  return defs;
}

function thrustDefs() {
  return [
    { p0: { x: 8, y: 66 }, c: { x: 62, y: 62 }, p1: { x: 120, y: 58 }, w: 10, t0: 0.0, t1: 0.5, a: 0, b: 1 },
    { p0: { x: 16, y: 50 }, c: { x: 68, y: 52 }, p1: { x: 112, y: 50 }, w: 3.2, t0: 0.1, t1: 0.62, a: 0, b: 1 },
    { p0: { x: 16, y: 84 }, c: { x: 68, y: 80 }, p1: { x: 112, y: 78 }, w: 3.2, t0: 0.16, t1: 0.7, a: 0, b: 1 },
  ];
}

/* 「次元斩击」的真实形态（逐帧比对 douyin 录屏得出）：
   第一阶段是一条开口的大 C 弧 = 刀锋扫过的轨迹；
   第二阶段的空间裂口（两条共享端点的弧闭合成梭形）由 render.js 的
   lensBand() 参数化生成，因为 1:1 复刻需要独立的"白边 / 青内圈 / 深内核"
   三层结构和内部横纹，用距离场画不出来。 */
function lensDefs() {
  return [
    // 单段剑气：从左上切入，向上拱起，扫到右侧后末端拉长收尖（像镰刀的刃口）
    { p0: { x: 8, y: 100 }, c: { x: 64, y: 18 }, p1: { x: 122, y: 52 }, w: 27.0, t0: 0.06, t1: 0.62, group: 'arc', a: 0, b: 1 },
  ];
}

/**
 * @param {object} body 来自 preset.forgeBody
 * @returns geometry
 */
export function buildGeometry(body) {
  const kind = body.geomKind || 'arc_slash';
  const defs = kind === 'radial_burst' ? radialDefs()
    : kind === 'linear_thrust' ? thrustDefs()
      : kind === 'slash_lens' ? lensDefs()
        : ARC;
  // 冲击帧：slash_lens 的成片节奏是「0–0.20 蓄力 / 0.20–0.46 劈出 / 0.46 命中」，
  // 所以它的冲击帧落在 18（此前写死 [7]，落点还在蓄力段里，冲击帧特性会用错时刻）
  const impactFrames = kind === 'arc_slash' ? [7, 9]
    : kind === 'radial_burst' ? [7, 10]
      : kind === 'slash_lens' ? [18] : [7];

  const frames = [];
  // 完整弧采样（与帧无关）：渲染时用它建"距离场"，再按 p 扫出
  const fullPts = defs.map(d => {
    const arr = [];
    for (let k = 0; k <= 72; k++) {
      const u = k / 72;
      const q = quadPoint(d.p0, d.c, d.p1, u);
      arr.push({ x: q.x, y: q.y, u, nx: q.nx, ny: q.ny, tx: q.tx, ty: q.ty });
    }
    return arr;
  });

  for (let i = 0; i < FRAMES; i++) {
    const P = i / (FRAMES - 1);
    // 节奏（学 Pixel VFX Forge 的 craft 规则）：
    // 0–16% 前摇蓄力 → 16%–52% 快速缓出扫出 → 52% 之后定格并消散
    const sweepP = clamp01((P - 0.16) / 0.46);
    const t = 1 - Math.pow(1 - sweepP, 3);      // easeOutCubic
    const decay = P > 0.55 ? 1 - (P - 0.55) / 0.45 * 0.9 : 1;
    const strokes = [];
    let energy = 0;
    let head = null;

    defs.forEach((d, di) => {
      const p = clamp01((t - d.t0) / (d.t1 - d.t0));
      if (p <= 0.001) return;

      const steps = 72;
      const n = Math.max(2, Math.round(steps * p));
      const pts = [];
      for (let k = 0; k <= n; k++) {
        const u = (k / n) * p;
        const q = quadPoint(d.p0, d.c, d.p1, u);
        // 头部最亮，尾部衰减；再乘一个随时间收敛的整体亮度
        const s = 0.28 + 0.72 * Math.pow(u / Math.max(p, 1e-4), 1.6);
        pts.push({ x: q.x, y: q.y, tx: q.tx, ty: q.ty, nx: q.nx, ny: q.ny, u, s });
      }
      strokes.push({ ...d, di, pts, all: fullPts[di], p });
      energy = Math.max(energy, p);
      if (!head || d.w > 6) head = pts[pts.length - 1];
    });

    frames.push({
      t,
      P,
      decay,
      strokes,
      energy,
      impact: impactFrames.includes(i),
      center: head ? { x: head.x, y: head.y } : { x: 64, y: 64 },
      // 全局运动矢量：用于残影回读偏移
      motion: estimateMotion(strokes),
    });
  }

  return {
    kind,
    w: CANVAS,
    h: CANVAS,
    frames,
    impactFrames,
    signature: `${body.id}|${kind}|${body.palette.a}|${body.palette.b}`,
  };
}

function estimateMotion(strokes) {
  let vx = 0, vy = 0, n = 0;
  for (const s of strokes) {
    if (s.pts.length < 3) continue;
    const a = s.pts[Math.max(0, s.pts.length - 4)];
    const b = s.pts[s.pts.length - 1];
    vx += b.x - a.x; vy += b.y - a.y; n++;
  }
  if (!n) return { x: 1, y: -1 };
  const len = Math.hypot(vx, vy) || 1;
  return { x: vx / len, y: vy / len };
}

/** 归一化的形状描述符：给"跨主体复用"用的兼容层（0..1 参数域） */
export function normalizeGeometry(geom) {
  return {
    ...geom,
    frames: geom.frames.map(f => ({
      ...f,
      strokes: f.strokes.map(s => ({
        ...s,
        pts: s.pts.map(p => ({ ...p, x: p.x / geom.w, y: p.y / geom.h })),
      })),
    })),
  };
}

export { lerp };

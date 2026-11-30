/* ============================================================
   音频引擎：干声只读 + 湿声并行支路求和
   —— 每个特性节点独立烘焙成 wet buffer 并缓存；
      挂新节点时只渲染新增支路，其余复用（"特性不重算"）。
   ============================================================ */

import { mulberry32, clamp } from './util.js';

const SR = 44100;

export class AudioEngine {
  constructor() {
    this.sr = SR;
    this.body = null;
    this.dry = null;
    this.wet = null;
    this.cache = new Map();
    this.cacheHits = 0;
    this.lastMs = 0;
    this.ctx = null;
    this.nodes = [];
    this.startAt = 0;
    this.playing = false;
    this.dur = 0;
    this._pcm = null;
  }

  setBody(body, dry) {
    this.body = body;
    this.dry = dry;
    this.dur = dry.length / this.sr;
    this.cache.clear();
    this.wet = { L: new Float32Array(dry.length), R: new Float32Array(dry.length) };
    this._pcm = null;
  }

  /* ---------------- 烘焙调度 ---------------- */

  async bake(chain, element) {
    if (!this.dry) return { ms: 0, hits: 0, total: 0 };
    const t0 = performance.now();
    const parts = [];
    let hits = 0;
    let total = 0;

    // 元素层是"源"，永远排第一级；特性按链条顺序串在后面
    if (element) {
      total++;
      const key = `e:${element.id}|${this.body.id}`;
      if (this.cache.has(key)) { parts.push(this.cache.get(key)); hits++; }
      else {
        const r = await this.bakeElement(element);
        this.cache.set(key, r);
        parts.push(r);
      }
    }

    for (const trait of chain) {
      total++;
      const key = `t:${trait.id}|${this.body.id}|${element ? element.id : '-'}`;
      if (this.cache.has(key)) { parts.push(this.cache.get(key)); hits++; continue; }
      const r = await this.bakeTrait(trait, element);
      this.cache.set(key, r);
      parts.push(r);
    }

    this.wet = this.sum(parts);
    this.cacheHits = hits;
    this.lastMs = performance.now() - t0;
    this._pcm = null;
    return { ms: this.lastMs, hits, total };
  }

  /* 串联混音：part 依次叠进去，每一级都过一遍软限幅。
     tanh 是非线性的，所以"先 A 后 B"和"先 B 后 A"出来的波形不一样 ——
     链条顺序因此是真的 DSP 顺序，不是画着玩的。 */
  sum(parts) {
    const n = this.dry.length;
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    let stage = 0;
    for (const p of parts) {
      const g = Math.pow(0.78, stage);       // 越靠后越轻（前面几级已经把它压过一遍）
      const pl = p.L, pr = p.R;
      for (let i = 0; i < n; i++) {
        L[i] = Math.tanh((L[i] + pl[i] * g) * 1.02) * 0.92;
        R[i] = Math.tanh((R[i] + pr[i] * g) * 1.02) * 0.92;
      }
      stage++;
    }
    return { L, R };
  }

  /* ---------------- 单个特性支路 ---------------- */

  async bakeTrait(trait, element) {
    const n = this.dry.length;
    const octx = new OfflineAudioContext(2, n, this.sr);
    const src = octx.createBufferSource();
    src.buffer = this.toBuffer(octx, this.dry);
    const dest = octx.destination;
    const dsp = trait.dsp;

    if (trait.id === 'afterimage') {
      const merger = octx.createChannelMerger(2);
      merger.connect(dest);
      const split = octx.createChannelSplitter(2);
      src.connect(split);
      const taps = dsp.taps || 5;
      const spread = dsp.spreadMs || [40, 220];
      for (let k = 0; k < taps; k++) {
        const t = taps === 1 ? spread[0] : spread[0] + (spread[1] - spread[0]) * (k / (taps - 1));
        const dl = t / 1000;
        const dr = dl + 0.007 + k * 0.0021;
        const dL = octx.createDelay(2); dL.delayTime.value = dl;
        const dR = octx.createDelay(2); dR.delayTime.value = dr;
        const gL = octx.createGain(); gL.gain.value = 0.52 * Math.pow(0.66, k);
        const gR = octx.createGain(); gR.gain.value = 0.52 * Math.pow(0.66, k);
        split.connect(dL, 0, 0);
        split.connect(dR, 1, 0);
        dL.connect(gL); dR.connect(gR);
        gL.connect(merger, 0, 0);
        gR.connect(merger, 0, 1);
        // 简易反馈回路（3 次以内的梳状叠层）
        if (k < 2) {
          const fb = octx.createGain(); fb.gain.value = 0.24;
          const back = octx.createDelay(2); back.delayTime.value = dl * 1.5;
          dL.connect(back); back.connect(fb); fb.connect(dL);
        }
      }
      src.start(0);
    } else if (trait.id === 'glitch') {
      const g = this.granularize(this.dry, dsp);
      const b = octx.createBuffer(2, n, this.sr);
      b.copyToChannel(g.L, 0);
      b.copyToChannel(g.R, 1);
      const s2 = octx.createBufferSource();
      s2.buffer = b;
      const hp = octx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 150;
      const gain = octx.createGain(); gain.gain.value = 0.92;
      s2.connect(hp); hp.connect(gain); gain.connect(dest);
      s2.start(0);
    } else if (trait.id === 'impact') {
      const gain = octx.createGain();
      const lp = octx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 130;
      src.connect(gain); gain.connect(lp); lp.connect(dest);
      const times = this.strikeTimes();
      gain.gain.setValueAtTime(0.55, 0);
      for (const t of times) {
        const lead = (dsp.leadMs || 30) / 1000;
        gain.gain.setValueAtTime(0.85, Math.max(0, t - lead));
        gain.gain.linearRampToValueAtTime(0.02, Math.max(0.004, t - 0.006));
        gain.gain.linearRampToValueAtTime(2.55, t + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.6, Math.min(this.dur, t + 0.16));
      }
      const osc = octx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = dsp.hammerHz || 55;
      const og = octx.createGain();
      og.gain.setValueAtTime(0, 0);
      for (const t of times) {
        og.gain.setValueAtTime(0.9, Math.max(0.001, t - 0.028));
        og.gain.linearRampToValueAtTime(0.001, Math.max(0.002, t - 0.004));
        og.gain.linearRampToValueAtTime(0.75, t + 0.012);
        og.gain.exponentialRampToValueAtTime(0.001, Math.min(this.dur, t + 0.3));
      }
      osc.connect(og); og.connect(dest);
      osc.start(0); osc.stop(this.dur);
      src.start(0);
    } else if (trait.id === 'flare') {
      const conv = octx.createConvolver();
      conv.buffer = this.makeIR(octx, (dsp.decayMs || 400) / 1000, dsp.irHz || [2100, 3400, 5200]);
      const hp = octx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 780;
      const gain = octx.createGain(); gain.gain.value = 0.62;
      src.connect(conv); conv.connect(hp); hp.connect(gain); gain.connect(dest);
      src.start(0);
    } else {
      src.connect(dest);
      src.start(0);
    }

    const rendered = await octx.startRendering();
    return {
      L: new Float32Array(rendered.getChannelData(0)),
      R: new Float32Array(rendered.getChannelData(1)),
    };
  }

  /* ---------------- 元素支路（独立声学层） ---------------- */

  async bakeElement(el) {
    const n = this.dry.length;
    const octx = new OfflineAudioContext(2, n, this.sr);
    const dest = octx.destination;
    const dur = this.dur;

    // 低频锚点
    const osc = octx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = el.anchorHz;
    const og = octx.createGain();
    const peak = el.anchorHz > 1000 ? 0.1 : 0.3;
    og.gain.setValueAtTime(0, 0);
    og.gain.linearRampToValueAtTime(peak, 0.06);
    og.gain.setValueAtTime(peak * 0.9, dur * 0.7);
    og.gain.exponentialRampToValueAtTime(0.0005, dur);
    osc.connect(og); og.connect(dest);
    osc.start(0); osc.stop(dur);

    // 燃烧/结晶噪声层
    const nb = octx.createBuffer(2, n, this.sr);
    const rnd = mulberry32(el.seed || 11);
    for (let ch = 0; ch < 2; ch++) {
      const d = nb.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / this.sr;
        const nz = rnd() * 2 - 1;
        lp += (nz - lp) * 0.18;
        const env = Math.min(1, t / 0.08) * Math.exp(-Math.max(0, t - 0.5) * 1.6);
        d[i] = lp * env * 0.42;
      }
    }
    const ns = octx.createBufferSource();
    ns.buffer = nb;
    const bp = octx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = clamp(el.anchorHz * 4, 300, 3200);
    bp.Q.value = 0.8;
    const ng = octx.createGain(); ng.gain.value = 0.55;
    ns.connect(bp); bp.connect(ng); ng.connect(dest);
    ns.start(0);

    // 火星/碎裂瞬态
    const nb2 = octx.createBuffer(2, n, this.sr);
    const rnd2 = mulberry32((el.seed || 11) + 99);
    for (let ch = 0; ch < 2; ch++) {
      const d = nb2.getChannelData(ch);
      for (let i = 0; i < n; i++) {
        const t = i / this.sr;
        const crack = rnd2() > 0.9985 ? (rnd2() * 2 - 1) : 0;
        d[i] = crack * Math.exp(-t * 1.2) * 0.6;
      }
    }
    const ns2 = octx.createBufferSource();
    ns2.buffer = nb2;
    const hp2 = octx.createBiquadFilter(); hp2.type = 'highpass'; hp2.frequency.value = 2600;
    const g2 = octx.createGain(); g2.gain.value = 0.5;
    ns2.connect(hp2); hp2.connect(g2); g2.connect(dest);
    ns2.start(0);

    const rendered = await octx.startRendering();
    return {
      L: new Float32Array(rendered.getChannelData(0)),
      R: new Float32Array(rendered.getChannelData(1)),
    };
  }

  /* ---------------- 工具 ---------------- */

  toBuffer(ctx, pcm) {
    const b = ctx.createBuffer(2, pcm.L.length, this.sr);
    b.copyToChannel(pcm.L, 0);
    b.copyToChannel(pcm.R, 1);
    return b;
  }

  strikeTimes() {
    const prof = this.body?.dryProfile || { strikes: 3, spacing: 0.25 };
    const out = [];
    for (let i = 0; i < (prof.strikes || 3); i++) out.push(0.045 + i * (prof.spacing || 0.25));
    return out;
  }

  makeIR(ctx, dur, freqs) {
    const len = Math.max(64, Math.floor(dur * this.sr));
    const b = ctx.createBuffer(2, len, this.sr);
    const rnd = mulberry32(0x1f3a);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / this.sr;
        const env = Math.exp(-t * 7.5);
        let s = (rnd() * 2 - 1) * 0.35 * env;
        for (const f of freqs) s += Math.sin(2 * Math.PI * f * t + ch * 0.7) * 0.22 * Math.exp(-t * 5.2);
        d[i] = s * 0.55;
      }
    }
    return b;
  }

  /** 微切片重排 + 抽样保持降采样 + 位深量化 */
  granularize(dry, dsp) {
    const n = dry.length;
    const slice = Math.max(32, Math.round(((dsp.sliceMs || 12) / 1000) * this.sr));
    const hold = dsp.downsample || 4;
    const bits = dsp.bits || 6;
    const q = Math.pow(2, bits - 1);
    const rnd = mulberry32(0x5150);
    let L = new Float32Array(n), R = new Float32Array(n);

    for (let i = 0; i < n; i += slice) {
      const end = Math.min(n, i + slice);
      const r = rnd();
      const mode = r < 0.14 ? 'silence' : r < 0.4 ? 'reverse' : r < 0.58 ? 'dup' : 'normal';
      for (let j = 0; j < end - i; j++) {
        const o = i + j;
        let si;
        if (mode === 'reverse') si = i + (end - i - 1 - j);
        else if (mode === 'dup') si = i + Math.floor(j / 2);
        else si = o;
        si = clamp(si, 0, n - 1);
        const k = mode === 'silence' ? 0.06 : 1;
        L[o] = Math.round(clamp(dry.L[si] * k, -1, 1) * q) / q;
        R[o] = Math.round(clamp(dry.R[si] * k, -1, 1) * q) / q;
      }
    }

    // 抽样保持（降采样听感）
    const SL = new Float32Array(L);
    const SRr = new Float32Array(R);
    for (let i = 0; i < n; i++) {
      const base = Math.floor(i / hold) * hold;
      L[i] = SL[base]; R[i] = SRr[base];
    }
    return { L, R };
  }

  /* ---------------- 播放 ---------------- */

  async ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    return this.ctx;
  }

  async play() {
    if (!this.dry) return;
    const ctx = await this.ensureCtx();
    this.stop();
    const dryS = ctx.createBufferSource();
    dryS.buffer = this.toBuffer(ctx, this.dry);
    dryS.loop = true;

    const wetS = ctx.createBufferSource();
    wetS.buffer = this.toBuffer(ctx, this.wet || { L: this.dry.L, R: this.dry.R });
    wetS.loop = true;

    const master = ctx.createGain();
    master.gain.value = 0.95;
    dryS.connect(master);
    wetS.connect(master);
    master.connect(ctx.destination);

    const t = ctx.currentTime + 0.04;
    dryS.start(t); wetS.start(t);
    this.nodes = [dryS, wetS];
    this.startAt = t;
    this.playing = true;
  }

  stop() {
    for (const n of this.nodes) {
      try { n.stop(); } catch (e) { /* 已停止 */ }
    }
    this.nodes = [];
    this.playing = false;
  }

  progress() {
    if (!this.playing || !this.ctx || !this.dur) return 0;
    const el = this.ctx.currentTime - this.startAt;
    if (el < 0) return 0;
    return (el % this.dur) / this.dur;
  }

  /* ---------------- 波形 ---------------- */

  peaks(count = 96) {
    if (!this.dry) return new Float32Array(count);
    const dry = this.dry, wet = this.wet;
    const n = dry.length;
    const out = new Float32Array(count);
    const bucket = Math.floor(n / count);
    let peak = 1e-6;
    for (let i = 0; i < count; i++) {
      let m = 0;
      const s = i * bucket;
      for (let j = 0; j < bucket; j += 4) {
        const k = s + j;
        if (k >= n) break;
        const v = Math.abs(dry.L[k] * 0.9) + Math.abs(wet ? wet.L[k] : 0) * 0.55;
        if (v > m) m = v;
      }
      out[i] = m;
      if (m > peak) peak = m;
    }
    for (let i = 0; i < count; i++) out[i] = Math.pow(out[i] / peak, 0.72);
    return out;
  }

  /** 导出用：干声 + 湿声求和（不做限幅，保留原始动态） */
  mixdown() {
    const n = this.dry.length;
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      L[i] = clamp(this.dry.L[i] + (this.wet ? this.wet.L[i] * 0.9 : 0), -1, 1);
      R[i] = clamp(this.dry.R[i] + (this.wet ? this.wet.R[i] * 0.9 : 0), -1, 1);
    }
    return { L, R };
  }
}

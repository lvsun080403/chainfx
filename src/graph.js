/* ============================================================
   连线层：端口 → 绳子的投影
   —— 线是绳子，不是装饰：它反映三层链
       元素出端口 → 特性 element_in → trait_out → 下一节 chain_in → 主体
   —— 每条绳子都带一根透明的加宽命中路径，所以可以抓、可以剪、可以拖到头。
   ============================================================ */

const NS = 'http://www.w3.org/2000/svg';

export class WireLayer {
  constructor(svg, container) {
    this.svg = svg;
    this.container = container;
    this.links = new Map();   // key -> { hit, vis, a, b }
    this.temp = null;         // 手里那截绳子
    this.anchor = null;       // 绳子的固定端（container 坐标）
    this.tip = null;          // 自由端的当前点（弹簧）
    this.target = null;       // 自由端的目标点
    this.raf = 0;
    this.selected = null;
    this.resize();
  }

  /* ---------------- 坐标 ---------------- */

  rect() { return this.container.getBoundingClientRect(); }

  resize() {
    const r = this.rect();
    this.svg.setAttribute('viewBox', `0 0 ${Math.max(1, r.width)} ${Math.max(1, r.height)}`);
  }

  center(el) {
    const r = el.getBoundingClientRect();
    const s = this.rect();
    return { x: r.left + r.width / 2 - s.left, y: r.top + r.height / 2 - s.top };
  }

  pt(clientX, clientY) {
    const s = this.rect();
    return { x: clientX - s.left, y: clientY - s.top };
  }

  /* ---------------- 绳形 ---------------- */

  /* 走线槽：从出口横着出来，贴着两列之间的缝走一段，再横着进端口。
     只用一段三次贝塞尔（控制点都压在缝上），所以整条线是连续弯的，没有直角折点。 */
  gutter(a, b) {
    const lane = Math.max(a.x + 10, Math.min(a.x + 28, (a.x + b.x) / 2));
    if (b.x - lane < 6) return this.rope(a, b);
    // 略微不对称，读起来像被拉过的手工线，而不是印刷电路
    const t1 = 0.42 + (Math.sin(a.y * 0.13 + b.y * 0.07) * 0.12);
    const t2 = 1 - t1;
    const ay = a.y + (b.y - a.y) * (1 - t1) * 0.28;
    const by = b.y - (b.y - a.y) * t2 * 0.28;
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} `
      + `C ${lane.toFixed(1)} ${ay.toFixed(1)}, ${lane.toFixed(1)} ${by.toFixed(1)}, `
      + `${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }

  /* 绳形：横向跨度大就垂坠；几乎垂直就朝空档鼓一个弧（读作一根挂下来的绳）。
     每根绳的鼓度带一点由坐标决定的差异，避免整列线条像同一条复制出来的。 */
  rope(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const horiz = Math.abs(dx);
    const vert = Math.abs(dy);
    const wob = Math.sin(a.x * 0.07 + a.y * 0.13 + b.y * 0.05) * 3.4;

    if (horiz < 34) {
      const dir = dx === 0 ? 1 : Math.sign(dx);
      const bow = (Math.min(30, 12 + vert * 0.12) + wob) * dir;
      return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} `
        + `C ${(a.x + bow).toFixed(1)} ${(a.y + dy * 0.34).toFixed(1)}, `
        + `${(b.x + bow).toFixed(1)} ${(b.y - dy * 0.34).toFixed(1)}, `
        + `${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    }

    const sag = Math.min(38, 13 + horiz * 0.06) + wob;
    const off = Math.max(28, Math.min(160, horiz * 0.45));
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} `
      + `C ${(a.x + off).toFixed(1)} ${(a.y + sag).toFixed(1)}, `
      + `${(b.x - off).toFixed(1)} ${(b.y + sag * 0.72).toFixed(1)}, `
      + `${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }

  /* ---------------- 画 / 删 ---------------- */

  draw(key, fromEl, toEl, color, opts = {}) {
    let link = this.links.get(key);
    if (!link) {
      const hit = document.createElementNS(NS, 'path');
      hit.setAttribute('class', 'wire-hit');
      hit.dataset.key = key;
      const vis = document.createElementNS(NS, 'path');
      vis.setAttribute('class', 'wire');
      vis.dataset.key = key;
      this.svg.append(hit, vis);
      link = { hit, vis };
      this.links.set(key, link);
    }
    const a = this.center(fromEl);
    const b = this.center(toEl);
    const d = opts.gutter ? this.gutter(a, b) : this.rope(a, b);
    link.hit.setAttribute('d', d);
    link.vis.setAttribute('d', d);
    link.vis.setAttribute('stroke', color);
    link.vis.style.color = color;
    link.vis.classList.toggle('is-live', opts.live !== false);
    link.vis.classList.toggle('is-selected', this.selected === key);
    link.a = a;
    link.b = b;
    return link.vis;
  }

  remove(key) {
    const link = this.links.get(key);
    if (!link) return;
    link.hit.remove();
    link.vis.remove();
    this.links.delete(key);
    if (this.selected === key) this.selected = null;
  }

  clear(keep = []) {
    for (const key of [...this.links.keys()]) {
      if (!keep.includes(key)) this.remove(key);
    }
  }

  select(key) {
    this.selected = key;
    for (const [k, link] of this.links) link.vis.classList.toggle('is-selected', k === key);
  }

  /* 抓起来的那根先变暗，手里拉一截新的 */
  setHidden(key, on) {
    const link = this.links.get(key);
    if (!link) return;
    link.vis.classList.toggle('is-hidden', !!on);
    link.hit.style.pointerEvents = on ? 'none' : '';
  }

  showAll() {
    for (const [, link] of this.links) {
      link.vis.classList.remove('is-hidden');
      link.hit.style.pointerEvents = '';
    }
  }

  /* 剪断：绳子先弹一下再消失 */
  snip(key, done) {
    const link = this.links.get(key);
    if (!link) { done && done(); return; }
    link.vis.classList.add('is-cutting');
    link.hit.remove();
    setTimeout(() => {
      this.remove(key);
      done && done();
    }, 170);
  }

  /* ---------------- 命中 ---------------- */

  /* 客户端坐标 → 命中的绳子 key（沿路径采样，容差 9px） */
  hitTest(clientX, clientY) {
    const p = this.pt(clientX, clientY);
    let best = null;
    let bestD = 9;
    for (const [key, link] of this.links) {
      let total = 0;
      try { total = link.vis.getTotalLength(); } catch (e) { continue; }
      if (!total) continue;
      const steps = Math.max(10, Math.round(total / 9));
      for (let i = 0; i <= steps; i++) {
        const q = link.vis.getPointAtLength((total * i) / steps);
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < bestD) { bestD = d; best = key; }
      }
    }
    return best;
  }

  /* 某条绳子的两端（container 坐标） */
  ends(key) {
    const link = this.links.get(key);
    return link ? { a: { ...link.a }, b: { ...link.b } } : null;
  }

  /* ---------------- 手里那截绳子（带弹簧） ---------------- */

  startTemp(anchor, color) {
    this.stopTemp();
    const a = anchor && anchor.nodeType === 1 ? this.center(anchor) : { ...anchor };
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('class', 'wire is-temp');
    p.setAttribute('stroke', color);
    p.style.color = color;
    p.setAttribute('d', this.rope(a, a));
    this.svg.appendChild(p);
    this.temp = p;
    this.anchor = a;
    this.tip = { ...a };
    this.target = { ...a };
    this.spring();
  }

  spring() {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      if (!this.temp) return;
      this.tip.x += (this.target.x - this.tip.x) * 0.34;
      this.tip.y += (this.target.y - this.tip.y) * 0.34;
      this.temp.setAttribute('d', this.rope(this.anchor, this.tip));
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  moveTemp(clientX, clientY) {
    if (!this.temp) return;
    this.target = this.pt(clientX, clientY);
  }

  /* 自由端（用于放点判定/画端点圆点） */
  tipPoint() { return this.target ? { ...this.target } : null; }

  stopTemp() {
    cancelAnimationFrame(this.raf);
    if (this.temp) this.temp.remove();
    this.temp = null;
    this.anchor = null;
    this.tip = null;
    this.target = null;
  }
}

/* ============================================================
   应用编排：三层节点工作台
   ============================================================ */

import { ELEMENTS, TRAITS, forgeBody, traitById, elementById } from './preset.js';
import { buildGeometry, FRAMES, FPS } from './geom.js';
import { FXRenderer } from './render.js';
import { AudioEngine } from './audio.js';
import { synthDry } from './synth.js';
import { WireLayer } from './graph.js';
import { encodeGIF } from './gif.js';
import { encodeWAV, download, canvasToBlob, buildSheet } from './wav.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const state = {
  step: 2,
  tab: 'body',
  body: null,
  geom: null,
  chain: [],
  element: null,
  frames: [],
  stateColor: '#b5a186',
  audioMs: 0,
  fxMs: 0,
  hits: 0,
  total: 0,
  playing: false,
};

const renderer = new FXRenderer(128, 128);
const audio = new AudioEngine();
let wires = null;
window.__wiresRef = () => wires;
let lastIdx = -1;

/* ---------------- 记号系统：像素 sigil + 两字码 ---------------- */

// 元素记号是自绘的 5×5 像素图（每格 3px），和 128px 的像素引擎同一套语言
const SIGILS = {
  fire:    ['..#..', '.##..', '####.', '#####', '.###.'],
  frost:   ['#.#.#', '..#..', '#####', '..#..', '#.#.#'],
  thunder: ['..###', '..##.', '..#..', '.##..', '##...'],
  void:    ['..#..', '.#.#.', '#...#', '.#.#.', '..#..'],
};
const TRAIT_CODE = { afterimage: 'AF', glitch: 'GT', impact: 'IF', flare: 'CF' };

// 全线只用一套暖色：元素记号压低饱和度（靠形状分辨），特性是同色系四档亮度
/* 元素色相：要能一眼分辨（火橙 / 冰青 / 电紫 / 虚空品红）。
   只在 20px 的 sigil、带宽刻度、端口、元素绳、chip 圆点上出现，不铺大面积。 */
const EL_TINT = { fire: '#ff7a2f', frost: '#4fc9e0', thunder: '#9d7bff', void: '#c04fd8' };
const TR_TINT = { afterimage: '#ffd479', glitch: '#ffb020', impact: '#e09010', flare: '#c07c0c' };
const elTint = el => EL_TINT[el.id] || '#7d6a52';
const trTint = id => TR_TINT[id] || '#ffb020';

function sigil(id, color) {
  const bm = SIGILS[id] || SIGILS.void;
  const PX = 4;   // 20×20：在 13px 的行高旁边才立得住
  const w = bm[0].length * PX, h = bm.length * PX;
  let html = `<span class="sigil" style="color:${color};width:${w}px;height:${h}px" aria-hidden="true">`;
  for (let y = 0; y < bm.length; y++) {
    for (let x = 0; x < bm[y].length; x++) {
      if (bm[y][x] === '#') {
        html += `<i style="left:${x * PX}px;top:${y * PX}px;width:${PX}px;height:${PX}px"></i>`;
      }
    }
  }
  return html + '</span>';
}

const PLAY_GLYPH = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1.2 8.4 5 2 8.8z"/></svg>';
const STOP_GLYPH = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2.2 2.2h5.6v5.6H2.2z"/></svg>';

/* ---------------- 建 DOM ---------------- */

/* 把 "频段：80Hz 低频 · 混音盘 · 独立声学层" 拆成两行读数 */
function splitMeta(meta) {
  const parts = String(meta).split('·').map(s => s.trim());
  const head = parts.shift().replace(/^[^：:]*[：:]\s*/, '');
  return { a: head, b: parts.join(' · ') };
}

/* 特性参数：直接读 dsp，不做文案翻译 */
function traitParams(t) {
  const d = t.dsp || {};
  switch (t.id) {
    case 'afterimage':
      return [['TAPS', d.taps], ['SPREAD', `${d.spreadMs[0]}–${d.spreadMs[1]}ms`],
        ['FB', String(d.feedback).replace(/^0/, '')]];
    case 'glitch':
      return [['SLICE', `${d.sliceMs}ms`], ['DOWN', `÷${d.downsample}`], ['BITS', d.bits]];
    case 'impact':
      return [['LEAD', `${d.leadMs}ms`], ['HAMMER', `${d.hammerHz}Hz`], ['GATE', 'pre']];
    case 'flare':
      return [['DECAY', `${d.decayMs}ms`],
        ['IR', `${d.irHz.map(h => (h / 1000).toFixed(1)).join('/')}k`]];
    default:
      return [];
  }
}

/* 元素带宽：40Hz–6kHz 对数轴上的 14 段，亮到锚点频率为止 —— 是仪表，不是进度条 */
function bandTicks(hz) {
  const N = 14;
  const lo = Math.log(40);
  const hi = Math.log(6000);
  const t = (Math.log(Math.max(40, Math.min(6000, hz))) - lo) / (hi - lo);
  const lit = Math.max(1, Math.round(t * N));
  let html = '';
  for (let i = 0; i < N; i++) html += `<i class="${i < lit ? 'on' : ''}"></i>`;
  return html;
}

function buildElements() {
  $('#elements').innerHTML = ELEMENTS.map(el => {
    const c = elTint(el);
    const meta = splitMeta(el.meta);
    return `
    <div class="card el-card" data-el="${el.id}" style="--c:${c}">
      <div class="el-top">
        ${sigil(el.id, c)}
        <span class="el-name">${el.name}</span>
        <span class="el-kit">${el.kit}</span>
      </div>
      <div class="el-band" title="锚点 ${el.anchorHz}Hz">${bandTicks(el.anchorHz)}</div>
      <div class="el-desc">${el.desc}</div>
      <div class="el-spec"><span>${meta.a}</span><span>${meta.b}</span></div>
      <div class="port out diamond c-orange" data-port="element_out" data-el="${el.id}" style="color:${c}" title="拖到特性卡的元素入口"></div>
    </div>
  `;
  }).join('');
}

function buildTraits() {
  $('#traits').innerHTML = TRAITS.map(t => {
    const c = trTint(t.id);
    const params = traitParams(t)
      .map(([k, v]) => `<span><b>${k}</b>${v}</span>`).join('');
    return `
    <div class="card tr-card" data-trait="${t.id}" style="--c:${c}">
      <div class="tr-top">
        <span class="tr-code">${TRAIT_CODE[t.id] || t.id.slice(0, 2).toUpperCase()}</span>
        <span class="tr-name">${t.name}</span>
        <span class="tr-en">${t.en}</span>
      </div>
      <div class="tr-in"><span class="dia"></span><span class="lbl">${t.inLabel}</span></div>
      <div class="tr-params">${params}</div>
      <div class="port in diamond c-orange" data-port="element_in" data-trait="${t.id}" style="top:52px;color:${c}" title="元素入口"></div>
      <div class="port in c-dim" data-port="chain_in" data-trait="${t.id}" style="top:12px;right:-4px;left:auto;color:${c}" title="链式入口（点一下断开）"></div>
      <div class="port out c-cyan" data-port="trait_out" data-trait="${t.id}" style="bottom:12px;top:auto;color:${c}" title="拖到下一节或主体"></div>
      <div class="mount-note">MOUNTED</div>
      <button class="tr-cut" data-cut="${t.id}" title="只断开这一节（上下游自动接上）">×</button>
    </div>
  `;
  }).join('');
}

function buildBodyCard() {
  $('#bodyCard').innerHTML = `
    <div class="bc-head">
      <div class="bc-title"><span class="star"></span><span id="bcName">等待锻造</span></div>
      <div class="bc-meta" id="bcMeta">— · 128×128</div>
    </div>
    <div class="bc-stage">
      <div class="bc-canvas-wrap">
        <div class="bc-grid"></div>
        <canvas id="fx" width="128" height="128"></canvas>
        <div class="bc-badge" id="badge">DRY · 原始主体</div>
        <div class="bc-hint" id="bcHint">等待挂载特性节点…（当前为纯主体干声）</div>
      </div>
    </div>
    <div class="bc-audio">
      <div class="audio-row">
        <button class="play-fab" id="playBtn" title="播放 / 停止" aria-label="播放">${PLAY_GLYPH}</button>
        <div class="audio-state">
          <span class="bars is-idle" id="bars"><i></i><i></i><i></i><i></i></span>
          <span class="mon" id="monLabel">监听中 · 原始干声</span>
        </div>
        <span class="bake-pill" id="bakePill">原声干轨 · 0ms</span>
      </div>
      <canvas id="wave" width="1120" height="112"></canvas>
    </div>
    <div class="bc-chips" id="chips"></div>
    <div class="port in c-blue" id="bodyPort" data-port="trait_in" title="特性输入"></div>
  `;
}

/* ---------------- 锻造 ---------------- */

async function forge(text, opts = {}) {
  const t0 = performance.now();
  // 编译扫描线：一行琥珀从输入框底边扫下，读作"正在算"
  const sl = $('#scanline');
  if (sl) { sl.classList.remove('run'); void sl.offsetWidth; sl.classList.add('run'); }
  const body = forgeBody(text);
  state.body = body;
  state.chain = (opts.chain || [])
    .filter(id => TRAITS.some(t => t.id === id))
    .sort((a, b) => traitById(a).order - traitById(b).order);
  state.element = opts.el && ELEMENTS.some(e => e.id === opts.el) ? opts.el : null;
  state.step = 2;
  state.geom = buildGeometry(body);
  state.geom.grade = body.palette || { a: '#5ad2ff', b: '#a8ffe0' };
  state.frames = [];
  lastIdx = -1;

  const dry = synthDry(body);
  audio.setBody(body, dry);
  audio.stop();
  state.playing = false;

  $('#bcName').textContent = body.name;
  $('#bcMeta').textContent = `${body.en} · 128×128`;
  renderTokens(body.tokens);
  setStep(2);

  await rebake({ silent: true });
  if (!opts.silent) toast(`锻造完成 · ${body.name} · ${Math.round(performance.now() - t0)}ms`);
}

function renderTokens(tokens) {
  $('#tokenRow').innerHTML = tokens.map(t =>
    `<span class="token ${t.cls || ''}"><b>${t.role}</b>${t.text}</span>`
  ).join('');
}

/* ---------------- 烘焙 ---------------- */

function currentMods() {
  return {
    chain: state.chain.slice(),          // 顺序会传进渲染层：越靠后权重越低
    afterimage: state.chain.includes('afterimage'),
    glitch: state.chain.includes('glitch'),
    impact: state.chain.includes('impact'),
    flare: state.chain.includes('flare'),
    // 元素既是声学层也是视觉层：渲染侧按 id 选色带、描边与专属像素行为
    element: state.element,
    fire: state.element ? elementById(state.element) : null,
  };
}

async function rebake(opts = {}) {
  if (!state.body) return;
  const mods = currentMods();

  const t0 = performance.now();
  const vis = renderer.renderAll(state.geom, mods);
  state.frames = vis.canvases;
  state.fxMs = vis.ms;
  state.audioMs = vis.ms; // 音频烘焙完成前先显示视觉烘焙耗时
  lastIdx = -1;
  drawFrame(Math.min(state.frames.length - 1, Math.floor(state.frames.length * 0.44)));

  const chain = state.chain.map(traitById);
  const el = state.element ? elementById(state.element) : null;

  // 视觉先行：画面同步出结果，音频烘焙随后回填耗时（干声始终只读）
  updateAll();

  let res = { ms: 0, hits: 0, total: 0 };
  try {
    res = await audio.bake(chain, el);
  } catch (err) {
    console.warn('[bake] 音频图渲染失败，保留视觉烘焙结果：', err);
    state.bakeError = String((err && err.message) || err);
  }
  state.audioMs = res.ms;
  state.hits = res.hits;
  state.total = res.total;

  updateAll();

  if (!opts.silent && state.body) {
    try { await audio.play(); state.playing = true; syncBars(); } catch (e) { /* 未解锁 */ }
  }
  drawWave();
}

/* ---------------- 挂载 ---------------- */

async function mountTrait(id, opts = {}) {
  if (!state.body) { toast('先输入一句指令锻造主体'); return; }
  if (state.chain.includes(id)) { toast('该特性已接入，特性不重算'); return; }
  // 按 order 插进去，但不覆盖手工拖出来的顺序
  const at = state.chain.findIndex(x => traitById(x).order > traitById(id).order);
  state.chain.splice(at < 0 ? state.chain.length : at, 0, id);
  await rebake(opts);
  if (!opts.silent) toast(`${traitById(id).name} 已接入 · 增量烘焙`);
}

/* 把某节挪到 beforeId 之前（beforeId 为空 = 挪到末节） */
function placeTrait(id, beforeId) {
  if (!state.chain.includes(id)) return false;
  const rest = state.chain.filter(x => x !== id);
  const at = beforeId ? rest.indexOf(beforeId) : rest.length;
  rest.splice(at < 0 ? rest.length : at, 0, id);
  if (rest.join() === state.chain.join()) return false;
  state.chain = rest;
  return true;
}

async function unmountTrait(id, opts = {}) {
  if (!state.body || !state.chain.includes(id)) return false;
  state.chain = state.chain.filter(x => x !== id);
  await rebake(opts);
  if (!opts.silent) toast(`${traitById(id).name} 已断开 · 其余特性保留`);
  return true;
}

async function clearElement(opts = {}) {
  if (!state.body || !state.element) return false;
  const name = elementById(state.element).name;
  state.element = null;
  await rebake(opts);
  if (!opts.silent) toast(`${name} 已退出 · 回到主体原声`);
  return true;
}

async function injectElement(id, opts = {}) {
  if (!state.body) { toast('先输入一句指令锻造主体'); return; }
  if (state.element === id) { toast('该元素已注入'); return; }
  state.element = id;
  await rebake(opts);
  if (!opts.silent) toast(`${elementById(id).name} 注入 · 干声不变，独立声学层叠加`);
}

function resetChain() {
  if (!state.body) return;
  state.chain = [];
  state.element = null;
  rebake();
  toast('已回到干声基准 · DRY');
}

/* ---------------- UI 同步 ---------------- */

/* 卡片顺序跟着链条走：已接入的按链序排在前面，未接入的按自然序跟在后面
   —— 这样"绳子往哪接"和"卡片排第几"永远是同一件事，不会出现绳子上跳下跳 */
function syncTraitDom() {
  const host = $('#traits');
  if (!host) return;
  const cards = [...host.querySelectorAll('.tr-card')];
  const rank = id => {
    const i = state.chain.indexOf(id);
    return i >= 0 ? i : 100 + traitById(id).order;
  };
  const want = cards.slice().sort((a, b) => rank(a.dataset.trait) - rank(b.dataset.trait));
  const same = want.every((c, i) => c === cards[i]);
  if (same) return;
  want.forEach(c => host.appendChild(c));
  host.classList.add('is-reordering');
  setTimeout(() => host.classList.remove('is-reordering'), 220);
}

function updateAll() {
  if (!state.body) return;
  syncTraitDom();
  const n = state.chain.length;
  const el = state.element ? elementById(state.element) : null;

  let badge, color;
  if (!n && !el) { badge = 'DRY · 原始主体'; color = '#b5a186'; }
  else if (el) { badge = `3-TIER · ${el.name}注入`; color = '#ffd479'; }
  else { badge = `LIVE · +${n} 特性`; color = '#ffb020'; }

  state.stateColor = color;
  const card = $('#bodyCard');
  card.style.setProperty('--state', color);
  card.classList.toggle('is-live', !!(n || el));

  const b = $('#badge');
  b.textContent = badge;
  b.classList.remove('pulse');
  void b.offsetWidth;
  b.classList.add('pulse');

  // 音频行
  const ms = Math.max(1, Math.min(999, Math.round(state.audioMs)));
  if (!n && !el) $('#bakePill').textContent = '原声干轨 · 0ms';
  else if (el) $('#bakePill').textContent = `${ms}ms · ${n} 特性 + ${el.name}`;
  else $('#bakePill').textContent = `${ms}ms · ${n} 特性烘焙`;

  $('#monLabel').textContent = (n || el) ? '监听中 · 三层渲染音' : '监听中 · 原始干声';

  // 徽章 / 提示
  const hint = $('#bcHint');
  if (!n && !el) { hint.textContent = '等待挂载特性节点…（当前为纯主体干声）'; hint.classList.remove('hide'); }
  else { hint.classList.add('hide'); }

  // chips
  const chips = $('#chips');
  if (!n && !el) {
    chips.innerHTML = `<span class="bc-empty">尚无特性节点接入</span>`;
  } else {
    chips.innerHTML = state.chain.map((id, i) => {
      const t = traitById(id);
      const useEl = i === 0 && el;
      const label = useEl ? `${el.name[0]}·${t.name}` : t.name;
      const c = useEl ? elTint(el) : trTint(t.id);
      // 序号 = 这一级在链条里的位置，也是它的处理顺序
      return `<span class="chip" style="--c:${c}" title="第 ${i + 1} 级"><b class="chip-n">${i + 1}</b><span class="dotc"></span>${label}</span>`;
    }).join('') + (el && !n ? `<span class="chip" style="--c:${elTint(el)}"><b class="chip-n">1</b><span class="dotc"></span>${el.name}</span>` : '');
  }

  // 特性卡状态
  $$('.tr-card').forEach(cardEl => {
    const id = cardEl.dataset.trait;
    const mounted = state.chain.includes(id);
    cardEl.classList.toggle('is-mounted', mounted);
    const lbl = cardEl.querySelector('.tr-in .lbl');
    const inBox = cardEl.querySelector('.tr-in');
    const isHead = state.chain[0] === id;
    // 链首才吃元素、非链首才有上游 —— 端口据此显示，避免出现"永远接不上的空输入"
    cardEl.classList.toggle('is-head', mounted && isHead);
    if (el && isHead) {
      lbl.textContent = `已接 ${el.name}（独立声学层）`;
      inBox.classList.add('is-fire');
      inBox.style.borderColor = `${elTint(el)}44`;
      inBox.style.color = elTint(el);
    } else if (el && mounted) {
      lbl.textContent = '跟随链式上游 · 元素透传';
      inBox.classList.remove('is-fire');
      inBox.style.borderColor = '';
      inBox.style.color = '';
    } else {
      lbl.textContent = traitById(id).inLabel;
      inBox.classList.remove('is-fire');
      inBox.style.borderColor = '';
      inBox.style.color = '';
    }
    // 已连接的输入端口内芯填实 —— 它是"可以点一下断开"的唯一标志
    const ci = cardEl.querySelector('[data-port="chain_in"]');
    const ei = cardEl.querySelector('[data-port="element_in"]');
    if (ci) ci.classList.toggle('is-linked', mounted && state.chain[0] !== id);
    if (ei) ei.classList.toggle('is-linked', mounted && isHead && !!el);
  });

  $$('.el-card').forEach(cardEl => {
    cardEl.classList.toggle('is-armed', cardEl.dataset.el === state.element);
  });

  updateHero();
  refreshWires();
  drawWave();
  syncBars();

  const status = $('#statusPill');
  if (status) {
    const durMs = Math.round((audio.dur || 0) * 1000);
    if (!n && !el) {
      status.innerHTML = `<b>${state.body.name}</b> · <span class="k">DRY</span> 干声骨架 ${durMs}ms · 只读`;
    } else {
      const tail = el ? ` + ${el.name}` : '';
      status.innerHTML = `<b>${state.body.name}</b> · <span class="k">${n} 特性${tail}</span> · 干声只读 + 湿声并行叠加`;
    }
  }
  const cache = $('#cachePill');
  if (cache) cache.textContent = `cache · ${state.hits || 0} / ${state.total || 0} 节点命中`;
}

function updateHero() {
  const kicker = $('#kicker'), h1 = $('#headline'), sub = $('#subhead');
  if (!state.body) {
    kicker.textContent = 'CUE 01 · 物理内核锻造';
    h1.textContent = '一句指令生成像素技能主体';
    sub.textContent = '自动构建纯物理几何场 + 独立主体干声骨架';
    return;
  }
  const n = state.chain.length;
  const el = state.element ? elementById(state.element) : null;
  const first = state.chain.length ? traitById(state.chain[0]) : traitById('afterimage');
  const last = state.chain.length ? traitById(state.chain[state.chain.length - 1]) : null;

  if (state.step === 3) {
    kicker.textContent = '元素 → 特性 → 主体';
    h1.textContent = '全链路三层实时音画架构';
    sub.textContent = '一次制作 · 自由连线 · 零组合爆炸';
    return;
  }
  if (el) {
    const glow = el.id === 'fire' ? '炽焰' : el.id === 'frost' ? '霜晶' : el.id === 'thunder' ? '电弧' : '虚空';
    kicker.textContent = `CUE 06 · ONE MORE THING · ${el.name}注入`;
    h1.textContent = `${el.name} → ${first.name} → ${state.body.name}`;
    sub.textContent = `主体干声不变 · 特性不重算 · ${Math.max(1, Math.min(999, Math.round(state.audioMs)))}ms 实时烘焙${glow}音画`;
    return;
  }
  if (!n) {
    kicker.textContent = `CUE 0${state.step} · 物理主体原声`;
    h1.textContent = `${state.body.name}·原始干声基准`;
    sub.textContent = `${state.body.dryLabel} · 后续挂载绝不改动原声`;
    return;
  }
  kicker.textContent = `CUE 0${n + 1} · 接入特性（+${n}）`;
  h1.textContent = `${last.name} → ${state.body.name}`;
  sub.textContent = last.screen;
}

function syncBars() {
  const bars = $('#bars');
  if (!bars) return;
  bars.classList.toggle('is-idle', !state.playing);
}

/* ---------------- 连线 ---------------- */

function refreshWires() {
  if (!wires || !state.body) return;
  wires.resize();
  const keep = [];
  const chain = state.chain;

  // 先清掉上一轮"已连接"的标记
  document.querySelectorAll('.port.in.is-linked').forEach(p => p.classList.remove('is-linked'));

  // 元素 → 链首的 element_in（链为空时直接进主体）
  if (state.element) {
    const el = elementById(state.element);
    const from = document.querySelector(`.el-card[data-el="${state.element}"] .port.out`);
    const target = chain.length
      ? document.querySelector(`.tr-card[data-trait="${chain[0]}"] .port.in[data-port="element_in"]`)
      : $('#bodyPort');
    if (from && target) {
      wires.draw(`e:${state.element}`, from, target, elTint(el), { gutter: true });
      keep.push(`e:${state.element}`);
      target.classList.add('is-linked');
    }
  }

  // 链条：每一节的出端口 → 下一节的 chain_in，末节回主体
  chain.forEach((id, i) => {
    const from = document.querySelector(`.tr-card[data-trait="${id}"] .port.out`);
    const next = chain[i + 1];
    const target = next
      ? document.querySelector(`.tr-card[data-trait="${next}"] .port.in[data-port="chain_in"]`)
      : $('#bodyPort');
    if (!from || !target) return;
    wires.draw(`t:${id}`, from, target, trTint(id));
    keep.push(`t:${id}`);
    target.classList.add('is-linked');
  });

  wires.clear(keep);
  document.body.classList.toggle('has-wires', keep.length > 0);
}

/* ---------------- 绘制 ---------------- */

function drawFrame(idx) {
  const c = $('#fx');
  if (!c) return;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);
  const f = state.frames[idx];
  if (f) ctx.drawImage(f, 0, 0);
  lastIdx = idx;
}

function drawWave() {
  const c = $('#wave');
  if (!c) return;
  const ctx = c.getContext('2d');
  const w = c.width, h = c.height;
  ctx.clearRect(0, 0, w, h);
  if (!audio.dry) return;

  const peaks = audio.peaks(88);
  const bw = w / peaks.length;
  const mid = h / 2;
  const col = state.stateColor;

  ctx.shadowColor = col;
  ctx.shadowBlur = 0;
  for (let i = 0; i < peaks.length; i++) {
    const v = Math.pow(peaks[i], 0.72);
    const bh = Math.max(2, v * (h - 14));
    const x = i * bw + bw * 0.2;
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.35 + v * 0.6;
    ctx.fillRect(x, mid - bh / 2, Math.max(2, bw * 0.55), bh);
  }
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;

  // 中线
  ctx.fillStyle = 'rgba(255,196,120,.12)';
  ctx.fillRect(0, mid, w, 1);

  if (state.playing || audio.playing) {
    const p = audio.progress();
    const x = Math.max(1, Math.min(w - 1, p * w));
    ctx.fillStyle = '#ffd479';
    ctx.globalAlpha = 0.95;
    ctx.fillRect(x, 4, 2, h - 8);
    ctx.globalAlpha = 1;
  }
}

/* ---------------- 循环 ---------------- */

function loop() {
  requestAnimationFrame(loop);
  if (!state.frames.length) return;
  const total = state.frames.length;
  let idx;
  if (audio.playing) {
    idx = Math.min(total - 1, Math.floor(audio.progress() * total));
  } else {
    idx = Math.min(total - 1, Math.floor(total * 0.44));
  }
  if (idx !== lastIdx) drawFrame(idx);
  if (audio.playing) drawWave();
}

/* ---------------- 事件 ---------------- */

let drag = null;

function bindEvents() {
  // 首次交互解锁音频
  window.addEventListener('pointerdown', () => { audio.ensureCtx().catch(() => {}); }, { once: true });

  $('#btn-forge').addEventListener('click', () => forge($('#prompt').value));
  $('#prompt').addEventListener('keydown', e => { if (e.key === 'Enter') forge($('#prompt').value); });

  $$('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('.tab').forEach(t => t.classList.remove('is-active'));
      tab.classList.add('is-active');
      const isTrait = tab.dataset.tab === 'trait';
      state.tab = tab.dataset.tab;
      $('#composer').classList.toggle('is-trait', isTrait);
      if (isTrait) $('#prompt').value = '空间故障撕裂';
      $('#forgeLabel').textContent = isTrait ? '生成特性' : '生成主体';
      $('#prompt').placeholder = isTrait ? '输入特性名，例如：空间故障撕裂' : '输入技能名，例如：次元斩击';
      if (isTrait) $('#prompt').value = '空间故障撕裂';
      else $('#prompt').value = state.body ? state.body.name : '次元斩击';
    });
  });

  $('#btn-reset').addEventListener('click', resetChain);

  $('#playBtn').addEventListener('click', async () => {
    if (!state.body) return;
    if (audio.playing) { audio.stop(); state.playing = false; }
    else { await audio.play(); state.playing = true; }
    $('#playBtn').innerHTML = state.playing ? STOP_GLYPH : PLAY_GLYPH;
    $('#playBtn').setAttribute('aria-label', state.playing ? '停止' : '播放');
    $('#wave').classList.toggle('is-dim', !state.playing);
    syncBars();
    drawWave();
  });

  // 已连接的输入端口：再点一下断开（element_in = 撤元素，chain_in = 断开这一节）
  let lastLinkUp = 0;
  window.__markLinkUp = () => { lastLinkUp = performance.now(); };
  $('#graph').addEventListener('click', e => {
    const p = e.target instanceof Element ? e.target.closest('.port.in') : null;
    if (!p || !p.classList.contains('is-linked')) return;
    if (performance.now() - lastLinkUp < 350) return;   // 刚拖完的那一下不算
    e.stopPropagation();
    const kind = p.dataset.port;
    if (kind === 'element_in') {
      if (state.element) { clearElement(); toast('元素线已断开'); }
    } else if (kind === 'chain_in') {
      const tid = p.dataset.trait;
      if (tid && state.chain.includes(tid)) {
        unmountTrait(tid);
        toast(`${traitById(tid).name} 已断开 · 上游直接接到下一节`);
      }
    }
  });

  // 键盘：1–4 挂特性（按 order），Q W E R 注元素，ESC 关交付滑单
  window.addEventListener('keydown', e => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key.toLowerCase();
    const elKeys = { q: 'fire', w: 'frost', e: 'thunder', r: 'void' };
    if (elKeys[key]) { injectElement(elKeys[key]); e.preventDefault(); return; }
    if (key === 'escape') {
      if (!$('#modal').hidden) { $('#modal').hidden = true; e.preventDefault(); }
      return;
    }
    if (/^[1-4]$/.test(key)) {
      const t = TRAITS.find(x => x.order === Number(key));
      if (t) { mountTrait(t.id); e.preventDefault(); }
    }
  });

  $$('.step').forEach(btn => {
    btn.addEventListener('click', () => {
      const n = Number(btn.dataset.step);
      if (n === 3) { setStep(3); toast('CUE 03 · 三层连线已通'); }
      else if (n === 2) { setStep(2); toast('CUE 02 · 特性节点可复用'); }
      else { setStep(1); toast('CUE 01 · 改一句描述就能重铸主体'); }
    });
  });

  // 端口拖拽
  window.addEventListener('pointerdown', onPortDown);
  // 卡片点击 = 挂载/卸载切换（中间那节点一下就只掉它自己，上下游自动接上）
  $('#traits').addEventListener('click', e => {
    const cut = e.target.closest('.tr-cut');
    if (cut) {
      e.stopPropagation();
      const id = cut.dataset.cut;
      if (state.chain.includes(id)) unmountTrait(id);
      return;
    }
    const card = e.target.closest('.tr-card');
    if (!card) return;
    if (e.target.closest('.port')) return;
    const id = card.dataset.trait;
    if (state.chain.includes(id)) unmountTrait(id);
    else mountTrait(id);
  });
  $('#elements').addEventListener('click', e => {
    const card = e.target.closest('.el-card');
    if (!card) return;
    if (e.target.closest('.port')) return;
    injectElement(card.dataset.el);
  });

  window.addEventListener('resize', () => { refreshWires(); });
  if (window.ResizeObserver) {
    new ResizeObserver(() => refreshWires()).observe($('#graph'));
  }
  window.addEventListener('scroll', () => refreshWires(), { passive: true });

  // 导出
  $('#btn-export').addEventListener('click', () => {
    if (!state.body) { toast('先锻造主体再导出'); return; }
    $('#modal').hidden = false;
  });
  $('#modalClose').addEventListener('click', () => { $('#modal').hidden = true; });
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') $('#modal').hidden = true; });
  $$('.export-item').forEach(btn => {
    btn.addEventListener('click', () => doExport(btn.dataset.export));
  });
}

function onPortDown(e) {
  if (!state.body) return;
  const el = e.target instanceof Element ? e.target : null;

  // ① 抓到绳子：把这根绳从下游拽下来
  const hitPath = el && el.closest('.wire-hit');
  if (hitPath && hitPath.dataset.key) { startRopeDrag(e, hitPath.dataset.key); return; }

  // ② 抓到端口：拉一根新绳
  const port = el && el.closest('.port.out');
  if (!port) return;
  e.preventDefault();
  e.stopPropagation();
  const kind = port.dataset.port === 'element_out' ? 'element' : 'trait';
  const id = kind === 'element' ? port.dataset.el : port.dataset.trait;
  const color = kind === 'element' ? elTint(elementById(id)) : trTint(id);

  drag = { mode: 'port', kind, id, x0: e.clientX, y0: e.clientY, moved: false };
  wires.startTemp(port, color);
  document.body.classList.add('is-roping');

  window.addEventListener('pointermove', onPortMove);
  window.addEventListener('pointerup', onPortUp);
}

/* 抓绳：固定端留在源端口，自由端跟着指针走 */
function startRopeDrag(e, key) {
  const isEl = key.startsWith('e:');
  const id = key.slice(2);
  const anchorEl = isEl
    ? document.querySelector(`.el-card[data-el="${id}"] .port.out`)
    : document.querySelector(`.tr-card[data-trait="${id}"] .port.out`);
  if (!anchorEl) return;
  e.preventDefault();
  e.stopPropagation();
  const color = isEl ? elTint(elementById(id)) : trTint(id);
  drag = {
    mode: 'rope', key, kind: isEl ? 'element' : 'trait', id,
    x0: e.clientX, y0: e.clientY, moved: false,
  };
  wires.select(key);
  wires.setHidden(key, true);
  wires.startTemp(anchorEl, color);
  document.body.classList.add('is-roping');
  window.addEventListener('pointermove', onPortMove);
  window.addEventListener('pointerup', onPortUp);
}

function onPortMove(e) {
  if (!drag) return;
  if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6) drag.moved = true;
  wires.moveTemp(e.clientX, e.clientY);
  markHot(nearestInPort(e.clientX, e.clientY, 48));
}

/* 拖拽中的落点高亮：指针附近 48px 内最近的输入端口会亮起来 */
function markHot(port) {
  document.querySelectorAll('.port.in.is-hot').forEach(p => { if (p !== port) p.classList.remove('is-hot'); });
  document.querySelectorAll('.tr-card.is-hot').forEach(c => c.classList.remove('is-hot'));
  if (!port) return;
  port.classList.add('is-hot');
  const card = port.closest('.tr-card');
  if (card) card.classList.add('is-hot');
}

/* 端口只有 7px，靠鼠标精确命中很难 —— 取 48px 内最近的输入端口当落点 */
function nearestInPort(clientX, clientY, radius = 48) {
  let best = null, bestD = radius;
  document.querySelectorAll('.port.in').forEach(p => {
    const r = p.getBoundingClientRect();
    if (!r.width) return;
    const d = Math.hypot(clientX - (r.left + r.width / 2), clientY - (r.top + r.height / 2));
    if (d < bestD) { bestD = d; best = p; }
  });
  return best;
}

async function onPortUp(e) {
  window.removeEventListener('pointermove', onPortMove);
  window.removeEventListener('pointerup', onPortUp);
  document.body.classList.remove('is-roping');
  wires.stopTemp();
  wires.showAll();
  if (!drag) return;

  const d = drag;
  drag = null;

  // 落点探针：elementFromPoint 会被绳子自己的命中路径挡住，所以整条命中链都过一遍，
  // 挑第一个真正的端口/卡片/主体（跨区域连接失败就是这个坑）
  const stack = document.elementsFromPoint
    ? document.elementsFromPoint(e.clientX, e.clientY)
    : [document.elementFromPoint(e.clientX, e.clientY)].filter(Boolean);
  const findIn = sel => {
    for (const n of stack) {
      const hit = n && n.closest ? n.closest(sel) : null;
      if (hit) return hit;
    }
    return null;
  };
  const inPort = findIn('.port.in') || nearestInPort(e.clientX, e.clientY, 48);
  const card = findIn('.tr-card');
  const onBody = !!findIn('#bodyCard');
  markHot(null);

  if (d.mode === 'rope') {
    await dropRope(d, { inPort, card, onBody });
    window.__markLinkUp?.();
    return;
  }

  if (!d.moved) {
    if (d.kind === 'trait') mountTrait(d.id);
    else injectElement(d.id);
    return;
  }
  window.__markLinkUp?.();
  // 端口拖拽与抓绳走同一套落点语义：落在哪张卡上 = 接在那张卡前面
  try {
    await dropRope(d, { inPort, card, onBody });
  } catch (err) {
    window.__lastDrop.stack = String(err && err.stack || err).slice(0, 300);
    toast('连接失败：' + (err && err.message ? err.message : err));
  }
}

/* 松手：落到哪就接到哪，落空就断开 */
async function dropRope(d, ctx) {
  const { inPort, card, onBody } = ctx;
  window.__lastDrop = { mode: d.mode, kind: d.kind, id: d.id, moved: d.moved,
    inPort: inPort ? `${inPort.dataset.port}:${inPort.dataset.trait || ''}` : null,
    card: card ? card.dataset.trait : null, onBody };

  // 没拖动就松手 = 剪断这根
  if (!d.moved) {
    wires.snip(d.key);
    if (d.kind === 'trait') await unmountTrait(d.id);
    else await clearElement();
    return;
  }

  if (d.kind === 'trait') {
    const before = inPort && inPort.dataset.port === 'chain_in' ? inPort.dataset.trait
      : (card && card.dataset.trait && card.dataset.trait !== d.id ? card.dataset.trait : null);
    const toBody = onBody || !!(inPort && inPort.dataset.port === 'trait_in');

    if (before) {
      if (placeTrait(d.id, before)) {
        await rebake();
        wires.select(`t:${d.id}`);
        toast(`${traitById(d.id).name} → ${traitById(before).name} 之前`);
      }
    } else if (toBody) {
      if (placeTrait(d.id, null)) {
        await rebake();
        wires.select(`t:${d.id}`);
        toast(`${traitById(d.id).name} → 主体入口（末节）`);
      }
    } else if (card && card.dataset.trait === d.id) {
      refreshWires();
    } else {
      await unmountTrait(d.id);
    }
    return;
  }

  // 元素绳：落到某节 = 注入并把那一节推到链首；落到主体 = 注入；落空 = 退出
  const tid = card ? card.dataset.trait : (inPort && inPort.dataset.trait);
  window.__lastDrop.tid = tid || null;
  window.__lastDrop.chainBefore = state.chain.slice();
  if (tid) {
    // 先把顺序改掉，再注入：注入内部的 rebake 会带着新顺序一次性重算，
    // 不会出现"元素进去了但顺序没动"的半截状态
    const reordered = state.chain[0] !== tid;
    if (reordered) state.chain = [tid, ...state.chain.filter(x => x !== tid)];
    toast(`${elementById(d.id).name} 注入 → 链首 ${traitById(tid).name}`);
    await injectElement(d.id, { silent: true });
  } else if (onBody) {
    await injectElement(d.id, { silent: true });
    toast(`${elementById(d.id).name} 注入主体`);
  } else {
    await clearElement();
  }
}

function setStep(n) {
  state.step = n;
  $$('.step').forEach(b => {
    const v = Number(b.dataset.step);
    b.classList.toggle('is-active', v === n);
    b.classList.toggle('is-done', v < n);
  });
  updateHero();
  if (n === 3) {
    $$('.wire').forEach(p => p.classList.add('is-live'));
    setTimeout(refreshWires, 40);
  }
}

/* ---------------- 导出 ---------------- */

async function doExport(kind) {
  const foot = $('#exportFoot');
  if (!state.body || !state.frames.length) { foot.textContent = '没有可导出的烘焙产物'; return; }
  const name = `${state.body.id}_${state.chain.length}t${state.element ? '_' + state.element : ''}`;
  foot.textContent = '正在打包…';

  try {
    if (kind === 'sheet') {
      const sheet = buildSheet(state.frames, 128, 128);
      const blob = await canvasToBlob(sheet);
      download(blob, `${name}_sheet.png`);
      foot.textContent = `精灵图已导出 · ${state.frames.length} 帧 · ${sheet.width}×${sheet.height}`;
    } else if (kind === 'gif') {
      const imgs = state.frames.map(c => c.getContext('2d').getImageData(0, 0, 128, 128));
      const blob = encodeGIF(imgs, 128, 128, Math.round(1000 / FPS));
      download(blob, `${name}.gif`);
      foot.textContent = `GIF 已导出 · ${(blob.size / 1024).toFixed(0)} KB · ${state.frames.length} 帧 · ${FPS}fps`;
    } else if (kind === 'wav') {
      const mix = audio.mixdown();
      const blob = encodeWAV(mix.L, mix.R, 44100);
      download(blob, `${name}.wav`);
      foot.textContent = `WAV 已导出 · ${(blob.size / 1024).toFixed(0)} KB · ${(audio.dur).toFixed(2)}s`;
    } else if (kind === 'json') {
      const graph = {
        body: {
          id: state.body.id, name: state.body.name, en: state.body.en,
          geomKind: state.body.geomKind, size: 128,
          palette: state.body.palette, dryProfile: state.body.dryProfile,
        },
        elements: state.element ? [elementById(state.element)].map(e => ({
          id: e.id, name: e.name, anchorHz: e.anchorHz, bus: e.bus,
        })) : [],
        traits: state.chain.map(id => {
          const t = traitById(id);
          return { id: t.id, name: t.name, en: t.en, dsp: t.dsp };
        }),
        edges: [
          ...state.chain.map(id => ({
            from: `trait:${id}`, fromPort: 'out',
            to: 'body:' + state.body.id, toPort: 'trait_in', kind: 'trait',
          })),
          ...(state.element ? [{
            from: `element:${state.element}`, fromPort: 'out',
            to: state.chain.length ? `trait:${state.chain[0]}` : `body:${state.body.id}`,
            toPort: state.chain.length ? 'element_in' : 'trait_in', kind: 'element',
          }] : []),
        ],
        bake: { audioMs: Math.round(state.audioMs), visualMs: Math.round(state.fxMs) },
      };
      download(new Blob([JSON.stringify(graph, null, 2)], { type: 'application/json' }), `${name}.json`);
      foot.textContent = '节点图 JSON 已导出 · 可直接回灌';
    }
  } catch (err) {
    foot.textContent = '导出失败：' + err.message;
  }
}

/* ---------------- Toast ---------------- */

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.innerHTML = `<span class="td"></span>${msg}`;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2100);
}

/* ---------------- 启动 ---------------- */

function init() {
  buildElements();
  buildTraits();
  buildBodyCard();
  wires = new WireLayer($('#wires'), $('#graph'));
  window.__wires = wires;                 // 开发期探针（?qa=wires）用
  bindEvents();
  requestAnimationFrame(loop);

  const q = new URLSearchParams(location.search);
  const prompt = q.get('prompt') || '次元斩击';
  const chain = (q.get('chain') || '').split(',').map(s => s.trim()).filter(Boolean);
  const el = q.get('el');

  // 首屏直接给出一个已锻造的主体（复刻视频里"已生成"的展示态）
  window.setTimeout(async () => {
    await forge(prompt, { silent: true, chain, el });
  }, 60);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
/* ============================================================
   资产库 + 「一句话 → 主体」解析器
   —— 复刻 STEP 01 的 AI 物理内核锻造（离线关键词内核，
      预留 window.DYENGINE_LLM 钩子接真实模型结构化输出）
   ============================================================ */

export const ELEMENTS = [
  {
    id: 'fire', icon: '🔥', name: '火元素', kit: 'FIRE KIT',
    colors: ['#ff3b1f', '#ffd166'], accent: '#ff8b3d',
    desc: '燃烧过载 + 火星爆破',
    meta: '频段：80Hz 低频 · 混音盘 · 独立声学层',
    anchorHz: 180, bus: 'element_fire', seed: 11,
  },
  {
    id: 'frost', icon: '❄', name: '霜元素', kit: 'FROST KIT',
    colors: ['#8fe6ff', '#eafcff'], accent: '#7dd3fc',
    desc: '结晶延迟 + 冰裂脆响',
    meta: '频段：4.2kHz 高频 · 混音盘 · 独立声学层',
    anchorHz: 4200, bus: 'element_frost', seed: 23,
  },
  {
    id: 'thunder', icon: '⚡', name: '雷元素', kit: 'THUNDER KIT',
    colors: ['#b48bff', '#eaf4ff'], accent: '#a78bfa',
    desc: '电弧抖动 + 瞬态过载',
    meta: '频段：1.6kHz 中高 · 混音盘 · 独立声学层',
    anchorHz: 1600, bus: 'element_thunder', seed: 37,
  },
  {
    id: 'void', icon: '◈', name: '虚空元素', kit: 'VOID KIT',
    colors: ['#8b5cf6', '#22d3ee'], accent: '#8b5cf6',
    desc: '空间吸附 + 反向混响',
    meta: '频段：60Hz 次低频 · 混音盘 · 独立声学层',
    anchorHz: 60, bus: 'element_void', seed: 53,
  },
];

export const TRAITS = [
  {
    id: 'afterimage', name: '残影拖尾', en: 'Afterimage', icon: '✦',
    color: '#22d3ee', port: 'c-cyan',
    inLabel: '未接元素（跟随主体）',
    dspLabel: 'DSP：多抽头元素残影回声',
    screen: '主体音效不变·实时叠加多抽头立体声残影回声',
    footer: 'DSP 渲染：干声不变 + 5 层立体声残影延迟',
    dsp: { type: 'multitap_delay', taps: 5, spreadMs: [40, 220], feedback: 0.42 },
    order: 1,
  },
  {
    id: 'glitch', name: '空间故障撕裂', en: 'GlitchTear', icon: '▤',
    color: '#34d399', port: 'c-green',
    inLabel: '像素扫描切片错位',
    dspLabel: 'DSP：微切片卡顿 + 降采样',
    screen: '像素水平错位撕裂·同步触发微切片卡顿与降采样',
    footer: 'DSP 渲染：+ 微切片卡顿 + 降采样数字撕裂',
    dsp: { type: 'granular_bitcrush', sliceMs: 12, downsample: 4, bits: 6 },
    order: 2,
  },
  {
    id: 'impact', name: '黑白冲击帧', en: 'ImpactFrame', icon: '▮',
    color: '#eaf4ff', port: 'c-white',
    inLabel: '作画级黑白闪帧',
    dspLabel: 'DSP：撞击前真空抽空重锤',
    screen: '作画级高反差闪烁·撞击前 30ms 真空抽空重锤',
    footer: 'DSP 渲染：+ 撞击前真空抽空重锤',
    dsp: { type: 'pre_transient_gate', leadMs: 30, hammerHz: 55 },
    order: 3,
  },
  {
    id: 'flare', name: '极光星芒', en: 'CrossFlare', icon: '✦',
    color: '#fbbf24', port: 'c-yellow',
    inLabel: '炽热白芯横光耀斑',
    dspLabel: 'DSP：星芒金属清鸣混响',
    screen: '炽热白芯横光耀斑·爆发瞬间注入金属清鸣星芒',
    footer: 'DSP 渲染：+ 金属清鸣星芒卷积',
    dsp: { type: 'metallic_ring', decayMs: 400, irHz: [2100, 3400, 5200] },
    order: 4,
  },
];

export const traitById = (id) => TRAITS.find(t => t.id === id);
export const elementById = (id) => ELEMENTS.find(e => e.id === id);

/* ---------------- 关键词内核 ---------------- */

const RULES = [
  { re: /斩|剑|刀|刃|slash|切/i, kind: 'slash_lens', en: 'DIMENSIONAL SLASH', field: '次元', timing: '三连' },
  { re: /爆|炸|裂|nova|burst|冲击/i, kind: 'radial_burst', en: 'NOVA BURST', field: '爆裂', timing: '双段' },
  { re: /刺|突|贯|thrust|枪|矛/i, kind: 'linear_thrust', en: 'PIERCING THRUST', field: '贯穿', timing: '单段' },
];

const MATERIAL_RULES = [
  { re: /火|焰|炎|flame|burn/i, mat: '炽焰', a: '#ff5a2a', b: '#ffd166', hint: 'fire' },
  { re: /冰|霜|雪|frost|ice/i, mat: '霜晶', a: '#7dd3fc', b: '#eafcff', hint: 'frost' },
  { re: /雷|电|thunder|lightning/i, mat: '雷弧', a: '#a78bfa', b: '#eaf4ff', hint: 'thunder' },
  { re: /暗|虚|影|void|shadow/i, mat: '虚空', a: '#8b5cf6', b: '#22d3ee', hint: 'void' },
  { re: /光|圣|星|holy|light/i, mat: '辉光', a: '#9bd6ff', b: '#ffffff', hint: 'frost' },
];

export function tokenize(text) {
  const toks = [];
  const push = (t, role, cls = '') => { if (t && !toks.some(x => x.text === t)) toks.push({ text: t, role, cls }); };
  const rule = RULES.find(r => r.re.test(text)) || RULES[0];
  push(rule.field, '场域');
  push(rule.timing, '时序');
  const mat = MATERIAL_RULES.find(m => m.re.test(text));
  if (mat) push(mat.mat, '材质', 't-mat');
  else push('像素', '材质', 't-mat');
  push(text.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').slice(0, 6) || '技能', '命名');
  push('干声骨架', '声学', 't-snd');
  return toks;
}

/**
 * 一句话 → 主体描述（AI 结构化输出的离线替身）
 * 若存在 window.DYENGINE_LLM（async (text) => bodyJSON），main.js 会优先调用它。
 */
export function forgeBody(raw) {
  const text = (raw || '').trim() || '次元斩击';
  const rule = RULES.find(r => r.re.test(text)) || RULES[0];
  const mat = MATERIAL_RULES.find(m => m.re.test(text));

  const palette = mat
    ? { core: '#ffffff', a: mat.a, b: mat.b }
    : { core: '#ffffff', a: '#3b52ff', b: '#63e2ff' };

  const strikes = rule.kind === 'slash_lens' ? 3 : rule.kind === 'radial_burst' ? 2 : 1;
  const id = 'body_' + Math.abs(hashString(text)).toString(36).slice(0, 6);

  return {
    id,
    name: text.slice(0, 10),
    en: rule.en,
    geomKind: rule.kind,
    strikes,
    palette,
    size: 128,
    tokens: tokenize(text),
    elementHint: mat ? mat.hint : null,
    dryProfile: {
      strikes,
      spacing: rule.kind === 'arc_slash' ? 0.25 : 0.34,
      impact: true,
      tail: 0.55,
    },
    // 副标题里的"干声骨架"描述
    dryLabel: (rule.kind === 'arc_slash' || rule.kind === 'slash_lens')
      ? '三连破空斩 + 空间裂口重击'
      : rule.kind === 'radial_burst'
        ? '起爆低频 + 二段扩散冲击'
        : '直线破空 + 枪尖贯穿重击',
  };
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h;
}

# chainfx · 链式音画引擎

一句话生成像素技能主体，再把「音画特性」一节一节挂上去——干声永远不被改写，每一节只重算自己那条支路。

纯前端 ES module，零依赖、零构建、零网络请求。128×128 像素画布 / 40 帧 / 26 fps / 1.538 秒一轮，画面帧号由音频进度驱动，所以音画天生对齐。

<p>
<img alt="Chrome" src="https://img.shields.io/badge/Chrome-Edge%20%2F%20Safari-4285F4?style=flat-square">
<img alt="no build" src="https://img.shields.io/badge/build-none-2ea44f?style=flat-square">
<img alt="no deps" src="https://img.shields.io/badge/dependencies-0-2ea44f?style=flat-square">
<img alt="code" src="https://img.shields.io/badge/code-5%2C093%20lines%20%2F%2026%20files-8957e5?style=flat-square">
<img alt="license" src="https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square">
</p>

![工作台：虚空元素 → 残影拖尾 → 次元斩击，右下角 3ms / 4 特性 / cache 5-5 命中](docs/images/console.jpg)

> 右下角那枚 3ms · 4 特性 · 虚空元素 是命中缓存后只重算一条支路的时间；冷启动首次烘焙是 90.3 ms，两者差多少、为什么差，见下面「自测读数」。

---

## 它解决什么

做像素技能特效的人都有过这个循环：改一个参数 → 重跑 → 看不出区别 → 再改。麻烦的不是画，是**试**。

这个工程把「试」做成了一张节点图：

- **主体（Body）** 是唯一不可变的基准：几何节奏 + 像素管线配色 + 干声骨架。
- **特性（Trait）** 是可复用的后处理节点：残影、故障撕裂、冲击帧、星芒。挂上去不碰主体，只多烘焙一条支路。
- **元素（Element）** 是可注入的原子层：火 / 霜 / 雷 / 虚空。注入后色带整条替换，但刀光的明暗结构不变。

所以「换一种试法」的代价不是重跑全片，而是**一条支路**——底栏的 `cache · N / M 节点命中` 就是这件事的实时读数。

![DRY 与 LIVE + 3-TIER 的 40 帧对照](docs/images/frames-dry-vs-live.png)

上图同一句「次元斩击」：上行是纯干声基准（无特性），下行挂了四个特性并注入火元素。像素逐帧比对有 8.9% 不同，但没有任何一帧是"另一套动画"——是同一份几何场被重新量化。

---

## 30 秒跑起来

```bat
:: Windows：双击，自动选端口并打开浏览器
start.cmd
```

或手动（任何系统，只要 Python 3）：

```bash
python serve.py 8123      # 未知路径回退到 index.html，端口被占自动顺延
```

打开 <http://127.0.0.1:8123/>。

> 必须走 http。`file://` 下 ES module 会被 CORS 拦住，双击 `index.html` 打不开。

**试一下最快的路径**：输入框打字「次元斩击」→ 生成主体 → 把「残影拖尾」右侧的圆环拖到主体左侧的蓝环 → 再把「火元素」的菱形拖到特性左侧 → 按播放。

URL 可以直接带上状态，方便分享某个烘焙态：

```
/?prompt=次元斩击&chain=afterimage,glitch,impact,flare&el=fire
```

`chain` 取 `afterimage|glitch|impact|flare`，`el` 取 `fire|frost|thunder|void`。

---

![三栏：元素原子群 / 特性层 / 特效主体](docs/images/live-mount.jpg)

左列是元素原子群（火/霜/雷/虚空），中间是可随手挂上去的特性层，右侧是被两者重新量化出来的特效主体。三栏之间是连线，不是菜单层级——所以"火 + 残影 + 斩击"这类组合是连出来的，不是选出来的。

## 三层到底是怎么落到代码的

### 一层：元素 — 独立总线，不污染干声

每个元素带 `colors / anchorHz / bus / seed`。视觉侧沿刀轨**外法线**生长火苗，长度随帧脉动；声学侧产出「锚点低频 + 带通燃烧噪声 + 火星瞬态」，挂在独立总线，与干声、湿声三路并行求和。干声缓冲从头到尾**只读**，这是能"随便试"的前提。

### 二层：特性 — 几何场驱动，不是给位图套滤镜

| 特性 | 画面 | DSP |
| --- | --- | --- |
| 残影拖尾 Afterimage | 沿运动反方向 5 个抽头偏移衰减叠加 | 5 组 `DelayNode`（40–220ms，左右差 7ms）→ `Gain` 指数衰减 → `ChannelMerger` |
| 空间故障撕裂 GlitchTear | 按行能量挑行水平错位、RGB 分离、丢扫描线 | 12ms 微切片（静音/反向/重复）+ 6bit 量化 + 4 倍降采样 → 高通 |
| 黑白冲击帧 ImpactFrame | 冲击帧阈值二值化 + 反相 + 白刻线 | 撞击前 30ms 增益压到 0.02 再抬到 2.55，叠 55Hz 重锤 |
| 极光星芒 CrossFlare | 以刀轨头部为源点画横光 + 四斜芒 + 白芯 | 合成金属 IR（2.1/3.4/5.2kHz 共振）→ `ConvolverNode` → 高通 |

四个后处理读的都是 `frame.strokes / frame.motion / frame.center`，不是像素。这是"能重光栅化到任意分辨率"的原因。

### 三层：主体 — 几何场 + 干声 + 导出

`buildGeometry()` 把「形状 + 时序」烘成 40 帧几何场；`synthDry()` 按同一张时间表合成干声；`renderAll()` 与 `audio.bake()` 分别吃这两份数据，帧号 = `floor(audio.progress() * 40)`。

---

## 画面是怎么"画"出来的：heat-field 管线

不是一层层往上叠像素，而是**每个图层往同一张 float heat 场里"加热"，最后统一量化成硬色带**。色带是最后一步截断出来的，不是画的时候混出来的——这是像素特效贴在背景上的关键。

```js
const th = BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5;   // 4×4 Bayer 有序抖动
v = clamp01(v + th * dither * 0.15);
const bi = clamp(Math.round(v * n), 1, n);             // n = 6，取 1–6 级
```

一份 recipe 就是一组图层，工程里实现 5 种：

| 图层 | 作用 | 关键参数 |
| --- | --- | --- |
| `slash()` | 刀光。**不是实心带，是一排沿法线的梳齿**：弧上每 ~2px 一根 1px 竖线，顶端白刃、中段青、根部蓝紫，每根长度独立抖动 | gain / width / offset / phase / trail |
| `ring()` | 冲击环，radius 随帧扩张、thickness 收缩 | r / thick / gain |
| `rays()` | 星芒与爆线，按角度与垂距算热度 | n / len / thick / rot / jitter |
| `blobs()` | 粒子：火星、碎屑，逐帧按 age 积分位置 | x/y/r/v |
| `flash()` | 全屏过曝（冲击帧用） | gain |

色带各 7 级（0 级作底，量化取 1–6）。火 / 霜 / 雷 / 虚空各有一条命名色带，注入元素时整条替换——所以火元素不是"叠一层橙"，而是同一份 heat 被暖色重新量化，明暗结构原样保留。

工艺细节：量化后扫 `alpha>24` 的 mask，删孤点、写外描边（`[6,8,26]`，火元素时 `[42,8,2]`）；时间轴做节奏重映射（前摇只留一颗搏动火星，16%–62% `easeOutCubic` 扫出，之后定格按噪声逐像素溶解）。**所有随机都走 `hash2()` 与 `mulberry32(seed)`**，同一份 recipe + 同一 seed 永远出同一组帧——所以能缓存、能导出、能复现。

---

## 音频：干声只读，湿声并行

`OfflineAudioContext` 烘焙，`dry` 从不被写。每个特性渲染成独立的 `wet` 缓冲再求和，`tanh(x * 1.02) * 0.92` 收尾软限幅。

增量缓存是这套架构的核心：

```js
const key = `t:${trait.id}|${body.id}|${elementId || '-'}`;
if (this.cache.has(key)) { hits++; return this.cache.get(key); }  // 命中：0 成本
const wet = await this.bakeTrait(trait, element);                 // 未命中：只算这条支路
```

挂第 4 个特性时，前 3 条直接命中；换元素时只有相关支路 key 变化。屏幕上那句 `⚡ {ms}ms · {n} 特性实时烘焙` 读的是 `performance.now()` 实测值，不是写死的。

**链条顺序 = 处理顺序**：渲染侧第 i 级权重 `1 − 0.22i`（下限 0.28），音频侧每级 `0.78^i` 且逐级过 `tanh`。非线性叠加不可交换，所以只换顺序、同三个特性，40 帧里也有 58,297 个像素（8.9%）变化。

### 自测读数（`tests.html`，headless Edge 实跑）

| 指标 | 实测 |
| --- | --- |
| 4 特性 + 火元素首烘 | **90.3 ms**（缓存 0/5，五条支路全算） |
| 同参数二次烘焙 | **10.7 ms**（命中 5/5） |
| 追加第 5 个特性 | 只烘 1 条支路（命中 5/6） |
| 湿声峰值 | 0.596（`tanh` 软限幅后 ≤1） |
| 湿声长度 | 67,846 采样，与干声完全等长 |
| GIF / WAV 编码 | 10,452 B / 35.9 ms；WAV 头与 data 段断言全过 |

这组数字就是"增量烘焙"的证明：从 90.3 ms 掉到 10.7 ms，掉的不是优化技巧，是同一套 key 缓存命中。

---

## 导出

右上「⤓ 导出」给四样东西：

| 产物 | 说明 |
| --- | --- |
| 条带 PNG | 40 帧横排，一帧 128×128，直接丢进引擎当 spritesheet |
| GIF | 自写 GIF89a 编码器（LZW + 全局调色板 + NETSCAPE 循环），不引第三方库 |
| WAV | 16bit PCM 立体声，1.538 秒 |
| JSON | 几何与 DSP 全参数，可再导入 |

本机实测（headless Edge）：GIF 128×128 样例 **10,452 B / 35.9 ms**；WAV 2ch·16bit 头与 data 段全部通过断言，干声 67,846 采样 = **1.538 s**，导出约 271 KB。

---

## 目录

```
index.html            工作台骨架（顶栏 / STEP / 锻造面板 / 三列节点图 / 状态栏 / 导出弹层）
tests.html            导出编码器与 DSP 图自测，结果直接渲染在页面上
start.cmd / serve.py  一键起本地静态服务（自动选端口 + SPA 回退）
assets/styles.css     暗色玻璃拟态、端口发光、连线流动动画、响应式两档
src/main.js           状态机与编排：forge / mountTrait / injectElement / rebake / 导出
src/preset.js         4 元素 + 4 特性定义、一句话 → 主体（关键词内核 + token 化）
src/geom.js           几何场：40 帧 @26fps，带切线法线与运动矢量
src/render.js         heat 场光栅化 + 四个特性后处理 + 元素注入
src/synth.js          干声骨架合成（三连破空斩 + 空间裂口重击）
src/audio.js          OfflineAudioContext 五支路 DSP + 增量缓存 + 播放 + 混音
src/graph.js          SVG 贝塞尔连线层（拖拽 / 吸附 / 流动虚线 / 剪断）
src/gif.js / wav.js   GIF89a 与 16bit WAV 编码、精灵图拼装、下载
probe.html / frames.html / strip.html / order.html / fx.html / check.html / dbg.html
                      开发期诊断页：A/B 对比、帧网格、条带、顺序实验、特性单测
```

代码量：`src/` 11 个文件 3,393 行，页面 9 个 738 行，样式 507 行，服务端 65 行。

---

## 已知边界（诚实说明）

- **「AI 生成」是离线关键字内核**：`forgeBody()` 用「斩 / 爆 / 刺 + 火 / 冰 / 雷 / 暗」做 token 映射，不是真模型。预留了 `window.DYENGINE_LLM = async (text) => bodyJSON` 钩子，接真模型时覆盖它即可，`forge()` 会优先调用。
- 主体只有 1 个、元素 4 个、特性 4 个。够验证三层语义，不够当产品。
- 窄屏（≤760px）三栏会变单列，此时连线层隐藏，链路靠卡片顺序 + chips 表达。
- 音画对齐依赖"帧号由音频进度驱动"，所以暂停时画面也会停——这是有意的。
- `synth.js` 还有两处 `Math.random()` 没换成 `mulberry32`，会让这两处不可复现（列在 TODO 里）。

---

## FAQ

**为什么不用 three.js / Web Audio 库？**
整套东西要能塞进一个 HTML + 几个 ES module，生产环境零依赖。Web Audio 原生 API 已经够画 DSP 图，`OfflineAudioContext` 就是"渲染器"。

**为什么画布只有 128×128？**
像素风是设计约束不是妥协：梳齿状刀光在 128px 下每根线才读得出来。几何场是矢量采样点，想放大改 `CANVAS` 一处即可重光栅化。

**能不能当剪辑软件用？**
不能。它是"一记招式"的炼钢炉：输入一句话，输出一套能直接进引擎的资产。

---

## English TL;DR

`chainfx` is a dependency-free, build-free node-based **audio-visual VFX forge** for pixel effects. A sentence becomes a *body* (geometry field + pixel pipeline + dry audio skeleton); traits (afterimage, glitch tear, impact frame, cross flare) mount onto it as reusable post-processing nodes; elements (fire, frost, thunder, void) swap the color ramp without touching the dry signal. Everything is baked incrementally in an `OfflineAudioContext` keyed by `trait|body|element`, the canvas re-rasterizes from a float *heat field* quantized to hard color bands, and exports are spritesheet PNG / GIF / WAV / JSON. 5,093 lines, 26 files, no `node_modules`.

---

## 许可

MIT。见 [LICENSE](LICENSE)。

界面文案与交互范式参考了公开演示中的三层节点式音画编辑器形态；本仓库内所有代码、几何场、色带、音频合成与截图均由本项目自行实现与生成，不含任何第三方素材文件。

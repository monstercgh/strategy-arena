# Strategy Arena · 低算力施工队分段任务单（CONSTRUCTION_PLAN.md）

> **使用方式**：将 `E:\Antigravity\strategy-arena` 设为当前工作区，切到低算力模型，**按顺序每次只派发一个 WP**。每个 WP 都附带了可直接复制的【施工指令模板】和【硬性验收命令】，上一个 WP 验收通过后再开工下一个。

---

## 施工总路线图（WP-01 → WP-07）

| 阶段 | 代号 | 核心产出 | 依赖 | 预估工作量 |
|---|---|---|---|---|
| 1 | `WP-01` | 数据拉取 + 统一跨资产月度面板（FRED + Ken French, 1971–2026） | 无 | 小（1脚本+校验） |
| 2 | `WP-02` | 12 策略核心引擎 `strategies.py` + 真实历史切片提取 | `WP-01` | 中 |
| 3 | `WP-03` | 参数化 6 体制合成引擎 + 真假混合打包 + 严格不变量测试套件 | `WP-02` | 中 |
| 4 | `WP-04` | 前端核心规则引擎 `core.js` + 双模存储 `storage.js` + Node 批量单测 | `WP-03` | 中 |
| 5 | `WP-05` | 手机优先交互图表组件 `charts.js`（Touch Scrubbing + 暗色高清 Retina） | `WP-03` | 中 |
| 6 | `WP-06` | 手机优先完整界面（`index.html` + `mobile.css` + `app.js` + `manifest.json`） | `WP-04`, `WP-05` | 较大（建议按子步骤自查） |
| 7 | `WP-07` | 零依赖局域网服务端 `server.js` + 扫码启动 `start.bat` + 端到端冒烟验收 | `WP-06` | 小 |

---

## WP-01：长周期原始数据抓取与月度面板清洗

- **目标文件**：
  - `engine/fetch_data.py`
  - `engine/build_panel.py`
- **必读文档**：`AGENTS.md`、`docs/MATH_AND_DATA_SPEC.md`（第 1–2 节）
- **关键防踩坑要求**：
  1. 仅使用 Python 3.14 标准库 + `requests` + `numpy`。
  2. `fetch_data.py` 抓取全部 FRED CSV 与 Ken French 4 个 ZIP 并保存到 `data/raw/`；单项失败打印错误但不中断其他序列下载，支持断点跳过（加 `--force` 强制刷新）。
  3. Ken French CSV 解析器必须**仅读取第一张月度 Value-Weighted 表**，匹配 `^\d{6},` 并在遇到空行或 `Annual`/`Equal` 标题立即停止，把 `-99.99`/`-999` 识别为缺失。
  4. `build_panel.py` 输出 `data/processed/real_monthly_panel.json`（覆盖 `1971-01` 至最新公共月份），包含所有资产月度回报、Ken French 因子、原始宏观列与**严格滞后 1 个月的观测宏观列**（`obs_cpi_yoy`, `obs_indpro_yoy`, `obs_unrate`）。
  5. **禁止用未来值回填**；OECD 外国短端利率若局部缺失，仅允许最多 6 个月 forward-fill，超出则按 `tb3ms + 历史利差均值` 兜底并打印告警。
- **验收命令**：
  ```powershell
  $py = "C:\Users\Admin\AppData\Local\Python\pythoncore-3.14-64\python.exe"
  & $py engine\fetch_data.py
  & $py engine\build_panel.py
  & $py -c "import json; d=json.load(open('data/processed/real_monthly_panel.json')); assert len(d['months'])>=600; assert d['months'][0]<='1972-01'; print('WP-01 PASS:', len(d['months']), d['months'][0], '->', d['months'][-1])"
  ```
- **可直接复制给施工队的指令**：
  > 请先阅读 `AGENTS.md` 和 `docs/MATH_AND_DATA_SPEC.md` 第 1–2 节，然后完成 `docs/CONSTRUCTION_PLAN.md` 中的 **WP-01**（创建 `engine/fetch_data.py` 和 `engine/build_panel.py`）。注意只能用 Python 3.14 标准库 + `requests` + `numpy`，严格遵守宏观 +1M 滞后和 Ken French CSV 解析防踩坑规则。完成后运行 WP-01 验收命令并贴出输出结果。

---

## WP-02：12 策略统一引擎与真实历史病例切片提取

- **目标文件**：
  - `engine/strategies.py`
  - `engine/metadata.py`（12 策略 `StrategyMeta` 与 6 体制 `RegimeMeta` 中文机制知识卡）
  - `engine/build_real_episodes.py`
- **必读文档**：`AGENTS.md`、`docs/ARCHITECTURE.md`（第 2 节）、`docs/MATH_AND_DATA_SPEC.md`（第 3 节）、`docs/SCHEMAS.md`（第 2–3 节）
- **关键防踩坑要求**：
  1. `strategies.py` 暴露纯函数 `compute_all_strategies(panel_dict, decision_idx=None, rng_seed=0)`，**必须同时兼容真实面板与合成面板**。
  2. 所有信号/波动率缩放必须严格 `t-1 -> t`（绝对无前视）；`all_weather`、`low_beta_bab`、`fx_carry`、`mean_reversion` 必须按公式扣除融资利差与换手滑点。
  3. `build_real_episodes.py` 从 `1973-01` 至 `最新-18M` 中提取 **90–110 个真实切片**（每个切片 `24M 观测 + 18M 演进`）：
     - 必选经典历史事件锚点（至少覆盖：1973 石油滞胀、1979 沃尔克紧缩、1987 崩盘、1994 债灾、1998 LTCM、2000 科网破裂、2007.08 量化地震、2008 全球金融危机、2011 欧债、2013 Taper、2015 大宗崩盘、2018 Q4、2020.03 美元荒、2022 股债双杀、2024 日元 Carry 冲击）并附准确中文 `event_title` 与 `mechanism_decode`；
     - 其余从跨年代的**温和扩张、再通胀、宽幅震荡期**均匀抽样，避免题库全都是危机！
  4. 输出 `data/processed/real_episodes.json`，严格符合 `SCHEMAS.md` 的 `Episode` 契约，且 `prompt` 下绝不含年份或历史名。
- **验收命令**：
  ```powershell
  $py = "C:\Users\Admin\AppData\Local\Python\pythoncore-3.14-64\python.exe"
  & $py engine\build_real_episodes.py
  & $py -c "import json; eps=json.load(open('data/processed/real_episodes.json', encoding='utf-8')); assert len(eps)>=80; s=set(eps[0]['future_engine']['strategy_monthly_returns'].keys()); assert len(s)==12; print('WP-02 PASS:', len(eps), 'episodes')"
  ```
- **可直接复制给施工队的指令**：
  > 请阅读 `AGENTS.md`、`docs/MATH_AND_DATA_SPEC.md` 第 3 节和 `docs/SCHEMAS.md` 第 2–3 节，完成 `docs/CONSTRUCTION_PLAN.md` 中的 **WP-02**（创建 `engine/metadata.py`、`engine/strategies.py`、`engine/build_real_episodes.py`）。所有公式严格按规范，禁止前视。完成后执行 WP-02 验收命令并汇报检查结果。

---

## WP-03：参数化合成状态机、真假混合打包与不变量测试套件

- **目标文件**：
  - `engine/synthetic_engine.py`
  - `engine/bundle_web.py`
  - `tests/test_engine.py`
- **必读文档**：`docs/MATH_AND_DATA_SPEC.md`（第 4 节）、`docs/SCHEMAS.md`（第 1、3 节）
- **关键防踩坑要求**：
  1. `synthetic_engine.py` 实现 6 体制 Markov 链 + 体制条件多元高斯/学生 t 抽样（Cholesky 分解如遇数值微负特征值做 `eigval clip + re-normalize` 兜底）+ AR(1) 宏观/流动性状态演化。
  2. 生成 **100 个确定性种子合成切片**（6 大体制均衡分布，且包含 55% 转折潜伏型 + 45% 持续延续型），全部送入 `WP-02` 的 `compute_all_strategies` 计算收益（真假同构！）。
  3. `bundle_web.py` 合并真实与合成切片、用固定种子打乱顺序、统一分配匿名 `ep_0001`..`ep_0200` ID、运行**敏感词泄露扫描**（正则检查整个 `prompt` 序列化文本中严禁出现 `19[789]\d|20[012]\d|真实|合成|real|synthetic|沃尔克|雷曼|疫情` 等泄露词！），最终输出 `web/data/episodes.js`（挂载 `window.STRATEGY_ARENA_BUNDLE`）。
  4. `tests/test_engine.py` 必须自动化验证 5 条铁律：
     - **零 NaN / Inf 检查**；
     - **零泄露扫描**（`prompt` 绝不泄露年份或真假）；
     - **防前视扰动测试**：修改某面板 `t+1` 及之后所有值，验证 `strategies.py` 在 `<= t` 的所有输出与 `prompt` 逐位完全一致！
     - **合成体制统计学检验**：`stagflation` 合成样本的股债平均相关性必须 `> +0.25`，`deflation_bust` 必须 `< -0.25`，`liquidity_crunch` 平均 `NFCI > +0.8` 且 `low_beta_bab` / `fx_carry` 收益显著为负；
     - **L5 陷阱校验**：`overfit_micro_alpha` 样本内 24M 平均夏普 `> 2.0`，样本外 12M 平均收益 `< 0`。
- **验收命令**：
  ```powershell
  $py = "C:\Users\Admin\AppData\Local\Python\pythoncore-3.14-64\python.exe"
  & $py engine\synthetic_engine.py
  & $py engine\bundle_web.py
  & $py tests\test_engine.py
  ```
- **可直接复制给施工队的指令**：
  > 请阅读 `docs/MATH_AND_DATA_SPEC.md` 第 4 节、`docs/SCHEMAS.md` 与 `engine/strategies.py`，完成 `docs/CONSTRUCTION_PLAN.md` 中的 **WP-03**（创建 `engine/synthetic_engine.py`、`engine/bundle_web.py`、`tests/test_engine.py`）。必须确保合成数据通过同一套 `strategies.py` 计算，并通过全部 5 项不变量测试。运行 WP-03 验收命令并贴出结果。

---

## WP-04：前端核心规则、自适应刷题器、双模存储与 Node 单测

- **目标文件**：
  - `web/js/core.js`（ES Module，浏览器与 Node 通用，零 DOM 依赖）
  - `web/js/storage.js`（优先 `/api/progress`，离线静默降级 `localStorage`，含 JSON 导出/导入）
  - `tests/test_core.mjs`（Node v24 原生执行，批量模拟 500 局验证计分、晋级、生存强平、LP 清盘与弱项加权抽题）
- **必读文档**：`docs/ARCHITECTURE.md`（第 3 节）、`docs/MATH_AND_DATA_SPEC.md`（第 5–6 节）、`docs/SCHEMAS.md`（第 3–4 节）
- **关键防踩坑要求**：
  1. `core.js` 必须纯函数化、严禁直接访问 `window`/`document`，以便在 Node 下直接 `import` 做自动化测试。
  2. 实现完整函数集：`createDefaultProfile()`、`selectNextEpisode(bundle, profile, options)`、`buildQuestionSpec(episode, level)`、`evaluateSubmission(episode, level, submission)`、`simulateSurvivalPath(episode, stepWeights)`、`updateProfileAfterRound(profile, roundResult)`、`exportRoundMarkdown(episode, level, submission, evalResult)`。
  3. 保证 L1–L5 全部题型都经过 `test_core.mjs` 验证，包括：高杠杆组合在 `liquidity_crunch` 触发 Margin Call、长期跑输触发 LP 清盘、L5 选中 `overfit_micro_alpha` 触发扣分与警示、以及连胜达标后 `unlocked_level` 正确晋级。
- **验收命令**：
  ```powershell
  node tests\test_core.mjs
  ```
- **可直接复制给施工队的指令**：
  > 请阅读 `AGENTS.md`、`docs/ARCHITECTURE.md` 第 3 节、`docs/MATH_AND_DATA_SPEC.md` 第 5–6 节和 `docs/SCHEMAS.md`，完成 `docs/CONSTRUCTION_PLAN.md` 中的 **WP-04**（创建 `web/js/core.js`、`web/js/storage.js`、`tests/test_core.mjs`）。`core.js` 不得依赖 DOM 以便 Node 单测。完成后执行 `node tests\test_core.mjs` 确认 100% 通过。

---

## WP-05：手机优先高精触控图表组件（`web/js/charts.js`）

- **目标文件**：
  - `web/js/charts.js`（零第三方库，纯 HTML5 Canvas 2D）
- **必读文档**：`AGENTS.md`（第 3 节手机规范）、`docs/ARCHITECTURE.md`（第 1、5 节）
- **关键防踩坑要求**：
  1. **高清 Retina 缩放**：根据 `window.devicePixelRatio` 缩放 Canvas 物理像素，防止手机屏模糊。
  2. **Touch Scrubbing（手指滑动查数）**：
     - 监听 `pointerdown` / `pointermove` / `pointerup`（兼容 iOS Safari 与 Android Chrome）；
     - 垂直滚动不卡顿：CSS 设置 `touch-action: pan-y`，横向滑动大于 `8px` 时激活垂直准星并回调顶部固定读数条（严禁在手指下方画浮窗被大拇指挡住！）。
  3. 提供 3 种专用图渲染函数：
     - `renderMultiLineChart(canvas, seriesList, labels, opts)`：用于【跨资产】【宏观】【利率管道】【风格】4 个 Tab 与开奖净值赛跑图（支持 0 轴虚线、100 基准线、点击图例开关单条曲线）。
     - `renderSurvivalDualBar(container, marginPct, lpPct)`：L4/L5 顶部双生存条（绿色安全 → 黄色预警 → 红色濒临强平/赎回）。
     - `renderMasteryRadar(canvas, masteryMap, labels)`：个人战绩页 6 体制能力雷达图。
  4. 响应屏幕旋转与 ResizeObserver 自适应重绘，宽度永远严格贴合容器，不撑破 `375px`。
- **验收命令**：
  ```powershell
  node -e "import('./web/js/charts.js').then(m => { for (const fn of ['renderMultiLineChart','renderSurvivalDualBar','renderMasteryRadar']) { if (typeof m[fn] !== 'function') throw new Error('missing ' + fn); } console.log('WP-05 EXPORTS OK'); })"
  ```
- **可直接复制给施工队的指令**：
  > 请阅读 `AGENTS.md` 第 3 节和 `docs/ARCHITECTURE.md` 第 1、5 节，完成 `docs/CONSTRUCTION_PLAN.md` 中的 **WP-05**（创建零依赖高清移动端 Canvas 图表组件 `web/js/charts.js`）。重点落实 `devicePixelRatio` 适配、手指横向 Scrubbing（读数回显顶部不遮挡手指）以及 `touch-action: pan-y` 不阻塞页面上下滚动。完成后执行 WP-05 验收命令。

---

## WP-06：手机优先完整前端应用与 PWA 封装

- **目标文件**：
  - `web/index.html`
  - `web/manifest.json`
  - `web/css/mobile.css`
  - `web/js/app.js`
- **必读文档**：`AGENTS.md`（第 3 节）、`docs/ARCHITECTURE.md`（第 1、3、5 节）、`docs/SCHEMAS.md`
- **关键防踩坑要求**：
  1. **严格按 `docs/ARCHITECTURE.md` 1.1 节线框实现手机竖屏优先排版**（`375px` 下零横向滚动，底部固定拇指操作条 + `env(safe-area-inset-bottom)` 留白，所有可点元素热区 `>= 44px`）。
  2. **四大视图（底部极简 Tab 或顶栏轻量抽屉切换）**：
     - **刷题主战区**：6灯市场语言体检条 → 4-Tab 触控图表 → 折叠线索表 → L1–L5 对应答题控件（单选 / 主攻+排雷双选 / 体制+置信度+权重滑块 / L4–L5 季度步进调仓 + 双生存条）→ 底部提交按钮；
     - **开奖复盘页**：真/假揭晓横幅 → 未来 12–18M 净值赛跑图 → 市场语言解码卡 → 一键【复制 Markdown 复盘包】→ 【下一题】；
     - **策略与体制图鉴**：12 策略机制卡（支持答题中点 `ⓘ` 底部半屏抽屉即查即走，不丢当前作答状态）；
     - **能力档案与设置**：6 体制雷达图、12 策略熟练度条、等级切换（可复习低级或试玩高一级）、红绿配色切换、JSON 进度导入/导出。
  3. **严禁剧透检查**：代码审阅确认在 `phase !== 'reveal'` 时页面 DOM 中不渲染任何 `episode.reveal` 字段。
- **验收命令**：
  ```powershell
  node -e "import('fs').then(fs => { const html=fs.readFileSync('web/index.html','utf8'); const css=fs.readFileSync('web/css/mobile.css','utf8'); const app=fs.readFileSync('web/js/app.js','utf8'); if(!html.includes('viewport-fit=cover')) throw new Error('missing safe-area viewport'); if(!css.includes('safe-area-inset-bottom')) throw new Error('missing safe-area css'); if(!app.includes('STRATEGY_ARENA_BUNDLE')) throw new Error('missing bundle hook'); console.log('WP-06 STATIC CHECK OK'); })"
  ```
- **可直接复制给施工队的指令**：
  > 请阅读 `AGENTS.md` 第 3 节、`docs/ARCHITECTURE.md`、`docs/SCHEMAS.md` 以及已完成的 `web/js/core.js`、`web/js/charts.js`、`web/js/storage.js`，完成 `docs/CONSTRUCTION_PLAN.md` 中的 **WP-06**（创建 `web/index.html`、`web/manifest.json`、`web/css/mobile.css`、`web/js/app.js`）。坚持深色专业金融终端美学、375px 手机竖屏单手体验、答题不剧透、策略 `ⓘ` 底部抽屉即查不丢状态。完成后跑通 WP-06 静态检查并在本地浏览器/手机模拟器视口验证。

---

## WP-07：局域网扫码直连服务与全链路端到端验收

- **目标文件**：
  - `server.js`（零依赖 Node HTTP 服务，监听 `0.0.0.0:3895`）
  - `start.bat`（一键启动并防闪退）
- **必读文档**：`AGENTS.md`（第 1、3 节）、`docs/SCHEMAS.md`（第 5 节）
- **关键防踩坑要求**：
  1. `server.js` 自动枚举本机所有 IPv4 局域网网卡地址（优先 `192.168.*` / `10.*` / `172.16-31.*`，排除虚拟网卡回环），在控制台打印清晰手机访问 URL（如 `http://192.168.1.8:3895`）+ **纯 JS 生成的终端 Unicode ASCII 二维码**（或内置轻量 QR 矩阵编码，零 `npm` 依赖，微信/相机扫码直开！）。
  2. 实现 `SCHEMAS.md` 第 5 节全部 5 个接口，静态路径防 `..` 目录穿越，`PUT /api/progress` 使用临时文件原子替换落盘到 `data/progress.json`。
  3. 同步做一次**全链路端到端验收**：启动 `server.js`，用脚本探测 `/api/health`、`/api/progress`、`/`、`/data/episodes.js`，验证 `200 OK` 与 JSON 读写闭环，然后干净关闭测试进程。
- **验收命令**：
  ```powershell
  node -e "import('child_process').then(async ({spawn}) => { const p = spawn('node', ['server.js'], {stdio:'pipe'}); await new Promise(r=>setTimeout(r,1200)); try { const h = await (await fetch('http://127.0.0.1:3895/api/health')).json(); if(!h.ok) throw new Error('health fail'); const pr = await (await fetch('http://127.0.0.1:3895/api/progress')).json(); if(!pr.regime_mastery) throw new Error('progress fail'); const idx = await (await fetch('http://127.0.0.1:3895/')).text(); if(!idx.includes('Strategy Arena')) throw new Error('index fail'); console.log('WP-07 E2E PASS:', h.lan_urls); } finally { p.kill(); } })"
  ```
- **可直接复制给施工队的指令**：
  > 请阅读 `AGENTS.md` 和 `docs/SCHEMAS.md` 第 5 节，完成 `docs/CONSTRUCTION_PLAN.md` 中的 **WP-07**（创建零依赖 `server.js` 与 `start.bat`）。确保监听 `0.0.0.0:3895`、终端打印局域网地址与手机可扫二维码、API 原子落盘，并跑通 WP-07 端到端验收命令（注意先在沙箱内单条命令启停探测，全部通过后向用户汇报如何用手机同 Wi-Fi 打开）。

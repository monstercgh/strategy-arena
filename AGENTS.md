# Strategy Arena · 施工队铁律（AGENTS.md）

> 你当前处于 **施工队模式**。架构、数学公式、数据结构与任务拆解已由总设计师冻结在 `docs/` 下。
> **核心原则**：严禁擅自推翻架构或脑补金融公式；严格按当前分配的 `WP-XX` 范围施工，并跑通全部自动化验收测试。

## 1. 运行环境与零膨胀约束（硬性）

- **项目路径**：`E:\Antigravity\strategy-arena`（禁止往 C 盘写项目文件）。
- **Python**：固定使用 `C:\Users\Admin\AppData\Local\Python\pythoncore-3.14-64\python.exe`。
  - **允许依赖**：仅限 Python 标准库 + `numpy` + `requests`（已安装）。
  - **禁止引入**：`pandas`、`scipy`、`yfinance`、`scikit-learn`、`matplotlib` 等未安装重依赖。
- **Node.js**：本地已安装 `v24.19.0`。
  - **允许依赖**：仅限 Node 内置模块（`http`、`fs`、`path`、`os`、`url`）。
  - **禁止引入**：`express`、`react`、`vite`、`tailwindcss`、`webpack`、`chart.js` 等需要 `npm install` 的外部包。前端使用原生 HTML5 + CSS3 + ES Modules + 自研轻量 SVG/Canvas 图表。

## 2. 金融逻辑不变量（绝对不可违背）

1. **严禁未来函数（Zero Look-Ahead）**：
   - 在决策截点 `t` 计算任何特征（均线、波动率、分位数、趋势信号、相关性、宏观发布值），**绝对禁止使用 `> t` 的任何数据**。
   - 宏观慢变量（CPI、工业产出 INDPRO、失业率 UNRATE）必须滞后 `1` 个月才对决策者可见（详见 `docs/MATH_AND_DATA_SPEC.md` 第 1.3 节）。
2. **真假同构（Blind Equivalence）**：
   - 真实历史切片与合成引擎切片必须经过**完全相同的 `strategies.py` 计算函数**，输出**完全相同的 `Episode` JSON 结构**（详见 `docs/SCHEMAS.md`）。
   - 前端在提交答案（`phase === 'reveal'`）之前，**严禁**向用户界面泄露 `source`（`real` / `synthetic`）、真实年份或历史事件名。
3. **无杠杆套利幻觉**：
   - 所有依赖杠杆的策略（全天候/Risk Parity、BAB、FX Carry、统计套利）必须按公式扣除融资成本（短端无风险利率 + 融资压力溢价），不可免费白嫖杠杆。

## 3. 手机端适配规范（Mobile-First 硬性）

用户**主要使用手机浏览器游玩**，桌面端仅作兼容：

1. **视口与排版**：
   - 以 `375px × 812px` 竖屏为基准设计，所有内容**单列流式布局**，**严禁出现横向整页滚动条**（`overflow-x: hidden` 仅作兜底，根本上靠弹性布局避免溢出）。
   - 使用 `100dvh`（fallback `100vh`）+ `env(safe-area-inset-bottom)` 适配 iOS/Android 全面屏底部安全区。
   - 最小字号不小于 `12px`，正文 `14–15px`，关键数字采用 `font-variant-numeric: tabular-nums`。
2. **触控交互**：
   - 所有可点击按钮、策略卡片、Tab 切换区最小触控热区 **`44px × 44px`**。
   - **禁止依赖桌面 `:hover` 显示核心信息**；图表读数、术语解释、策略机制卡必须通过**点击（Tap）/ 长按拖拽（Touch Scrubbing）**触发。
   - 底部固定主操作条（Thumb-Zone Sticky Footer），单手大拇指可完成核心答题与提交。
3. **双模可达**：
   - `server.js` 必须监听 `0.0.0.0:3895`（而非仅 `127.0.0.1`），并在控制台输出本机局域网 IP 与 ASCII 二维码供手机扫码打开。
   - `web/js/storage.js` 优先读写 `/api/progress`；当页面以静态方式（如 GitHub Pages / 本地文件）打开导致 API 不可达时，自动静默降级到 `localStorage`，并保留 JSON 导出/导入按钮。

## 4. 施工工作流

1. 动工前先通读 `docs/SCHEMAS.md` 和当前 `WP-XX` 对应的 `docs/` 章节。
2. 严禁修改未分配给当前 WP 的模块接口；如发现契约缺口，在交付说明中明确列出，不要私自改字段名。
3. 每个 WP 完成后，必须实际执行该 WP 指定的测试/验收命令，确认退出码为 `0` 且无 `NaN` / 越界 / 报错，再向用户汇报结果。

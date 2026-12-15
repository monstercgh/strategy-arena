# Strategy Arena · 金融数学公式与数据管线规范

> **状态**：冻结规范。低算力施工队必须严格按本文件公式编写 `engine/` 与 `web/js/core.js`，严禁简化核心机制（如省略滞后、省略融资成本、或用独立高斯随机数替代相关体制矩阵）。

---

## 1. 真实历史数据源与严格防前视对齐（1971.01 – 最新）

### 1.1 FRED 官方 CSV 序列（URL：`https://fred.stlouisfed.org/graph/fredgraph.csv?id={SID}`）

| 内部字段 | FRED ID | 频率 | 起始年份 | 含义与用途 |
|---|---|---|---|---|
| `cpi` | `CPIAUCSL` | 月度 | 1947 | 美国 CPI 指数 → 计算 YoY 通胀与 6M 年化通胀加速度 |
| `indpro` | `INDPRO` | 月度 | 1919 | 美国工业产出指数 → 计算 YoY 增长与 3M/6M 动量 |
| `unrate` | `UNRATE` | 月度 | 1948 | 美国失业率 → 计算萨姆规则雏形（当前 - 近12M最低值） |
| `fedfunds` | `FEDFUNDS` | 月度 | 1954 | 联邦基金有效利率（%） → 政策利率与杠杆基准 |
| `tb3ms` | `TB3MS` | 月度 | 1934 | 3个月美债收益率（%） → 短端无风险收益与融资成本底座 |
| `gs10` | `GS10` | 月度 | 1953 | 10年期美债恒定久期收益率（%） → 推算美债总回报与期限利差 |
| `baa10ym` | `BAA10YM` | 月度 | 1953 | Moody's Baa 企业债 - 10Y 美债信用利差（%） → 信用压力核心指标 |
| `nfci` | `NFCI` | 周度→月末取最后值 | 1971 | 芝加哥联储国家金融条件指数（`>0` 偏紧，`<0` 偏松） → 融资流动性核心管道指标 |
| `wti` | `WTISPLC` | 月度 | 1946 | WTI 原油现货价 → 能源/通胀商品资产与趋势标的 |
| `ppi_comm` | `PPIACO` | 月度 | 1913 | 全商品生产者物价指数 → 广义商品代理（与 WTI 等权合成商品篮子） |
| `fx_jpy` | `EXJPUS` | 月度 | 1971 | 美元兑日元（JPY per USD） → FX Carry 核心低息融资货币腿 |
| `fx_gbp` | `EXUSUK` | 月度 | 1971 | 英镑兑美元（USD per GBP） → FX Carry 较高息外币腿 |
| `fx_aud` | `EXUSAL` | 月度 | 1971 | 澳元兑美元（USD per AUD） → 商品高息货币腿 |
| `rate_jp` | `IRSTCI01JPM156N` | 月度 | 1960s/1985+ | 日本短端隔夜利率（缺失早期用 `0.5 * tb3ms` 或可获值平滑兜底并在日志标明） |
| `rate_uk` | `IRSTCI01GBM156N` | 月度 | 1970s/1978+ | 英国短端利率（缺失月份用前值/同期政策代理兜底） |
| `rate_au` | `IRSTCI01AUM156N` | 月度 | 1969+ | 澳大利亚短端利率 |

> **兜底原则**：`fetch_data.py` 必须独立抓取每个序列并存至 `data/raw/fred_{SID}.csv`。对于某些 OECD 利率序列早期或近期停更的月份（如 FRED OECD 系列在 2024 后有延迟），允许采用前值填充（forward-fill，仅限利率水平，最长 6 个月）或用 `tb3ms + 历史利差均值` 退化，并在 `build_real_episodes.py` 日志中打印实际有效区间；**严禁使用未来值回填（back-fill）！**

### 1.2 Kenneth French 数据图书馆（ZIP CSV，月度，起始 1963.07）

基础 URL：`https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/`

| 文件名 | 提取字段（单位原为 `%`，解析时除以 `100`） | 用途 |
|---|---|---|
| `F-F_Research_Data_5_Factors_2x3_CSV.zip` | `Mkt-RF`, `SMB`, `HML`, `RMW`, `CMA`, `RF` | 美股市场总回报 `r_eq = (Mkt-RF) + RF`；价值 `HML`；质量 `RMW` |
| `F-F_Momentum_Factor_CSV.zip` | `Mom` | 股票横截面动量 `equity_momentum` |
| `F-F_ST_Reversal_Factor_CSV.zip` | `ST_Rev` | 短期反转/统计套利底座 `mean_reversion` |
| `Portfolios_Formed_on_BETA_CSV.zip` | 取 Value-Weighted Monthly Returns 的 10 分位（`Lo 10` ~ `Hi 10`） | 构造低 Beta vs 高 Beta 组合（AQR BAB 代理） |

> **CSV 解析坑提示（给施工队）**：Ken French 的 ZIP 内 CSV 文件开头有 3–15 行说明文字，且文件后半段通常附有**年度汇总表**或 **Equal-Weighted 表**！解析器必须按行匹配 `^\d{6},`（6位年月 `YYYYMM`），且在遇到第一个空行或 `Annual` / `Equal Weighted` 标题时立即停止，确保只读取第一张 Value-Weighted 月度表，并剔除 `-99.99` / `-999` 缺失值标记。

### 1.3 严格发布滞后表（防未来函数铁律）

设定决策时点为第 `t` 月月末收盘（`YYYY-MM`）：

| 数据类型 | 决策时点 `t` 可见最新一期 | 说明 |
|---|---|---|
| 市场价格、收益率、汇率、信用利差、NFCI、股票因子收益 | `t` 月数据 | 金融市场收盘即刻可见 |
| **宏观统计数据（`cpi`, `indpro`, `unrate`, `ppi_comm`）** | **`t - 1` 月数据** | 真实世界当月 CPI/工业产出在下月中旬才公布，因此 `obs_cpi[t] = raw_cpi[t-1]` |
| 所有 Rolling 统计量（均值、波动率、相关系数、分位数） | 仅用 `[0 .. t]` 或 `[t-w+1 .. t]` | 严禁使用全样本均值/标准差做标准化！ |

---

## 2. 跨资产月度回报推导（真实与合成统一接口）

无论真实数据还是合成数据，在进入 `strategies.py` 前，都必须对齐成同一份月度基础矩阵 `Panel[t]`（所有收益为**十进制小数**，如 `+0.025` 表示 `+2.5%`）：

1. **美股总回报 `r_eq[t]`**：`(Mkt-RF)[t] + RF[t]`
2. **10Y 美债总回报 `r_bond[t]`**（标准久期-凸性近似，由 `gs10` 推导，单位先转为小数 `y[t] = gs10[t]/100`）：
   - 修正久期近似：`D_mod = (1 - (1 + y[t-1]/2)^(-20)) / y[t-1]`（当 `y[t-1] < 0.005` 时封顶 `D_mod = 9.5`）
   - 凸性近似：`Conv = 0.5 * D_mod * (D_mod + 1)`
   - 月度总回报：
     `r_bond[t] = y[t-1]/12 - D_mod * (y[t] - y[t-1]) + 0.5 * Conv * (y[t] - y[t-1])^2`
   - 截断保护：`clip(r_bond[t], -0.15, 0.15)` 防止极端异常点。
3. **广义商品月度回报 `r_comm[t]`**：
   - `r_wti[t] = wti[t]/wti[t-1] - 1`
   - `r_ppi[t] = ppi_comm[t]/ppi_comm[t-1] - 1`
   - 组合：`r_comm[t] = 0.6 * r_wti[t] + 0.4 * r_ppi[t]`（兼顾能源弹性与广义商品代表性）。
4. **现金无风险月回报 `r_rf[t]`**：`tb3ms[t-1] / 1200`（若 Ken French `RF[t]` 可用则优先取 `RF[t]`）。
5. **融资压力附加利差 `funding_spread_m[t]`**（月化）：
   - 模拟货币市场 repo / 保证金融资紧缩成本：
   - `stress = max(0.0, nfci[t])`（当金融条件 `NFCI > 0` 进入紧缩区时启动）
   - `funding_spread_m[t] = (0.003 + 0.018 * stress + 0.012 * stress^2) / 12`（平静期约年化 30bps，极度流动性危机如 2008/2020.3 时飙升至年化 300–600bps+）。
6. **G4 外汇 Carry 腿回报 `r_fx_carry_raw[t]`**：
   - 追踪 USD/GBP/AUD/JPY 4 个主要货币的利差多空：每月月初按 `t-1` 月短端利率排序，做多利率最高的两币种、做空利率最低的两币种（兑美元记账，利差收益 `(i_long - i_short)/1200` + 汇率月度涨跌幅），并扣除月度换手费 `0.0008`。

---

## 3. 12 种量化策略统一数学定义（`engine/strategies.py`）

> **铁律**：所有策略的信号与仓位权重在 `t-1` 月末确定，作用于第 `t` 月收益（Strict `t-1 -> t`）。  
> 下文 `vol_12m(x, t-1)` 表示截至 `t-1` 的近 12 个月样本标准差（年化乘 `sqrt(12)`），下限保护 `0.03` 防除零。

| # | Strategy ID | 精确月度回报公式（作用于第 `t` 月） | 换手与融资约束 |
|---|---|---|---|
| 1 | `cash_tbill` | `r = r_rf[t]` | 无杠杆，换手 0 |
| 2 | `classic_60_40` | `r = 0.60 * r_eq[t] + 0.40 * r_bond[t]` | 月度再平衡，换手费忽略（`<1bp`） |
| 3 | `all_weather` | 先按近 12M 波动率倒数计算未杠杆权重：`w_i ∝ 1 / vol_12m(asset_i, t-1)`（标的为 `eq, bond, comm`，归一化后得 `w_eq, w_bond, w_comm`）。再按目标年化波动率 `10%` 缩放总杠杆 `L = clip(0.10 / port_vol_12m, 0.5, 1.8)`。<br>`r = L * (w_eq*r_eq + w_bond*r_bond + w_comm*r_comm) - max(0, L - 1) * (r_rf[t] + funding_spread_m[t]) - 0.0004` | **带杠杆与真实融资成本**；当 `L > 1` 且 `NFCI` 飙升或股债同跌时急剧回撤 |
| 4 | `tsmom` | 对 4 大资产（`eq, bond, comm, fx_carry_raw`）分别计算截至 `t-1` 的过去 12M 累计超额收益符号 `s_i = sign(cumret_12m(i, t-1))`；单资产仓位 `pos_i = s_i * clip(0.10 / vol_12m(i, t-1), 0.2, 2.0) / 4`。<br>`r = r_rf[t] + sum(pos_i * (r_i[t] - r_rf[t])) - turnover * 0.0010` | 双向可做空；换手率 `sum(|pos_i[t] - pos_i[t-1]|)` 扣 10bps 滑点 |
| 5 | `turtle_breakout` | 对 3 资产（`eq, bond, comm`）构建累积净值轨 `P_i`：若 `P_i[t-1] >= max(P_i[t-6..t-1])` 持多 `+1`；若 `P_i[t-1] <= min(P_i[t-6..t-1])` 持空 `-1`；若反向跌破/涨破 3M 通道则平仓归 `0`，否则延续上期仓位。按波动率缩放至目标 `12%`。<br>`r = r_rf[t] + sum(pos_i * (r_i[t] - r_rf[t])) - turnover * 0.0015` | 更离散的趋势突破，震荡期止损磨损比 `tsmom` 更痛 |
| 6 | `equity_value` | 市场中性多空组合：`r = r_rf[t] + scale_vol(HML, target=0.10) - 0.0008`（其中 `scale_vol` 用截至 `t-1` 的 24M 滚动波动率缩放到年化 10%，杠杆上限 `1.6`） | 慢周期，主要风险是长达数年的持续跑输（LP 赎回死穴） |
| 7 | `equity_momentum` | 市场中性截面动量：`r = r_rf[t] + scale_vol(Mom, target=0.10) - 0.0018`（换手较高） | 自带 2009.03 式熊市急反抽 Momentum Crash 尾部 |
| 8 | `equity_quality` | 市场中性质量防御：`r = r_rf[t] + scale_vol(RMW, target=0.10) - 0.0006` | 衰退与避险期抗跌，垃圾股疯涨期跑输 |
| 9 | `low_beta_bab` | 取 Beta 最低 2 十分位均值 `r_low` 与最高 2 十分位均值 `r_high`。按 Frazzini-Pedersen 机制构造：低 Beta 腿加杠杆 `L_low = 1.45`、高 Beta 腿去杠杆 `L_high = 0.65`（实现事后 Beta≈0），并**扣除净杠杆融资成本与流动性冲击**：<br>`bab_raw = L_low*(r_low - r_rf) - L_high*(r_high - r_rf)`<br>`r = r_rf[t] + clip_scale(bab_raw, target=0.10) - 0.8 * funding_spread_m[t] - 0.0010`（注：融资紧缩期还会按 `-0.022 * max(0, nfci[t] - 0.8)` 计入去杠杆拥挤冲击，真实还原 2007/2020 流动性踩踏） | **强依赖融资流动性**，NFCI 高企时暴露真实脆弱性 |
| 10 | `fx_carry` | `r = r_rf[t] + scale_vol(r_fx_carry_raw, target=0.10) - 0.6 * funding_spread_m[t]` | 平时胜率极高，Risk-Off / 融资荒时大幅跳空 |
| 11 | `mean_reversion` | 短期反转/统计套利代理：取 Ken French `ST_Rev` 缩放到目标波动 `10%`，再扣除高换手滑点 `0.0028` 与融资拥挤罚项 `0.8 * funding_spread_m[t]`（并在趋势极强、月度市场绝对涨跌幅 `> 6%` 且 `NFCI > 0.5` 时触发结构性断层损耗 `-0.015`） | 震荡期印钞机，单边趋势 + 流动性挤兑期惨死 |
| 12 | `overfit_micro_alpha` | **L5 专属教学陷阱卡**：在每个切片的**决策前 24 个月（样本内）**展示人为过拟合生成的高夏普曲线（目标年化收益 `26%`、年化波动 `7%`、看似无视宏观变化）；在**决策后 12–18 个月（样本外实盘）**切换为真实衰减模型：`r_oos[t] = r_rf[t] - 0.0045`（高换手滑点摩擦）`+ 0.12 * noise - 0.35 * max(0, vol_shift)`（体制稍变即大幅失血，期望夏普为负）。 | 专治迷信“历史回测夏普 3.2”的玩家；复盘卡明确标出样本内过拟合与高换手摩擦 |

---

## 4. 参数化合成市场引擎规范（`engine/synthetic_engine.py`）

为了确保**合成题与真实题在肉眼和统计特征上真假难辨**，禁止用独立正态随机数拼接！必须实现一个**6-Regime 隐马尔可夫体制切换 + 动态相关性引擎**（确定性 PRNG `numpy.random.default_rng(seed)`，确保可复现）：

### 4.1 六大核心体制（`regime_id` 冻结枚举）

| `regime_id` | 中文名称 | 核心市场语言特征 | 典型胜出策略 | 典型死穴策略 |
|---|---|---|---|---|
| `goldilocks` | **温和扩张（低通胀顺风）** | 增长稳健、通胀温和、曲线正斜、NFCI < 0、股债负相关（-0.35） | `all_weather`, `classic_60_40`, `fx_carry`, `low_beta_bab` | `cash_tbill`（严重踏空） |
| `reflation` | **过热再通胀** | 增长强、通胀抬头、商品与美股齐涨、债跌、曲线先陡后平 | `tsmom`, `turtle_breakout`, `equity_value`, `fx_carry` | `all_weather`（债腿拖累）, `equity_quality` |
| `stagflation` | **滞胀与利率冲击** | 增长放缓、通胀粘性高企、央行紧缩、**股债相关翻正（+0.45 ~ +0.65）**、商品走强 | `tsmom`, `turtle_breakout`, `cash_tbill`, `equity_value` | `classic_60_40`, `all_weather`, `low_beta_bab` |
| `deflation_bust` | **通缩衰退（经典避险）** | 增长骤降、通胀回落、信用利差飙升、**美债暴涨（股债相关 -0.55）**、股票大跌 | `tsmom`, `equity_quality`, `all_weather`（仅当融资未冻结）, `cash_tbill` | `fx_carry`, `equity_value`, `classic_60_40`（偏弱） |
| `liquidity_crunch` | **融资流动性挤兑（Dash for Cash）** | **NFCI 急速拉升（> +1.2）**、信用利差跳涨、几乎所有杠杆/风险资产同跌、美元飙升 | `cash_tbill`, `tsmom`（危机空头）, `equity_quality` | **`low_beta_bab`, `fx_carry`, `mean_reversion`, `all_weather`（杠杆强平共振）** |
| `choppy_range` | **无方向宽幅震荡（洗盘期）** | 宏观信号反复拉锯、资产箱体震荡、假突破频繁、波动中等 | `mean_reversion`, `equity_quality`, `fx_carry`（若利差稳） | **`tsmom`, `turtle_breakout`（趋势策略反复左右挨耳光）** |

### 4.2 合成序列生成流程（单条 48–54 个月序列，截取出 24M 观测 + 12–18M 演进）

1. **生成隐藏体制链 `Z[0..T-1]`**：
   - 支持两种剧本模板（均随机抽取）：
     - **持续延续型（45%）**：决策前 12M 已逐步进入某主导体制，决策后延续 6–12M；
     - **转折潜伏型（55%）**：决策前 6M 领先/同步市场语言（如通胀意外、曲线倒挂、NFCI 抬升、股债相关翻正）已发出预警信号，决策后体制正式爆发切换。
2. **体制条件多元高斯/学生 t 分布抽样（捕捉肥尾与相关性翻正！）**：
   - 在每个月 `t`，根据 `Z[t]` 查表获得 8 维基础回报向量 `[r_eq, r_bond, r_comm, r_fx_carry, HML, Mom, RMW, ST_Rev]` 的均值向量 `mu[Z]`、波动率向量 `sigma[Z]` 与**8×8 相关系数矩阵 `Corr[Z]`**（强制满足半正定，做 Cholesky 分解；在 `deflation_bust` 与 `liquidity_crunch` 使用自由度 `df=5` 的多元 t 分布制造真实肥尾冲击！）。
   - 同时按 `Z[t]` 演化 AR(1) 宏观状态变量：`cpi_yoy`, `indpro_yoy`, `unrate`, `tb3ms`, `gs10`, `baa10ym`, `nfci`。
   - **关键不变量**：在 `stagflation` 中 `Corr(r_eq, r_bond) = +0.52`；在 `deflation_bust` 中 `Corr(r_eq, r_bond) = -0.55`；在 `liquidity_crunch` 中 `nfci` 跃升至 `+1.2 ~ +2.8` 且 `r_fx_carry`、`low_beta_bab`、`mean_reversion` 同时呈现强正相关下跌。
3. **强制通过完全相同的 `strategies.py` + 发布滞后层**：
   - 合成的基础面板直接喂给 `strategies.py` 计算 12 策略表现，并按第 1.3 节规则把 `cpi / indpro / unrate` 滞后 1 个月再打包成题面特征。
   - 额外叠加一层轻量级**宏观观测噪音**（仅影响决策前展示值，在 L4/L5 加大），还原真实世界“信号含噪且滞后”的决策质感。

---

## 5. L4 / L5 生存约束引擎规范（`web/js/core.js`）

从 L4 开始，玩家不只看净值，必须同时守住两条硬生存红线（按月递推）：

1. **保证金与去杠杆强平线（Margin Health，`0–100%`）**：
   - 各策略有固有隐含杠杆系数 `lev_i`（如 `cash_tbill=0`, `classic_60_40=1.0`, `all_weather=1.5`, `low_beta_bab=2.1`, `fx_carry=1.8`, `mean_reversion=2.0`, `tsmom=1.3`）。
   - 玩家组合隐含杠杆 `L_p = sum(w_i * lev_i)`。
   - 若当月 `NFCI > 0.6` 且组合单月回撤或累计回撤触发维持保证金缺口：`margin_ratio = 100 - max(0, L_p - 1.0) * (18 * max(0, nfci) + 220 * max(0, current_dd))`。
   - **一旦 `margin_ratio <= 20%`**：触发 **🚨 强平去杠杆（Margin Call）**，组合被迫以 `-3%` 滑点砍仓降杠杆至现金，当期判定生存失败！
2. **LP 耐心值（Redemption Bar，`0–100%`，起始 `100%`）**：
   - 模拟真实资管行业“长期对的策略却活不到长期”：
   - 若当月组合跑输 `classic_60_40` 超过 `1.5%`，或累计回撤超过 `-10%`：
     `lp_drop = 8 * max(0, (benchmark_ret - port_ret) / 0.02) + 12 * max(0, (current_dd - 0.10) / 0.05)`
   - 若组合连续跑赢或创新高，每月缓慢恢复 `+6%`（上限 `100%`）。
   - **一旦 `lp_patience <= 0%`**：触发 **💸 LP 集中赎回清盘（Redemption Freeze）**——即便策略后续反转大赚，你也已被拔网线出局！

---

## 6. 计分、Brier 校准与 Mastery 升级算法（`web/js/core.js`）

每题总分 `0–100` 分，按等级拆解：

- **L1（4 选 1）**：
  - 选到未来 12M 风险调整得分（`Score_s = 0.6 * AnnRet + 0.4 * Sharpe * 0.10 - 0.5 * MaxDD`）第 1 名：`100 分`；第 2 名：`65 分`；第 3 名：`30 分`；第 4 名：`0 分`。
- **L2（主攻 + 排雷）**：
  - 主攻分（55 分）+ 排雷分（45 分，选出未来表现最差或回撤最深策略得满分，倒数第二得 25 分）。
- **L3（体制诊断 + 组合配权）**：
  - 体制与 Brier 校准分（30 分）：玩家对所选体制给出置信度 `p ∈ {0.5, 0.7, 0.9}`；`brier = (p - y)^2`（`y=1` 正确，`0` 错误），`regime_score = round(30 * max(0, 1 - brier / 0.5))`。
  - 组合表现分（70 分）：计算玩家加权组合在未来 12M 的夏普、收益与最大回撤，按其在“本题理论最优 2 策略组合”与“最差 2 策略组合”之间的百分位线性映射 `0–70`。
- **L4 / L5（含步进调仓 + 生存线 + 陷阱扣分）**：
  - 基础分同 L3（计入每次中途调仓的 `0.25% * turnover` 换手费）；
  - 触发 Margin Call 或 LP 清盘：总分直接上限封顶 `35 分`（强制铭记生存第一）；
  - L5 中若给 `overfit_micro_alpha` 分配超过 `15%` 权重：额外弹出**【过拟合踩坑警示】**并扣 `15 分` 纪律分。

### Mastery 熟练度更新（指数移动平滑，区间 `0–100`）
- 每次作答后，对本题主导体制 `R` 与涉及的关键策略 `S`：
  `mastery_new = clip(round(0.82 * mastery_old + 0.18 * round_score), 5, 99)`

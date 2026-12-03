# context-workbench-dsh

**上下文工作台（Context Workbench）** — 面向 [DeepSeek Harness (dsh)](https://github.com/deepseek-ai/deepseek-harness) 的**可撤销、模型主动式上下文管理插件**。

把 Agent 的上下文窗口当成一张「工作台」而不是只进不出的累加流：做完一个子步骤就把过程噪声收进外部档案柜、原地留下语义便条；反复要看的硬约束用 `pin` 钉在稳定前缀；一旦判断翻转，随时按行号把原文一字不差地取回桌面。

## 为什么做这个插件

主流 Agent 默认采用「累加 + 到 95% 阈值压缩」：只在快满时被迫一次性摘要，而且删掉就回不来。在长程诊断、代码排查、研究迭代等「假设会不断翻转」的任务里，这会带来两个问题：

1. **上下文惯性（Context Inertia）**：走不通的尝试和过时计划一直留在视野里，持续把模型拉回旧思路。
2. **不可逆失真**：触发压缩后，早期被当成「不重要」的细节永久丢失，判断翻转时只能盲目重搜。

**Context Workbench** 提供四件轻量原语 + 实时书桌面板：

| 工具 | 作用 |
| :--- | :--- |
| `wb_evict(from_round, to_round, title, note)` | 将已完成轮次移出桌面，原地留下模型写的语义便条与归档索引，也可通过覆盖更宽的范围合并旧便条 |
| `wb_pin(round, lines?, label?)` | 将关键原文或行区间钉入稳定前缀区；`wb_evict` 与兜底压缩均原样保留；对已收走轮次调用可直接拉回 |
| `wb_unpin(pin_id)` | 移除不再需要的常驻 Pin 块 |
| `wb_retrieve(round, start_line?, end_line?)` | 当假设翻转时，按轮次与行号把归档原文原样取回桌面 |

## 架构特点

* **按步粒度编号（初始任务 `#s0`，后续 `#s1`、`#s2`…），支持长任务中途随手收拾**：每个已完成的 Agent 步骤（模型行动 + 对应工具返回）分配永久不变的编号；初始用户任务也可归档、固定和换出；归档原文（`INDEX.md` + `rounds/sN.txt`）与工作台状态（`workbench-state.json`）独立存在 `~/.dsh/context-workbench/<sessionId>/`，卸载插件后历史会话冷加载 100% 正常。
* **原生 DSH Surface 替换 + 缓存友好的三层注入**：
  * `wb_evict` 通过 DSH 原生 `surfaceOp: replace`（遵循 `UserMessage` 与工具调用对边界校验）原地替换为语义便条；
  * `wb_pin` / `wb_unpin` 仅将常驻固定块注入 `system-prompt/assemble` 稳定前缀区（不含每步变化的动态计数，不打碎前缀缓存，且天然不受 95% 兜底压缩影响）；
  * `agent/pre-step` 在每个活跃步末尾附带一行极短的 `[Workbench | next #sN | ...]` 用量与步号提示，达到 70% 水位点名桌上最大步、空闲超过缓存 TTL 提示低成本整理窗口；
  * 95% 兜底压缩触发时，Pin 保持原样，旧历史与旧便条一同参与压缩以真正释放空间，并在下一步附带一句话归档目录指引，仍可通过 `wb_retrieve` 按步号取回原文。
* **对称机制提示与动态窗口**：系统提示同时说明保留和换出的缓存、上下文成本，不设置硬性换出门槛；窗口大小优先取 DSH 当前模型的 context window，缺失时使用会话记录或配置默认值。
* **真实用量与成本**：展示 API 缓存命中率及人民币成本，定价来自 models.dev 或自定义价格，并提供 v2 去偏反事实基线供对照。
* **DSH Web UI 实时上下文面板 + 单文件 HTML 回放**：内置 `conversation.view` 浅色中文面板，实时查看上下文长度变化折线图（实际 vs 原始累加对照）、单轮内容构成色条、留存便条和常驻固定，并支持导出带交互式播放条的单文件 HTML 回放。

## 安装与试用

### 方式一：直接安装本地 `.tgz` 包（推荐先试效果）

```bash
dsh plugin add ./context-workbench-dsh-0.2.6.tgz
dsh web
```

### 方式二：从源码开发与测试

```bash
npm install
npm run check   # TypeScript 类型检查
npm test        # 编译并运行单元 + DSH 集成测试
npm run pack:tgz # 打包可安装的 .tgz
```

## 实验参考（Opus 5.5, 256K 窗口）

在 Terminal-Bench 对比实验中（B 为工作台组，A1 为累加 + 243K 阈值压缩组；每组每题一次，金额为运行记录估算）：

| 题目 | 组 | 得分 | 测试通过 | 峰值占用 | evict 次数 | 估算花费 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| sglang | **B (Workbench)** | **1** | **13/13** | **47K** | 8 | $5.51 |
| sglang | A1 (Baseline) | 0 | 1/13 | 86K | 0 | $4.25 |
| ctr | **B (Workbench)** | 0 | 3/4 (CTR 0.0185) | **41K** | 76 | **$19.42** |
| ctr | A1 (Baseline) | 0 | 3/4 (CTR 0.0169) | 203K | 0 | $31.03 |
| vpp | **B (Workbench)** | 1 | 5/5 | **49K** | 20 | $16.19 |
| vpp | A1 (Baseline) | 1 | 5/5 | 127K | 0 | $9.23 |

> 注：`vpp` 上 B 组峰值大幅降低但估算花费更高，体现了连续会话中高频中途 `evict` 打断前缀缓存的权衡。插件通过对称机制提示、缓存过期提示和 Pin 稳定前缀帮助模型权衡，但不硬性限制换出大小。

## License

MIT

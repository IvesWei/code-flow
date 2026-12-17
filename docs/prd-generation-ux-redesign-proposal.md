# PRD 生成（需求与设计模块）体验调研与重构方案

> 日期：2026-12-17  
> 适用范围：Code/Flow「需求与设计」工作台（`/requirements`、`/requirements/:projectId`）  
> 核心目标：解决当前 PRD 生成流程中 **交互体验割裂** 与 **生成过程信息不聚焦** 两大核心痛点，在不削弱 Code/Flow 源码回溯与防幻觉优势的前提下，将体验对齐市面一流 AI 文档共创产品。

---

## 一、调研背景与问题提出

在真实业务迭代中使用当前「需求与设计」模块生成 PRD 时，用户普遍面临两类核心体感问题：

1. **交互体验差**：页面像传统多页签后台表单而非文档工作台，阶段门禁繁琐、视图模式过多，用户在 4 个平级 Tab 与多种编辑/预览模式之间来回切换，操作路径长、心智负担重。
2. **生成过程信息不聚焦**：顶部进度提示、正文骨架屏、底层工程日志三处分散重复，却充斥 `model activity`、`prompt characters`、`workspace_read calls` 等开发期噪音；用户等待 1~3 分钟期间既看不到 AI 实际读懂了什么，也看不到文档逐步成型的真实内容。

为此，本文先系统调研市面上主流 AI PRD 生成与文档共创产品的交互范式，再结合本项目的具体实现逐项剖析症结，最后提出可分阶段落地的重构方案。

---

## 二、市面主流 AI PRD 生成产品调研

当前体验成熟、口碑较好的 AI PRD 及规格生成产品，按交互形态与生成过程可归纳为 **4 种代表范式**：

### 1. 四大范式横向对比

| 范式分类 | 代表产品 | 核心交互形态 | 生成过程设计 | 可借鉴的核心亮点 |
| :--- | :--- | :--- | :--- | :--- |
| **A. 对话共创 + 活文档分栏**<br>（Split Canvas / Artifact） | ChatPRD、Claude Artifacts、OpenAI Canvas | 左侧精简对话/指令流，右侧始终占据 60%~70% 主视野的活体文档 | **真流式逐段写出正文**；同步在侧边执行 Gap Analysis（缺口清单）与 Scorecard（文档质量评分卡） | 生成即可见、看到即可改；选中单段或单条 User Story 直接行内改写，绝不整篇重刷 |
| **B. 规格驱动渐进工作流**<br>（Spec-Driven Workflow） | AWS Kiro、Cursor Plan Mode | 以结构化规格文档本身作为工作单元（`Requirements → Design → Tasks`） | 先产出简洁、可直接编辑的需求条款，用户确认后再派生设计与任务；项目约束（Steering）静默前置 | 阶段切换克制干净，把底层 Agent 的工具调用与检索细节隐藏在后台，前台只呈现业务决策 |
| **C. 文档原生协同 + 先大纲后正文**<br>（Outline-First Doc） | 飞书文档 AI、Notion AI、云笺文档 | 打开即处于原生文档编辑态，无只读/编辑割裂；`/` 菜单、选区浮窗与右侧规范审查协同 | **先出可调大纲**（用户增删/排序章节）→ 按章填充正文 → 输出「规范/完整性体检清单」 | 30 秒确认大纲避免 3 分钟后整篇返工；体检清单直接高亮定位缺异常流、缺权限、缺验收 |
| **D. PRD 与原型双向联动** | 墨刀 AI、UXMagic | 需求条款与界面原型同屏映射，改需求同步提示或更新对应页面 | 先提出 **Screen Plan（页面/功能清单计划）** 供勾选，再联动生成规格与界面 | 先对齐「要做哪些页面/模块」，再投入长耗时生成，预期高度可控 |

### 2. 跨产品共通的 3 条体验底线

1. **单主舞台原则（Single Primary Stage）**  
   任何时刻屏幕只服务于当前最重要的一件事——要么在输入上下文、要么在确认澄清/大纲、要么在看文档实时成型、要么在审阅改稿。绝不让顶栏告警、多段进度条、4 个平行 Tab 与工程日志同时抢夺注意力。
2. **语义化实时可见，拒绝“黑盒等待 + 伪骨架屏”**  
   行业数据表明，PM 撰写 PRD 时 70% 时间耗在上下文整理；AI 生成等待 1~3 分钟本身可被接受，**真正引发焦虑的是“不知道 AI 正在干什么、读懂了什么、还有多久”**。优秀产品均在等待期给出人类可读的中间成果（实时业务发现或流式落纸的正文）。
3. **先轻后重，默认可编辑（Outline-First & Doc-First）**  
   用 30 秒的大纲与关键决策确认代替冗长的问卷式打断；文档一旦生成，默认就是直接可改的活文档，局部改写和批注全部在文档内原地完成。

---

## 三、当前 Code/Flow 项目现状与核心症结剖析

结合当前代码实现，我们梳理出 5 个导致「交互差」与「信息不聚焦」的根因：

### 1. 信息架构“后台化”，线性工作流被 4 个平级 Tab 撕裂
- **代码位置**：[RequirementsWorkspace.tsx](../src/features/requirements/RequirementsWorkspace.tsx)
- **现状问题**：
  - 顶部区域堆叠了 5~6 层固定壳层：全局顶栏 → 项目标题/状态/版本/元数据条 → 4 步阶段条 → 「查看需求描述 / 全部阶段操作」折叠条 → 多个并列提示条（`requirements-attention`、`requirements-resume-banner`、`taskFeedback`、错误条、下游交接条）→ 下方才是 4 个平级 Tab（`用户输入与证据` / `系统产物` / `澄清与决策` / `任务记录`）。
  - 需求到设计本身是**线性推进流程**，却要求用户在 4 个 Tab 间反复跳转：在 Tab 1 传资料与配仓库 → 点顶部「分析需求」→ 切 Tab 3 答澄清 → 点顶部「生成 PRD」→ 切 Tab 2 看文档 → 卡住时再切 Tab 4 查日志。首屏空间被壳层严重压缩，主产物难以第一时间聚焦。

### 2. 生成过程是「假骨架屏 + 机器日志刷屏」，缺乏有效进度语义
- **代码位置**：[PrdGeneratingDoc.tsx](../src/features/requirements/PrdGeneratingDoc.tsx)、[RequirementActivity.tsx](../src/features/requirements/RequirementActivity.tsx)、[model.ts](../server/requirements/model.ts)
- **现状问题**：
  - 后端 Copilot SDK 会话已开启 `streaming: true`，但前端实际仍通过 2.5 秒轮询 `project` 状态获取粗粒度事件。
  - `project.events` 中大量事件是工程内部信息：如 `prompt characters=26693; source bytes=780331`、连续刷屏十几条一模一样的 `Requirements analyze: model activity`、`workspace:workspace_read calls=12 returned=84200`。
  - [PrdGeneratingDoc.tsx](../src/features/requirements/PrdGeneratingDoc.tsx) 的左侧大纲由 `predictedOutline` 静态猜测兜底（如写死「核心业务模块 / 数据与表单规格」），正文是静止的灰色 shimmer 骨架，仅在中间塞入倒序 5 条原始 `recentLogs`；且仅在 `prd` 阶段出现，`analyze` 阶段甚至只有顶部一条黄色 `ExecutionFeedback`。
  - 顶部 `taskFeedback`、正文 `recentLogs`、`任务记录` Tab **三处用不同口径重复报进度**，却没有一处用业务语言告诉用户：“AI 已定位到哪几个代码文件、拆出了哪几个模块、正在写哪一章”。

### 3. 阶段切分与门禁偏重，缺乏「大纲确认」缓冲层
- **现状问题**：
  - 完整生成需要经历：`新建项目 → 点击分析（等 1~2 分钟）→ 切 Tab 回答最多 9 道带长文案的澄清题 → 点击生成 PRD（黑盒再等 2~3 分钟，期间还可能触发取证登录或二次 PRD 澄清）→ 审阅 PRD`。
  - 澄清问题被孤立在「澄清与决策」Tab，答题时看不到关联的原始需求段落或源码片段，用户只能凭记忆选或来回切 Tab 对照「系统提取证据」。
  - 缺少“大纲确认”环节：一旦模块拆分或范围理解偏差，必须等整份双模板大 JSON 全部生成完才能发现，返工成本极高。

### 4. PRD 审阅与编辑“模式爆炸”，违背所见即所改直觉
- **代码位置**：[PrdReview.tsx](../src/features/requirements/PrdReview.tsx)、[PrdRichDocumentEditor.tsx](../src/features/requirements/rich-doc/PrdRichDocumentEditor.tsx)
- **现状问题**：
  - 同一份 PRD 存在多维模式组合：**业务评审版 / 开发规格版** × **只读渲染态 / 在线编辑态（Tiptap） / JSON 源码态** × **文档视图 / Diff 视图** × 批注抽屉 / 局部改写弹窗 / UI 绑定弹窗。
  - 进入 PRD 后默认是只读态，修改任意一个字都需要先显式切入 `online` 编辑态，且业务版与开发版采用两套差异很大的渲染组件，切换时容易丢失视觉锚点。

### 5. 佐证层信息与主文档争抢视觉层级
- 「原始资料 ID / SHA」「系统提取证据列表」「Agent 会话轮次与 Tool Call 记录」虽然保证了可追溯与防幻觉，但它们本质属于**辅助佐证与排障层**，不应长期占据主工作流的一级 Tab。

---

## 四、重构方案设计

### 总体设计原则

1. **保底线**：100% 保留 Code/Flow 的差异化壁垒——基于 [server/codebase/](../server/codebase/) 的真实源码回溯、防幻觉原文核验（`CodebaseVerifier` + `observedExcerpt`）、双模板开发规格严谨度与下游交接能力。
2. **做减法**：砍掉 4 Tab 后台壳层和重复状态条，建立**单主舞台 + 右侧按需抽屉**的文档工作台。
3. **重过程**：用**业务语义进度流 + SSE 实时正文渲染**彻底替代假骨架屏和 `model activity` 刷屏。
4. **先轻后重**：引入**大纲前置确认 + 轻澄清一键采纳**，并在生成后默认进入**所见即所改的在线活文档**。

---

### 模块 1：信息架构重构 —— 单主舞台 + 抽屉式上下文

将详情页重构为「紧凑顶栏 + 唯一主舞台 + 右侧按需滑出抽屉」三段式布局：

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  项目标题  ·  [①理解与大纲] → [②撰写PRD] → [③界面设计] → [④交接]   [唯一主CTA] │
│  右侧轻量入口：[📎 资料与代码(3)] [💬 批注(2)] [🤖 AI协作者] [📋 诊断] [···]   │
├──────────────────────────────────────────────────────────┬───────────────────┤
│                                                          │   右侧滑出抽屉     │
│                 唯一主舞台（按状态自动聚焦）                 │  （默认收起，       │
│                                                          │   按需唤出）        │
│  [草稿态]   需求定义与仓库/资料准备画布                      │  · 原始资料与代码   │
│  [运行态]   实时语义进度时间线 + 流式长出的大纲与正文         │  · 系统提取证据     │
│  [澄清态]   左：精简澄清与大纲确认 / 右：联动证据原文         │  · 文档 AI 协作者   │
│  [审阅态]   默认可编辑的在线 PRD 活文档 + 顶部体检条          │  · 批注线程         │
│  [设计态]   原型画板 / UI 工作室联动视图                    │  · 开发者执行诊断   │
└──────────────────────────────────────────────────────────┴───────────────────┘
```

**关键收口动作**：
- **压缩顶栏**：合并项目标题、紧凑 4 步进度胶囊和唯一主按钮；移除常驻的 `taskFeedback` 大横幅与「全部阶段操作」展开栏，次要/重跑/回退操作全部收入 `···` 菜单。
- **主舞台自动路由**：不再让用户在 4 个 Tab 里找入口——项目 `running` 时直接展示生成画布，`needs_input` 时直接聚焦澄清与大纲确认，PRD 就绪后直接进入可编辑文档。
- **信息分层**：原始文件、代码仓库快照、提取证据、历史任务与 Agent 执行日志全部收口到右侧抽屉，随时可查、平时零干扰。

---

### 模块 2：生成过程重构 —— 语义进度翻译 + SSE 真流式渲染

#### 1. 服务端「语义进度翻译器」
在 [model.ts](../server/requirements/model.ts) 与事件写入层之间增加轻量语义投影，把底层工程日志与前台用户进度彻底分离：

| 底层原始事件（下沉到「执行诊断」抽屉） | 前台主舞台展示的业务语义进展 |
| :--- | :--- |
| `fresh supplied-data session; prompt characters=...` | 已载入 1 份需求文档与 2 个代码仓库索引（前端 739 文件 / 后端 1,335 文件） |
| `workspace:workspace_outline` / `workspace_read` | 正在核对后端模块 `submittest`：`TmpSubmitTestService.java`（已查阅 4 个核心文件） |
| `Requirements analyze: model activity`（×14 次） | 归并为单条平滑状态 + 实时已用时，不再刷屏 |
| 流式输出解析到 `blocks[]` / `requirements[]` | 左侧目录逐项点亮：`✓ 提测表单配置` → `◌ CIT 文件解析与校验（撰写中…）` |

#### 2. 新增 SSE 流式通道，告别静止骨架屏
- 新增端点：`GET /api/requirements/projects/:id/jobs/:jobId/stream`（Server-Sent Events）。
- 直接复用后端已开启的 Copilot SDK `streaming: true` 增量回调（`assistant.message_delta`）及工具调用事件：
  - **分析阶段（`analyze`）**：实时以卡片形式流式呈现「已查阅的文件清单」「识别出的页面/接口范围」「发现的待澄清点」。
  - **PRD 生成阶段（`prd`）**：后端增量解析正在生成的结构化 PRD 片段（标题、概要、每个 `block` 与 `requirement`），前端在 [PrdGeneratingDoc.tsx](../src/features/requirements/PrdGeneratingDoc.tsx) 的文档纸面上**实时渲染已经写完的章节正文**，左侧大纲随真实进度逐条从 `待撰写` → `撰写中` → `已完成`，未到达章节保留轻量占位。
- **断线兜底**：SSE 断开时自动回退到现有项目轮询接口，保证弱网/刷新页面后仍可无缝恢复当前进度。

---

### 模块 3：流程减负 —— 「30 秒大纲确认 + 轻澄清」工作台

将「分析完成 → 生成 PRD」之间的体验重塑为一屏高密度确认台：

1. **三合一确认屏（同屏展示、无需切 Tab）**：
   - **AI 理解摘要与代码影响面**：用 3~5 行总结本次变更目标，并列出已命中的前端页面与后端接口/表（点击即在右侧滑出对应代码片段）。
   - **可编辑 PRD 章节大纲（Outline Gate）**：展示拟生成的模块列表，支持用户直接**勾选/删除/重命名/补充模块说明**，确认结构无误后再启动整篇撰写，大幅降低整篇返工率。
   - **精简澄清项（聚焦 P0 阻断点）**：
     - 建议单轮控制在 **2~4 个真正影响规格的关键问题**；
     - 每题内嵌「为什么问这题（来源原文/代码摘录）」，不必切 Tab 查证据；
     - 每题预选中 AI 推荐项，底部提供 **「采用推荐并直接生成 PRD」** 一键主按钮，让不想逐题手填的用户 5 秒推进流程。

2. **生成后自动附带「PRD 体检条」（Scorecard）**：
   - 紧贴文档顶部一行轻量展示确定性统计（零额外模型成本即可算出）：
     - `已覆盖 6/6 模块 · 18 条验收标准 · 2 处异常分支待确认 · 1 处权限标为「待确认」`
   - 点击任意待确认标签，文档自动滚动到对应位置并可一键呼出行内 AI 补齐。

---

### 模块 4：文档审阅态做减法 —— 默认活文档 + 密度开关 + 右侧 AI 协作者

针对 [PrdReview.tsx](../src/features/requirements/PrdReview.tsx) 的“模式爆炸”进行彻底收口：

1. **默认即编辑态（Doc-First）**：
   - 直接以现有 Tiptap [PrdRichDocumentEditor.tsx](../src/features/requirements/rich-doc/PrdRichDocumentEditor.tsx) 作为唯一默认主视图，点击即编辑、自动保存，选中文本弹出浮窗直接执行「行内 AI 改写 / 扩写异常流 / 添加批注」。
   - 取消「只读态 → 点按钮切在线编辑态」的二次门槛（已确认/历史版本自动切只读保护，并提供明显的「派生新草稿编辑」入口）。
2. **「业务评审版 / 开发规格版」收拢为“信息密度开关”**：
   - 同一份文档内原地切换 `简洁视图（业务评审）` 与 `完整视图（开发规格）`：简洁视图折叠底层字段 ID、类型编码与完整状态机表，完整视图原地展开规格明细，保持同一套排版与滚动位置。
3. **隐藏低频工程视图**：
   - 「原始 JSON 编辑」和「版本 Diff 对比」收进右上角 `···` 更多菜单，不再占用主工具栏。
4. **右侧接入「文档 AI 协作者」抽屉**：
   - 复用后端已有的 `POST /prd/refine`（单功能局部改写）与 `POST /rich-doc/ai`（选区改写）能力；
   - 用户可直接输入自然语言指令（如“把所有文件上传失败的异常流补上重试与提示文案”），AI 返回局部 Diff 预览卡片，支持一键采纳或丢弃，不重绘无关章节。

---

## 五、技术影响面与现有资产复用评估

本次重构**无需推倒重写底层引擎，也无需变更 MySQL 表结构**，可高度复用现有能力：

| 层次 | 可直接复用的现有资产 | 需要新增/改造的部分 |
| :--- | :--- | :--- |
| **代码上下文与防幻觉** | [server/codebase/](../server/codebase/)（AST 地图、`workspace_outline`、LRU、L4 逻辑卡片、`CodebaseVerifier`） | 无大改，仅在工具回调中补充轻量语义摘要字段 |
| **流式事件与后台任务** | [model.ts](../server/requirements/model.ts)（已开启 `streaming: true`）、[conversation.ts](../server/requirements/conversation.ts) | 新增语义事件翻译器与 `GET /projects/:id/jobs/:jobId/stream` SSE 接口（带轮询兜底） |
| **在线文档与局部 AI** | [PrdRichDocumentEditor.tsx](../src/features/requirements/rich-doc/PrdRichDocumentEditor.tsx)、`rich-doc/ai`、`prd/refine`、`prd-diff.ts` | [PrdReview.tsx](../src/features/requirements/PrdReview.tsx) 改为默认直达编辑态，增加密度开关与顶部体检条 |
| **工作台布局与导航** | [WorkbenchHeader.tsx](../src/components/WorkbenchHeader.tsx)、[RecordSidebar.tsx](../src/components/RecordSidebar.tsx)、现有所有 API | 重构 [RequirementsWorkspace.tsx](../src/features/requirements/RequirementsWorkspace.tsx) 为单主舞台 + 右侧抽屉，升级 [PrdGeneratingDoc.tsx](../src/features/requirements/PrdGeneratingDoc.tsx) |
| **数据存储** | 现有 MySQL / JSON `RequirementProject` 结构 | 零 DDL 变更；可选在 `scopeCheckpoint` / `stageState` 内扩展用户确认的大纲草案字段 |

---

## 六、分阶段落地路线与验收标准

### Phase A · 立即聚焦：去噪 + 单主舞台 + 语义进度（预计 3~4 天）
- **交付内容**：
  1. 重构 [RequirementsWorkspace.tsx](../src/features/requirements/RequirementsWorkspace.tsx)：压缩顶栏壳层，移除重复 `taskFeedback`，将 4 个平级 Tab 重构为「随状态自动聚焦的单主舞台 + 右侧资料/证据/诊断抽屉」；
  2. 服务端增加业务语义进度翻译，屏蔽 `model activity` 与工程参数刷屏，将 `analyze` 和 `prd` 两阶段统一纳入清晰的实时进度画布；
  3. 升级澄清工作台：右侧联动展示每道题的来源原文/代码摘录，底部提供「采用推荐并生成 PRD」一键操作。
- **验收标准**：首屏主内容占比提升至 ≥75%；生成期间不再出现重复 `model activity` 刷屏；用户从创建到进入 PRD 生成无需手动切 Tab。

### Phase B · 真流式生成 + 默认活文档（预计 1 周）
- **交付内容**：
  1. 后端新增 `GET /api/requirements/projects/:id/jobs/:jobId/stream` SSE 流式进度与章节正文预览接口（保留轮询兜底）；
  2. 升级 [PrdGeneratingDoc.tsx](../src/features/requirements/PrdGeneratingDoc.tsx)：左侧大纲随真实生成进度逐章点亮，右侧纸面实时流式渲染已写出的章节内容；
  3. 改造 [PrdReview.tsx](../src/features/requirements/PrdReview.tsx)：默认直达 Tiptap 在线活文档，业务/开发版收拢为信息密度开关，JSON 视图移入 `···` 菜单，顶部新增「PRD 体检条」。
- **验收标准**：PRD 生成开始后 10 秒内即有可见语义进展，章节产出后实时可读；打开草稿 PRD 零额外点击即可直接编辑与划词 AI 改写。

### Phase C · 大纲前置确认 + 右侧文档 AI 协作者（预计 1 周）
- **交付内容**：
  1. 在 `analyze` 结果中输出可勾选、可增删重命名的 PRD 章节大纲草案，经用户一屏确认后作为 `prd` 生成约束输入；
  2. 新增右侧可折叠「文档 AI 协作者」抽屉，串联 `refine-prd` 与 `rich-doc/ai`，支持针对当前 PRD 连续对话式提出修改意见并按局部 Diff 采纳。
- **验收标准**：支持在整篇生成前调整章节范围；局部对话改写仅变更目标需求/段落，不破坏未修改章节的批注与排版。

---

## 七、参考资料

- ChatPRD / UXMagic / AI Decision Tool（2026）：AI PRD 工作流、Scorecard 与 Spec-Design 联动交互调研
- AWS Builder Center（2026）：Kiro Spec-Driven Agentic IDE（Requirements / Design / Tasks 渐进式规格工作流）
- OpenAI Canvas & Claude Artifacts：分栏活文档与行内定向改写（Inline Targeted Edits）交互模式
- 51CTO / PRD-Studio（2026）：国内 AI PRD 工具评测（飞书文档 AI、墨刀 AI、云笺文档、Notion AI 对比）
- 本项目现行文档：[requirements-workspace.md](./requirements-workspace.md)、[requirements-design-workspace-plan.md](./requirements-design-workspace-plan.md)、[architecture.html](./architecture.html)

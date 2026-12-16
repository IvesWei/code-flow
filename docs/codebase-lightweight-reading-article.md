# 拉一个代码仓库，为什么要先打包成 10 MB 大文件？我们把 AI 代码读取重写成了独立分析层

> 前端代码快照：远程代码获取已取消；后端代码快照：远程代码快照超出限制（2000 个文件、单文件 512 KiB、累计 8 MiB），请填写更小的模块目录。

这是我们在新建一个需求分析项目时遇到的真实报错。

明明勾选了「同时读取前后端代码」，结果前端没被任何人点取消却报了「已取消」，后端则因为总大小 8.85 MiB 超过了 8 MiB 上限直接失败。两个仓库并不算庞然大物——前端 739 个文件、3.98 MiB，后端 1,335 个文件、8.85 MiB，在企业日常迭代里再普通不过。

**如果连一千多个文件的常规微服务都装不下，需求分析 AI 就只能永远让用户手动拆目录。**

排查完这两个报错，我们没有只把 8 MiB 改成 20 MiB 敷衍过去，而是顺藤摸瓜，把整套代码读取、索引、探索、核验与缓存能力抽出来，重写成了 Code/Flow 里一个独立的代码分析层 `server/codebase/`。

这篇文章记录这次从「救火排查」到「分层重构」的完整思路和几个踩过的真坑。

## 一、两个报错，其实揭开了同一层旧债

先看排查出来的真相。

**前端为什么「被取消」了？**

实测下来，前端 739 个文件完全没有超过任何限额，客户端也没有中断请求。真正的原因藏在读取循环里：

旧实现做完浅克隆后，在 `for` 循环里对**每一个文件**单独 `spawn` 一次 `git cat-file blob <oid>`。在 Windows 上，单次启动 `git.exe` 子进程平均要花 93 毫秒。739 个文件串行跑完，光读文件就要近 70 秒，加上 `git clone` 的十多秒，总耗时贴着 85~95 秒跑。

而整个流程挂着一道 90 秒的内部硬超时 `AbortSignal.timeout(90000)`，并与客户端取消信号合并成同一个 `operationSignal`。底层 Git 执行器监听到 `abort` 时没有区分超时还是用户取消，一律抛出了「远程代码获取已取消」。

也就是说，**前端根本不是被取消，是被 739 次子进程启动拖到超时，又被错误文案掩盖了。**

**后端为什么超限了？**

后端 1,335 个文件里，单测占了 2.34 MiB，业务代码 6.5 MiB，加起来 8.85 MiB，刚好撞碎 8 MiB 天花板。即便把 8 MiB 放宽，1,335 个文件按 92 毫秒一个串行读也要 122 秒，照样会撞死在 90 秒超时上。

更深一层的问题在数据链路里。旧架构的完整路径是这样的：

```text
临时 git clone → 逐文件 spawn cat-file → 拼成单个 10 MiB 的 existing-project-code.md
  → 每个需求项目存一份 → 每次 AI 任务启动再把这 10 MiB 拆成 1300 个物理文件写回磁盘
  → 每次从头正则扫描生成地图 → 每次搜索线性遍历磁盘文件
```

痛点不在「把全量代码塞进了 Prompt」——事实上我们的 Agent 早就用工具按需读文件了。真正的瓶颈是：**摄取层强绑定了「把整仓打包成单个大 Markdown 文件」这个设计。**

一个需求分析 AI 真正需要的，是一张**仓库地图**和一根**手电筒**，而不是每次看病都先把整栋医院复印一份装订成册。

## 二、为什么没有照搬「全 API 免克隆」和「全仓向量库」

动手重构前，我们对比了 Aider Repo Map、Cursor、Claude Code、Sourcegraph SCIP、Git Partial Clone 和 GitHub/GitLab Trees API 等主流路线。纸面方案很漂亮，放到自己的工程环境里，有三条硬约束不能回避：

**第一，内网仓库靠的是本机 Git 凭据，不是用户 PAT。**

很多方案默认 L0 层走 GitHub/GitLab REST API（Trees API + Contents API），做到完全免 clone。但在我们的实际部署里，既有 GitHub 也有内网 GitLab，目前统一复用服务端本机的 Git 凭据，系统里并不托管用户的 GitLab Token。如果强推 REST API，反而要先补一整套多平台 OAuth/Token 鉴权和限流重试，成本高、见效慢。

**第二，需求分析不是聊天，有严格的「防幻觉原文核验」。**

Code/Flow 在需求分析、PRD 取证和样式基线阶段，会把模型给出的每一条源码引文 `{ path, quote }` 与固定 `commit` 的原文逐字比对，并且校验后端引用是否真正在本轮通过工具读过。任何轻量化方案，都不能为了省事把 `commit` 锁定和原文校验弄丢。

**第三，不只需求模块在读代码。**

测试执行模块也需要读取前端源码来生成页面自动化候选步骤；后续代码开发与评审同样需要只读代码理解能力。把代码读取继续塞在 `server/requirements/` 下面，只会导致重复造轮子。

想清楚这三条，技术选型就收敛得很干脆：**独立封装 `server/codebase/`，底层走「共享只读 Git 裸仓缓存 + 按需索引 + 词法/结构优先」，把向量检索留给未来真正需要它的超大仓。**

## 三、独立出来的 `server/codebase/` 长什么样

我们把代码分析层拆成了一个独立的只读模块，和需求、测试、编码模块平级，保持严格的单向依赖：

```text
server/requirements/   server/testing/
          \                  /
           v                v
            server/codebase/
            ├─ providers/git-native.ts   L0 · 共享 bare 缓存 / cat-file --batch / git grep / diff-tree
            ├─ indexer/manifest.ts       L0 · 文件清单（支持 2 万文件，大文件跳过不炸整仓）
            ├─ indexer/outline.ts        L1 · web-tree-sitter AST 骨架 + 依赖图 + PageRank
            ├─ indexer/diff-update.ts    L1 · 基于 commit diff 的增量索引更新
            ├─ indexer/repo-map.ts       L1 · 融合中心度、路由与契约的仓库地图
            ├─ tools.ts                  L3 · 统一只读探索工具（新增 workspace_outline）
            ├─ verifier.ts               防幻觉核验器（兼容新索引与旧快照）
            └─ knowledge-cache.ts        L4 · 模块逻辑卡片缓存与依赖失效
```

最关键的一个工程设计，是**零数据库迁移的平滑演进**。

绑定远程仓库后，项目 `sources` 里保存的仍然是 `existing-project-code.md`，表结构、版本号、前端列表一行不用改。区别在于，文件里不再塞进几兆源码全文，而是一份不到 30 KiB 的索引头：

```text
Repository: "https://example.com/team/order-service.git"
Commit: 856c63b80a86...
Branch: "master"
Directory: ""
Codebase-Ref: {"schemaVersion":1,"repoHash":"...","commit":"856c63b8...","fileCount":1335,"totalBytes":9278531}

# CODEBASE INDEX SNAPSHOT
...（精简版 Repo Map）
```

真正的 Git 对象缓存在 `data/codebase/repos/<repoHash>.git`（bare 裸仓，永不签出工作树），Manifest 与 AST 索引按 `(repoHash, commit, directory)` 持久化在 `data/codebase/indexes/`。

历史项目里已经保存的旧版全文快照，以及用户手动上传的本地目录，统一由 `LegacySnapshotHandle` 承接，和新的 `GitCodebaseHandle` 实现同一套接口。旧数据零破坏，新仓库彻底解除 8 MiB 枷锁。

## 四、四层递进：从 85 秒到 1.7 秒，怎么省时间也省 Token

整个链路从「拉取 → 索引 → 探索 → 复用」拆成四步，每一步都只做必要的最小工作。

### 1. 获取层：共享裸仓 + 单进程批量读取

- **先查再拉**：每次同步先执行轻量的 `git ls-remote` 核实目标 `commit`。如果共享 bare 仓里已经有这个 `commit`，直接命中复用，连 `fetch` 都省了。
- **批量读 blob**：无论冷启动建索引还是按需读文件，全部改为 `git cat-file --batch`，把几百个 OID 一次性通过 stdin 喂给单个 Git 进程，按严格字节偏移解析回包。前端 739 个文件的读取时间，直接从 **~70 秒压到了 1~3 秒**。
- **超大文件降级跳过**：单文件超过 512 KiB 或包含私钥/Token 特征的敏感文件，在 Manifest 阶段或读取阶段直接标记排除，不再「一颗老鼠屎坏掉一整仓」。

这里顺便记一个在 Windows 上踩到的真坑：**`--template` 目录千万不能和 `TEMP/TMP` 共用。**

为了隔离外部配置，我们把隔离环境的 `TMP/TEMP` 和 `--template` 一开始指向了同一个空目录。结果 `git ls-remote` 时，Windows 下的 Git Credential Manager 往 `%TEMP%` 里写了一个极长文件名的 sentinel 文件；紧接着 `git clone --template=...` 试图把这个目录原样复制进新仓库，直接触发 Windows 260 字符路径上限报错。把 `.empty-template` 和 `.tmp` 彻底拆成两个目录后，问题立刻消失。

### 2. 结构索引层：用 WASM 版 tree-sitter 画出地图和骨架

原来的仓库地图靠几条正则扫路由和 DDL，对 Java Spring 注解、TypeScript 复杂类型、文件间引用关系基本束手无策。

我们引入了 `web-tree-sitter`（纯 WASM，搭配 `tree-sitter-wasms`，在 Windows 上完全免去 `node-gyp` 原生编译的折腾），覆盖 TypeScript、TSX、JavaScript、Java、Vue（自动提取 `<script>` 块再解析）、Python 和 Go，未覆盖语言降级到轻量结构扫描。

每个文件抽出三样东西：

- **符号与注解**：类、接口、函数、React 组件、Spring 的 `@RequestMapping` / `@PostMapping` 路由与精确起止行号。
- **折叠签名骨架**：只留导入摘要、类/方法签名和注解，把函数体全部折掉，体积通常只有源码的 5%~10%。
- **文件级依赖图与 PageRank**：解析相对路径、`@/` 别名和 Java 全限定名导入，算一遍 PageRank 中心度。被调用最多的核心 Service、共享类型和宿主页面，会自动浮到仓库地图最前面。

仓库更新到新 `commit` 时，不必推倒重来：直接用 `git diff-tree <oldCommit> <newCommit>` 拿到增删改清单，OID 没变的文件直接复用旧骨架，只重新解析变动的那几个文件。

### 3. 运行时探索：地图 → 骨架 → 精读，免解包

AI 开始分析需求时，不再把一千多个文件解包写进临时工作目录。工具层直接对接 `GitCodebaseHandle`：

```text
① 读 sources/repo-map-1.md     ← 看模块分布、PageRank 核心文件、路由与契约（~2K Token）
        ↓
② 调 workspace_outline          ← 新增！看候选目录或文件的签名骨架与被引用数（~4K Token）
        ↓
③ 调 workspace_search           ← 底层走 git grep，毫秒级定位精确符号/字段
        ↓
④ 调 workspace_read             ← 只精读最终锁定的 3~10 个关键文件（LRU 缓存 + 1:1 原始行号）
```

以前模型为了确认某个目录下哪个类负责提测校验，往往要连续 `workspace_read` 五六个几百行的 Java 文件；现在一次 `workspace_outline` 就能把整个包下的类名、注解和方法签名全看清，只精读真正相关的那一两个实现文件。

### 4. 防幻觉核验 + L4 逻辑卡片复用

有两个很现实的工程细节值得一提。

**同步核验怎么不改爆十个文件？** 项目里的 `validateEvidence`、`validateSourceAnchors`、`parseDesignBaseline` 等 6 处校验全是同步函数。我们在 `CodebaseVerifier` 里让 `hasPath` 直接查内存 Manifest（O(1)），`containsExcerpt` 优先命中 LRU 缓存（模型刚读过的文件几乎 100% 在缓存里），仅未命中时对本地 bare 仓做一次同步 `cat-file`；`containsText` 走本地 `git grep -F -l`，多行引文则先用最长非空行锁定候选文件再校验完整规范化片段。十几个既有同步校验器零异步改造，防幻觉防线纹丝不动。

**同一仓库被多个需求反复分析怎么办？** 每次需求分析通过 `validateEvidence` 与 `observedExcerpt` 校验后，`KnowledgeCache` 会自动把已核实的模块摘要、入口文件和关键规则沉淀成按 `(repoHash, commit, module)` 索引的 **L4 逻辑卡片**。

下次同仓库再来新需求时：

- `commit` 没变，直接把逻辑卡片作为起点注入 Manifest（控制在 6K 字符以内），减少重复摸底；
- `commit` 变了，通过 `git diff-tree` 拿到变更文件，再顺着 L1 依赖图的反向边做 BFS 扩散（`expandAffectedFiles`）。比如只改了 `CitService.java`，依赖它的 `CitController.java` 所在后端卡片会自动失效重读，而完全不受影响的前端页面卡片依然有效复用。

## 五、实测效果：拿当初报错的两个真实仓库验一遍

写完单测后，我们把最初报错的那两个真实仓库（不填子目录、整仓读取）重新跑了一遍，结果对比很直观：

| 对比维度 | 前端仓库（739 文件 / 3.98 MiB） | 后端仓库（1,335 文件 / 8.85 MiB） |
| :--- | :--- | :--- |
| **旧方案耗时与结果** | **85.0 秒**（极易撞 90s 超时并误报已取消） | **直接失败**（超出 8 MiB 累计上限） |
| **新方案冷启动（首次拉取+AST建索引）** | **17.6 秒** | **10.7 秒** |
| **新方案热缓存（同 commit 复用）** | **1.7 秒** | **1.87 秒** |
| **项目内快照体积** | ~4,200 KiB → **9.4 KiB** | 超 9,500 KiB 失败 → **24.4 KiB** |
| **AST 索引与依赖边** | 653 文件 / 2,367 条依赖边 | 1,241 文件 / 3,634 条依赖边 / 120 条后端路由 |
| **`workspace_search`（git grep）** | **195 ms** | **181 ms** |

单测层面，我们在真实本地多语言 Git 仓库（含 TS/TSX、Vue、Java Spring、SQL、>512 KiB 超大文件、私钥敏感文件）上验证了冷热缓存、跨 commit 增量索引、`workspace_outline`、凭据拦截、多行引文核验和 L4 依赖传递失效，连同原有需求、工作区、Agent 运行时、测试执行与架构图测试共 **140 个用例全部通过**。

## 六、回看这次重构的几点取舍

回头看，整个改造真正让它能在短时间内稳稳落地的，不是堆了多少前沿概念，而是几个克制的决定：

- **先修根因再抽象**：Phase 0 先用 `cat-file --batch` 和超时区分止血，立刻把 85 秒降到 16 秒，再在 Phase 1~2 抽离 `server/codebase/`，每一步都可独立验证。
- **尊重环境现实**：不强求一步到位接 Git REST API 或上向量数据库，而是把本机已有的 Git 2.49（`bare`、`cat-file --batch`、`git grep`、`diff-tree`）和 WASM 版 `web-tree-sitter` 用到极致。
- **安全与证据边界不退让**：共享缓存永不 `checkout`、禁用 hooks/LFS/symlink、凭据文件读取即拦截、所有引文仍按固定 `commit` 逐字核验。

回到开头那条让人头疼的报错。现在新建需求项目时，前后端整仓地址直接填进去，几秒到十几秒就能完成轻量索引——不需要把 1,335 个文件硬塞进一个 10 MB 的 Markdown，也不用再猜该把模块目录切得多细才能躲过 8 MiB 红线。

把代码「搬回家」从来不是目的。让 AI 拿到一张好地图、一根趁手的手电筒，并且每句结论都有据可查，才是代码上下文工程该干的事。

# 小沐 Xiaomu Pet｜工作区治理

版本：0.1 · 2026-12-14 · 关联：[开发计划](development-plan.md)、[PRD](xiaomu-pet-prd.md)、[交付计划](xiaomu-pet-delivery.md)

本文规定**这个仓库怎么改、谁改什么、什么算改对了**。它约束人和 AI 协作者，不描述产品需求。

---

## 1. 六条原则

1. **文档先于代码。** 需求编号、契约、验收方式先落文档，再写实现。没有对应 PRD 编号或验收方式的代码不进入 `main`。
2. **契约先于实现。** 表现层命令、适配器接口、皮肤清单都是契约；实现可以换，契约变更必须走 ADR 与版本号。
3. **纵向切片优先。** 每轮迭代交付一条可演示的端到端链路，而不是同时铺开多个半成品。
4. **证据驱动。** 「完成」等于有可复现的命令输出或验收记录，不等于「写完了」。
5. **隐私约束不可协商。** 绕过 PRD §6 或 A12 换取进度的实现，一律回退。
6. **可回退。** 每个里程碑的产物都要能回到上一个可用状态；数据迁移失败不得破坏旧数据。

## 2. 目录结构与职责

```
xiaomu-pet/
├── AGENTS.md                 协作入口：读什么、按什么顺序、禁止什么
├── README.md                 项目门面：一句话介绍、文档导航、当前状态
├── docs/
│   ├── xiaomu-pet-prd.md          产品口径（只读）
│   ├── xiaomu-pet-delivery.md     里程碑与验收（只读）
│   ├── development-plan.md        执行计划（技术负责人维护）
│   ├── workspace-governance.md    本文件（技术负责人维护）
│   ├── protocol-v1.md             表现层契约 v1（T03 产物）
│   ├── status.md                  进度看板（每轮更新）
│   ├── decisions/                 架构决策记录 ADR
│   └── evidence/                  归档的验收证据（截图、报告，人工挑选）
├── src/
│   ├── shared/               协议类型与皮肤规范：纯类型 + 纯函数，零 I/O、零依赖
│   ├── core/
│   │   ├── pet/              表现层运行时（DOM-free 状态机）
│   │   ├── conversation/     轮次编排、上下文预算、取消与降级
│   │   ├── memory/           记忆服务（V0.4 起）
│   │   ├── adapters/         模型/语音/截图的接口 + 模拟实现
│   │   └── safety/           暂停闸门、权限状态、脱敏日志、用量计数
│   ├── main/                 Electron 主进程：窗口、托盘、快捷键、权限、生命周期
│   ├── preload/              受控的 IPC 桥（contextIsolation 开启，不暴露 Node）
│   └── renderer/             DOM 绘制与气泡 UI（只做演出与输入，不做决策）
├── skins/                    两套测试皮肤（清单 + 透明 PNG 序列）
├── scripts/                  构建、皮肤生成、边界检查、冒烟测试
├── tests/                    单元测试、契约测试、验收模拟
└── artifacts/                每轮生成的截图与报告（gitignore）
```

**依赖方向（单向，由边界脚本强制）**

```
renderer / main / preload  ──▶  core  ──▶  shared
```

- `shared/` 不得 import 任何其他目录，也不得 import Node/Electron/DOM。
- `core/` 不得 import `electron`、`main/`、`renderer/`、`node:fs`、`node:child_process`；时间、随机数、I/O 一律通过注入。
- `renderer/` 不得 import `node:*`；不直接持有模型凭据。
- `main/` 是唯一可以碰 `electron` 与文件系统的位置。
- 会话状态（窗口位置、设置）由 `main/` 落盘；`core/` 只处理纯逻辑。

## 3. 边界检查（自动，失败即阻断）

`scripts/check-boundaries.mjs` 用静态扫描检查以下规则，任何一条命中即退出非零：

| 规则 | 禁止内容 |
|---|---|
| B1 | `shared/` 出现任何 `import`（除相对路径的 `shared/` 内部文件） |
| B2 | `core/` 出现 `electron`、`node:fs`、`node:child_process`、`node:path`、`renderer/`、`main/` |
| B3 | `renderer/` 出现 `node:` 前缀模块或 `electron` 主进程 API |
| B4 | 任意源文件出现 `process.env.OPENAI` 之类的凭据读取（凭据只能来自系统凭据存储的单一模块） |
| B5 | 任意源文件出现 `clipboard`、`readClipboard` 之类的剪贴板读取（PRD §6 最少采集） |

边界检查随 `npm run verify` 一起跑；新增目录或新增依赖时必须同步更新本表。

**隐私静态检查**（`npm run privacy`，W-10 起纳入 verify）：

| 规则 | 检查内容 |
|---|---|
| P-CRED | `safeStorage` 只允许出现在主进程的 `src/main/credentials.ts` 与 `src/main/memory-repository.ts` |
| P-NET | `fetch` / `XMLHttpRequest` / `net.request` 只允许出现在 `src/core/adapters/` |
| P-CAPTURE | `desktopCapturer` 只允许出现在 `src/main/app.ts` |
| P-MEDIA | `getUserMedia` 只允许出现在对话面板（按住说话）与平台样机 `src/renderer/lab/` |
| P-CLIP | 不读取剪贴板（`clipboard.*` / `readText` / `readHTML`） |
| P-AUTH | `authorization` 鉴权头只允许出现在模型适配器 |

## 4. 命名与编码规范

- TypeScript `strict` 全开（含 `noUncheckedIndexedAccess`）；禁止 `any`，禁止 `@ts-ignore`（确有必要时写 `@ts-expect-error` 并附理由）。
- ESM + 相对路径 `.ts` 后缀导入；文件 `kebab-case`，类型 `PascalCase`，函数与变量 `camelCase`，常量 `SCREAMING_SNAKE`。
- 错误必须走**枚举化错误码**（契约错误码或模块内联合类型），禁止 `catch {}` 静默吞掉；降级路径必须产生可观测事件。
- 引用产品规则的注释写编号，例如 `// PRD MEM-02：确认后才持久化`。
- 核心层不硬编码面向用户的文案：文案集中在 `src/renderer/` 或独立的文案表，核心层只返回状态与错误码。
- 时间、随机数、定时器在 `core/` 内一律依赖注入，保证可测与可复现。
- 提交里不出现 `console.log` 调试残留；诊断输出走统一日志模块（已脱敏）。

## 5. 分支、提交与版本

- 单人阶段直接在 `main` 上小步提交；任务编号写进提交信息，便于回溯。
- 提交格式：`<type>(<任务编号>): 摘要`，`type ∈ feat | fix | docs | test | build | refactor | chore`。例：`feat(W-06): 表现层命令幂等与动作回退`。
- 一个提交只做一件事；契约变更单独提交（`docs` 或 `feat` + ADR）。
- 版本号跟随里程碑：V0.1 阶段为 `0.1.x`；里程碑放行时打 `v0.1.0` 标签并写发布说明。
- 回退：每个里程碑放行前记录「上版回退步骤」，包含代码回退与本地数据（设置/记忆）回退。

## 6. Definition of Done

**任务级**

- [ ] 对应 PRD 编号或交付任务号写在实现与测试里；新增行为有可复现样例。
- [ ] `npm run verify`（typecheck + test + build + boundaries）全绿。
- [ ] 失败路径（超时/取消/缺动作/权限拒绝）至少各有一条用例或手工记录。
- [ ] 文档同步：契约或行为变化已更新 `protocol-v1.md` / 计划 / 看板。
- [ ] 没有新增未记录的依赖、没有绕过隐私约束的捷径。

**里程碑级**

- [ ] 交付计划中该里程碑的验收编号逐条通过并有记录。
- [ ] 已知限制清单和回退步骤可执行。
- [ ] 演示在不依赖网络与真实模型的情况下可完成（模拟适配器）。

## 7. 验证命令与证据

| 命令 | 作用 | 何时跑 |
|---|---|---|
| `npm run typecheck` | 类型与契约一致性 | 每次改动 |
| `npm test` | 单元/契约/验收模拟测试 | 每次改动 |
| `npm run boundaries` | 模块依赖与隐私禁项扫描 | 每次改动 |
| `npm run privacy` | 能力归属静态检查（P-CRED/P-NET/P-CAPTURE/P-MEDIA/P-CLIP/P-AUTH） | 每次改动 |
| `npm run build` | 产物构建 | 合并前 |
| `npm run verify` | 以上五者的串联 | 合并前 |
| `npm run smoke` | 启动 Electron 冒烟并截图 | 涉及窗口/渲染的改动 |
| `npm run package` | 生成目录分发产物到 `release/` | 里程碑放行前 |

证据保存规则：`artifacts/<YYYY-MM-DD>/<任务号>/` 存放当轮全部产物；需要长期留档的挑 1–3 个复制到 `docs/evidence/`，并在看板的证据列链接。截图与日志里不得出现真实用户内容或凭据；演示只用合成素材。

## 8. 隐私与安全硬约束（可审查）

| # | 约束 | 来源 | 检查方式 |
|---|---|---|---|
| P1 | 不采集剪贴板、浏览历史、键盘输入 | PRD §6.2 | 边界检查 B5 + 代码审查 |
| P2 | 截图默认不落盘，仅本轮内存；取消即释放 | PRD §4.2、VIS-01 | 测试断言 + 审查 |
| P3 | 日志只含耗时、错误类型、模型标识、用量；不含正文/媒体/凭据 | PRD §6.2、A12 | 日志模块单测 + 抽查 |
| P4 | 暂停后不发起新请求、不展示迟到结果、无声无动作 | PRD §3、SAFE-01 | 单测 + A12 手工 |
| P5 | 长期记忆只在用户确认后写入；删除须传播到本机条目、索引、缓存与摘要 | PRD MEN-02/03 | V0.4 起每条用例覆盖 |
| P6 | 凭据只进系统凭据存储，不入日志、不入仓库、不写设置文件 | PRD §6.3 | 边界检查 B4 + 审查 |
| P7 | 未经用户明确操作不主动截屏、不常驻监听 | PRD §1 首版不做 | 能力清单审查 |
| P8 | 皮肤包只允许声明式资源，禁止脚本与远程引用 | PRD §5 | 皮肤校验器 + 坏包用例 |

违反任一约束的改动：**立即回退，不进入评审**。

## 9. 文档体系与同步规则

| 文档 | 维护人 | 谁能改 | 何时改 |
|---|---|---|---|
| `xiaomu-pet-prd.md` | 产品负责人 | 仅产品 | 产品口径变化时；开发侧只引用不修改 |
| `xiaomu-pet-delivery.md` | 技术/发布负责人 | 项目负责人确认 | 里程碑、验收编号、发布时间变化时 |
| `development-plan.md` | 技术负责人 | 技术负责人 | 每轮迭代开始/结束 |
| `workspace-governance.md` | 技术负责人 | 技术负责人（改规则需 ADR） | 目录、依赖、流程变化时 |
| `protocol-v1.md` | 技术负责人 | 技术负责人（需 ADR） | 契约变更，带版本号 |
| `status.md` | 技术负责人 | 任意协作者 | 任务状态变化时 |
| `decisions/ADR-*.md` | 提议人 | 提议人（结论不可改，只能新增） | 做出重大决策时 |

**契约变更流程**：改 `protocol-v1.md` → 写 ADR（含兼容性影响）→ 升 `version` → 更新契约测试 → 再改实现。**不允许**先改实现再补文档。

## 10. 依赖与许可

- 新增依赖必须有：用途一句话、体积与维护活跃度、许可证类型，记录在 ADR 或提交信息里。
- 禁止引入遥测/分析 SDK、崩溃上报（除非产品明确批准并写隐私说明）。
- 美术素材必须记录来源与授权，写在皮肤清单的 `author`/`license` 字段；示例皮肤只放程序生成或已授权素材。
- 锁文件（`package-lock.json`）随代码提交；依赖升级单独提交并跑完整 verify。

## 11. 工作区卫生

- 不入库：`node_modules/`、`dist/`、`artifacts/`、`.local/`、日志。
- 临时脚本放 `scripts/spike/`，文件名带日期与用途，任务完成后删除或转正。
- 本地运行时数据（窗口位置、设置、记忆库）只放 `userData` 目录，不写进仓库。
- 演示用的截图/日志只用合成数据；真实用户数据一律不进入仓库。
- 每轮结束前检查 `git status`：没有意外的构建产物、没有误提交的凭据或本地路径。

## 12. 自审清单（提交前 10 条）

1. 改动能对应到一个 PRD 编号或交付任务号吗？
2. 契约文档同步了吗？改动是否影响已有验收编号？
3. 失败路径有可观测事件吗？有没有静默吞错？
4. 有没有把决策写进代码（硬编码平台/服务/路径）？
5. 日志和错误信息里有没有正文、媒体、凭据、绝对路径？
6. 新增依赖有必要吗？许可证与体积记录了吗？
7. 测试是可复现的（无网络、无真实模型、时钟可控）吗？
8. 这个改动回退后会不会破坏本地数据？
9. 两套测试皮肤都能走通吗？换外观是否改变了对话行为？
10. 看板与证据更新了吗？下一轮第一件事写清楚了吗？

---

维护人：技术负责人 ｜ 上次更新：2026-12-14 ｜ 规则变更需 ADR

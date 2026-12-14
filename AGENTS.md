# AGENTS.md · 协作入口

本仓库是「小沐 Xiaomu Pet」的 Windows 桌宠工程。**任何人或 AI 协作者在动手前，按以下顺序读文档、按以下规则改代码。**

## 阅读顺序（必修）

1. [README](README.md) —— 项目是什么、当前在哪一步
2. [开发计划](docs/development-plan.md) —— 当前迭代做什么、下一个任务是什么
3. [工作区治理](docs/workspace-governance.md) —— 目录职责、依赖方向、DoD、隐私硬约束
4. [进度看板](docs/status.md) —— 任务状态；认领任务前先看这里
5. 涉及接口时读 [表现层契约 v1](docs/protocol-v1.md)；涉及决策时读 [ADR](docs/decisions/)
6. 产品口径与验收清单：[PRD](docs/xiaomu-pet-prd.md)、[交付计划](docs/xiaomu-pet-delivery.md)（这两份只读）

## 工作流（缺一步都不算完成）

1. 在看板找到一个 `todo` 任务，或由用户指定任务编号（`W-xx` / `A-xx` / `T-xx`）。
2. 先改文档：需要新契约先改 `docs/protocol-v1.md`，需要新决策先写 ADR。
3. 再写实现与测试；测试必须可离线、时钟可控、不依赖真实模型。
4. 跑 `npm run verify`（typecheck + boundaries + privacy + test + build）全绿。
5. 产出证据（截图 / 事件序列 / 验收记录）到 `artifacts/<日期>/`，必要的归档到 `docs/evidence/`。
6. 更新 [进度看板](docs/status.md) 与 [开发计划](docs/development-plan.md) 的对应行；提交信息带任务编号：`feat(W-06): ...`。

## 硬约束（违反即回退）

- **不采集剪贴板、浏览历史、键盘输入**；不后台定时截屏；不常驻监听（无用户明确操作不采集）。
- 截图默认不落盘；取消即释放；日志不写正文、媒体、凭据、绝对路径。
- 暂停后不发起新请求、不展示迟到结果、无声无动作。
- 长期记忆只在用户确认后写入；删除必须传播到条目、索引、缓存与摘要。
- 凭据只进系统凭据存储，不进仓库、不进日志、不进设置文件。
- 皮肤包只允许声明式资源，禁止脚本与远程引用。
- `core/` 与 `shared/` 不得 import `electron`、DOM、`node:fs`；时间与 I/O 一律注入。
- 不删除或放宽已通过的验收用例来换进度；只能削减范围并明示。

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm run typecheck` | 类型检查 |
| `npm run boundaries` | 模块依赖与隐私禁项扫描（5 条规则） |
| `npm run privacy` | 能力归属静态检查（6 条规则：凭据/网络/采集/麦克风/剪贴板/鉴权头） |
| `npm test` | 单元 / 契约 / 验收模拟（当前 126 条） |
| `npm run build` | 构建核心库 + 主进程 + preload + 渲染进程 + 页面 |
| `npm run verify` | 以上五道闸串联 |
| `npm run skins` | 重新生成两套测试皮肤（需 Pillow） |
| `npm run icons` | 重新生成应用/托盘图标（需 Pillow） |
| `npm start` | 启动桌宠（托盘常驻） |
| `npm run smoke` | 自动冒烟并落盘证据（窗口/透明/换肤/找回/截图源/内存/对话/日志/用量） |
| `npm run lab` | 平台风险样机（截图预览、录放音打断、DPI） |
| `npm run package` | 目录分发打包到 `release/` |
| `npm run demo:a02` | 纯 Node 回放 A02 事件序列 |

注意：启动脚本走 `scripts/electron-run.mjs`，它会清掉 `ELECTRON_RUN_AS_NODE`，避免 Electron 被当成 Node 运行。

## 当前状态（2026-12-14）

- V0.1–V0.5 技术自检完成；**V1.0 RC 候选发布版 1.0.0-rc.1**：用户指南、隐私说明、发布说明、安装/回退演练、设置兼容测试、性能复测完成；打包冒烟 79 项通过。验收记录见 [acceptance-v1.0-rc.md](docs/acceptance-v1.0-rc.md)。
- 当前基线：`npm run verify`（126 测试 / 5 依赖规则 / 6 隐私规则）与 `npm run smoke`（79 项）全绿；待机 ~289 MB / 3 进程，CPU 短时 0.1%。
- 未完成：正式发布的人工清单（干净机器、升级回退实测、真实模型/语音评测、30 分钟 CPU、签名/安装器决策）。
- 下一步：正式发布准备（W-29）——先补人工项，再决定签名与安装器；未通过前保持 RC 标签。
- 硬约束不变：截图/音频不落盘、日志不含正文/媒体/密钥、记忆与凭据加密、删除传播、暂停即静默。

# 小沐 Xiaomu Pet｜表现层命令契约 v1

状态：**已定稿（2026-12-14，D1 技术栈确认后冻结）** · 版本：`protocolVersion = 1` · 日期：2026-12-14
关联：[PRD §5](xiaomu-pet-prd.md)、[ADR-0002](decisions/ADR-0002-contract-first.md)、[ADR-0003](decisions/ADR-0003-skin-format.md)

本契约定义「对话编排 / 桌面宿主」与「宠物表现层」之间**唯一**的交互面。表现层只负责演出，不决定看什么、记什么、调用什么服务（PRD §5）。

## 1. 通用信封

每条命令与事件都携带：

| 字段 | 类型 | 说明 |
|---|---|---|
| `version` | integer | 契约版本，当前 `1`。不匹配直接拒绝（`unsupported_version`） |
| `commandId` | string | 命令唯一 ID。重复 ID 不重复执行（幂等），返回 `duplicate_command` |
| `turnId` | string | 轮次 ID。只接受当前有效轮次；过期轮次返回 `stale_turn` |
| `type` | string | 命令类型，见第 2 节 |
| `payload` | object | 类型相关载荷 |

样例（来自 PRD §5，可直接用于联调）：

```json
{
  "version": 1,
  "commandId": "cmd-42-03",
  "turnId": "turn-42",
  "type": "playAction",
  "payload": { "name": "nod", "priority": "normal" }
}
```

## 2. 命令

| 命令 | payload | 行为 | 失败情况 |
|---|---|---|---|
| `getCapabilities` | `{ skinId? }` | 返回当前外观的能力报告（事件 `capabilities`） | 无 |
| `playAction` | `{ name, priority?: low\|normal\|high }` | 播放动作；动作不存在时**回退 `idle`** 并上报 `unsupported_action` | `unsupported_action`、`unknown_action`（连 idle 都没有） |
| `showBubble` | `{ text, sequence, final }` | 顺序更新同一个气泡；`sequence` 小的旧片段被忽略；`final: true` 表示本轮文本完成 | `invalid_payload`（乱序片段） |
| `speak` | `{ audioRef, sentence? }` | 播放已合成的语音；`audioRef` 由宿主分配，仅本轮有效 | `muted`、`stale_turn` |
| `playSound` | `{ soundId }` | 播放外观包内的本地音效 | `audio_unavailable`（外观无此音效）、`muted` |
| `stop` | `{ reason: user\|turn-cancelled\|pause\|shutdown\|error }` | 停止本轮播放与动作，清空队列；多次调用结果一致 | 无 |
| `loadSkin` | `{ validatedSkinId }` | 新外观就绪后再替换；失败保留旧外观 | `skin_load_failed` |

**通用规则**

1. **幂等**：同一 `commandId` 第二次到达不执行，返回 `duplicate_command` 事件；不做重放。
2. **轮次隔离**：`turnId` 与当前轮次不同 → `stale_turn`，不产生动作与声音；宿主在停止/新会话/暂停后必须丢弃旧轮次命令。
3. **暂停优先**：暂停状态下除 `stop`、`loadSkin`、`getCapabilities` 外全部拒绝（`paused`），且不缓存待播队列。
4. **静音**：`speak` 与 `playSound` 静音时返回 `muted`，文字气泡不受影响（PRD §3）。
5. **动作名映射**：模型输出的动作建议必须先映射到当前外观的动作集合，再作为 `playAction` 下发；不得把模型输出当作可执行指令（PRD §5）。
   表现层动作词表：必需 `idle`；推荐 `listen/think/speak/nod/error`；生命行为系统（ADR-0012）使用可选动作 `rest`（趴下休息）、`stretch`（被拎起/伸懒腰）、`look`（看过来）。可选动作缺失时按同一规则回退 `idle` 并上报 `unsupported_action`，不中断对话。
6. **音频引用**：由宿主分配、仅本轮有效；表现层不得缓存或跨轮复用 `audioRef`。

## 3. 事件（表现层 → 宿主）

| 事件 | 字段 | 触发时机 |
|---|---|---|
| `capabilities` | `capabilities` | 响应 `getCapabilities`，或外观切换后 |
| `actionStarted` | `turnId, action` | 动作开始播放（含回退后的实际动作名） |
| `actionFinished` | `turnId, action` | 非循环动作播完 |
| `bubbleUpdated` | `turnId, text, sequence, final` | 气泡内容更新 |
| `speechStarted` | `turnId, audioRef` | 语音开始播放 |
| `speechEnded` | `turnId, audioRef` | 播放结束、被停止、被静音或被新一轮顶掉 |
| `soundPlayed` | `turnId, soundId` | 音效实际播放（静音时不会出现） |
| `skinLoaded` | `skinId, previousSkinId` | 外观替换完成 |
| `stopped` | `turnId, reason` | 执行 `stop` |
| `clicked` | `turnId` | 用户点击宠物；后续动作由宿主决定 |
| `failed` | `turnId, code, detail?` | 任何拒绝或降级，禁止静默失败 |

**点击语义**：表现层只回报点击，不自行打开对话、不自行截图（PRD §3/§5）。

## 4. 错误码

| 错误码 | 含义 | 宿主动作 |
|---|---|---|
| `unsupported_action` | 当前外观没有该动作，已回退 `idle` | 记录并继续，不重试 |
| `unknown_action` | 连 `idle` 都不可用（外观损坏） | 触发外观重载或报错 |
| `stale_turn` | 命令属于过期轮次 | 丢弃，不影响新轮次 |
| `duplicate_command` | 命令 ID 重复 | 忽略 |
| `invalid_payload` | 载荷/顺序不合法 | 丢弃并记录 |
| `unsupported_version` | 契约版本不兼容 | 阻止该实现加载 |
| `skin_load_failed` | 外观加载失败 | 保留旧外观（SKIN-01） |
| `skin_incompatible` | 外观版本/规格不兼容 | 保留旧外观并提示原因 |
| `audio_unavailable` | 音频设备或音效缺失 | 降级为字幕 |
| `muted` | 静音中 | 只显示字幕 |
| `paused` | 暂停中 | 不重试，等待恢复 |
| `tick_failed` | 动画推进异常 | 回退 idle 并记录 |

## 5. 能力报告

`capabilities` 至少包含：`version`、`skinId`、`actions[]`、`sounds[]`、`supportsLipSync`、`supportsSound`、`framesPerAction{}`。宿主据此决定可下发哪些动作、是否需要字幕降级。

## 6. 外观包（皮肤包）

规格见 [ADR-0003](decisions/ADR-0003-skin-format.md) §决策。要点：声明式 `manifest.json` + 相对路径 PNG 序列；必需 `idle`；推荐 `listen/think/speak/nod/error`；禁止脚本、远程 URL、绝对路径；版本不兼容或资源缺失时拒绝加载并保留旧外观。

## 7. 版本兼容策略

- `version` 只在破坏性变更时递增；新增可选字段不升版本。
- 未知命令类型 → `invalid_payload`；未知错误码 → 按 `failed` 处理。
- 旧外观包在 `skinVersion` 兼容期内必须继续可加载；不兼容时明确报错，不静默替换成别的皮肤。

## 8. 契约测试矩阵（W-02 产出，W-06 回填结果）

| 编号 | 场景 | 期望 | 对应验收 |
|---|---|---|---|
| C-01 | 同一 `commandId` 的 `playSound` 连发两次 | 第二次 `duplicate_command`，音效只响一次 | A02 |
| C-02 | 外观缺 `nod`，下发 `playAction: nod` | `failed/unsupported_action` + `actionStarted: idle` | A02 |
| C-03 | 两套外观回放同一事件序列 | 文字气泡一致，动作差异仅在缺动作时出现 | A02 |
| C-04 | `stop` 后注入旧轮次的 `speak` | `stale_turn`，无旧声音 | A03 |
| C-05 | 流式气泡乱序到达（sequence 3 → 2） | 旧片段被忽略，不覆盖新文本 | CHAT-01 |
| C-06 | 暂停中下发 `playAction` | `paused`，无动作无声音 | SAFE-01 |
| C-07 | `version: 2` 的命令 | `unsupported_version` | 契约 |
| C-08 | 加载版本不兼容的外观 | `skin_load_failed`/`skin_incompatible`，旧外观保持 | SKIN-01 |
| C-09 | 静音中 `speak` | `muted`，气泡照常显示 | AUD-02 前置 |
| C-10 | 同一 `audioRef` 重复 `speak` | 不重复发声、不报错 | A03 |

## 9. 变更流程

改本文件 → 写 ADR（含兼容性影响）→ 升 `version` → 更新第 8 节测试矩阵 → 再改实现。**不允许**先改实现再补文档。

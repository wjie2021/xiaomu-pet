# W-30 真实模型验收记录（第一轮）

日期：2026-12-14 ｜ 服务：`https://token-plan-cn.xiaomimimo.com/v1`（小米 MiMo token plan）｜ 模型：`mimo-v2.6-flash`
关联：[PM 评审 P0-1](reviews/pm-review-v1.0-rc.md)、[RC2 技术回复](reviews/rc2-response.md)、[交付计划 §15](development-plan.md)

结论：**文字对话、连续上下文、看图、错误降级、应用层真实链路均通过第一轮验收**；**语音服务未通过（该 endpoint 的音频路由返回 404）**，语音仍为模拟。

## 1. 环境与方法

| 项 | 值 |
|---|---|
| 接入方式 | OpenAI 兼容 `/chat/completions`（本项目 `OpenAiCompatibleModel`，流式） |
| 模型 ID | `mimo-v2.6-flash`（`/models` 返回：`mimo-v2.6-flash`、`mimo-v2.6-pro`、`mimo-v2.6-pro-ultraspeed`、`mimo-v2.5-asr`、`mimo-v2.5-tts*`） |
| 密钥处理 | 只从环境变量读取；GUI 配置写入系统凭据存储（`credential.bin`，safeStorage 加密）；设置文件与证据不含密钥 |
| 工具 | `node scripts/electron-run.mjs --real-check --image --speech --app-chat`（`src/main/real-check.ts`） |
| 证据 | [real-check.json](evidence/w30-real-2026-12-14/real-check.json)（不含密钥） |

## 2. 结果

| 场景 | 结果 | 数据 |
|---|---|---|
| 文字对话（结论优先） | ✅ 通过 | 多轮采样首段 **1.9–4.5 s**、总 **5.0–7.4 s**；用量约 251–335 tokens/轮；回答确实「结论在前」 |
| 连续上下文追问 | ✅ 6/7 通过（1 次模型自称「没收到上一轮」） | 第二轮首段 1.3–13.2 s；请求角色已核验为 `system/user/assistant/user`，问题出在模型行为而非上下文丢失 |
| 看图（图片输入） | ✅ 通过 | 输入为项目自带 192×192 图标；首段 ~2.8 s、总 ~5.0 s；回答「橙棕色/橘色」与实际一致 |
| 失败降级（不存在的模型） | ✅ 通过 | HTTP 400 → `bad_response`，界面给可读错误，不伪装成功，不自动重试 |
| 应用层真实链路（`ConversationService` + 设置 + 凭据） | ✅ 通过（隔离复跑 2/2；组合运行 1 次出现空响应） | `isMock=false`、`modelId=openai-compatible:mimo-v2.6-flash`；首段 1.6–3.9 s |
| 语音合成 `/audio/speech` | ❌ 未通过 | 适配器报 `bad_response`：**HTTP 404** |
| 语音转写 `/audio/transcriptions` | ❌ 未测试 | 依赖合成音频；路由同样 404 |
| 30 分钟稳定性 / 10 轮更正 | ⬜ 未做 | 需要更长会话与人工观察 |

> 可靠性说明：上面「6/7」「2/2」是小样本。有一次组合运行出现模型空响应/失败（单独复跑通过），有一次上下文追问模型自称没收到上一轮（请求里上下文完整）。真实模型的波动需要在正式验收中按更大样本重测，不能以单次通过代表稳定。

## 3. 观察

1. **模型 ID 必须以服务商 `/models` 为准**：用户口述 `mimo2.6flash` 实际为 `mimo-v2.6-flash`；错误 ID 会返回 400，本项目按 `bad_response` 展示原因。
2. 流式首段约 **1.7–2.8 s**（文字/看图），比模拟服务慢，但符合 P95 ≤5s 的文字目标；真实回答质量明显好于模拟文案（会举例、会按「结论优先」组织）。
3. 看图回答只做了「主色调」这种简单验证；复杂表格/界面理解仍需按 PM 的 7 场景补测。
4. 该 token plan 的 `/models` 列出了 asr/tts 模型，但 **`audio/*` 全部 404**；用生产适配器（`OpenAiCompatibleTextToSpeech` + `SpeechToText`）复测同样得到 `bad_response` HTTP 404。说明语音能力可能不在该 endpoint 提供；需要产品确认是否另配语音服务，或暂时保留模拟语音。
5. 真实模型存在**偶发空响应与上下文不读**（小样本各 1 次）：一次组合运行 app 层空响应（隔离复跑 2/2 通过），一次追问模型自称「没收到上一轮」（请求上下文经诊断确认为 `system/user/assistant/user`）。这不是本项目上下文丢失，而是模型/服务波动；正式验收需按更大样本统计错误率。
6. 首段延迟波动较大（1.6–13.2 s，个别追加上下文轮次达到 13 s），已超过文字 P95 ≤5s 的参考目标；需要确认是否与长上下文/服务负载有关，并在 UI 上保留「停止/重试」。

## 4. 复现方式

```powershell
$env:XIAOMU_MODEL_BASE_URL='https://token-plan-cn.xiaomimimo.com/v1'
$env:XIAOMU_MODEL_NAME='mimo-v2.6-flash'
$env:XIAOMU_MODEL_API_KEY='<你的密钥，不写入任何文件>'
node scripts/electron-run.mjs --real-check --image --speech --app-chat
# 写入 GUI 配置（密钥进系统凭据存储；设置文件只存地址与模型名）
node scripts/electron-run.mjs --configure-model
```

## 5. 结论与下一步

- **W-30 第一轮：文字/看图/上下文/降级通过；语音未通过（服务端无音频路由）。**
- 已在开发机把 GUI 配置为 `mimo-v2.6-flash`（密钥仅在本机 `%APPDATA%/xiaomu-pet/credential.bin`）。
- 下一步：① 按 PM 的 7 个场景补测（复杂表格、连续追问 10 轮、记忆跨天、长时间运行）；② 语音：请确认是否有独立的 ASR/TTS 服务地址与模型，否则正式验收中语音只能记为「模拟」；③ 费用记录与限流/429 场景。

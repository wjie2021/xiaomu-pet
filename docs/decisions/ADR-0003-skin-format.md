# ADR-0003 皮肤包格式 v1

状态：接受（源自 PRD §5 建议，作为 V0.1 实现口径） · 日期：2026-12-14

## 背景

PRD §5 要求外观可自定义、SKIN-01 要求非开发者按示例制作并加载新外观且无需改代码，同时要求「只允许声明式资源，不允许脚本和远程引用」。V0.1 需要两套测试皮肤来证明表现层独立。

## 决策

皮肤包 = 一个目录，含 `manifest.json` + 透明 PNG 序列：

```json
{
  "skinVersion": 1,
  "id": "xiaomu-test-a",
  "name": "测试外观 A",
  "author": "内部",
  "license": "内部测试素材，不可再分发",
  "preview": "preview.png",
  "frameSize": { "width": 192, "height": 192 },
  "anchor": { "x": 96, "y": 176 },
  "fps": 8,
  "actions": {
    "idle":  { "frames": ["frames/idle-1.png", "frames/idle-2.png"] },
    "think": { "frames": ["frames/think-1.png"], "loop": "hold" },
    "speak": { "frames": ["frames/speak-1.png", "frames/speak-2.png"] },
    "listen":{ "frames": ["frames/listen-1.png"] },
    "nod":   { "frames": ["frames/nod-1.png", "frames/nod-2.png"], "loop": "once" },
    "error": { "frames": ["frames/error-1.png"] }
  },
  "sounds": { "tap": { "file": "sounds/tap.wav" } }
}
```

规则：

- 必需动作 `idle`；推荐 `listen / think / speak / nod / error`。缺失推荐动作不回退失败，只上报 `unsupported_action` 并回退 `idle`。
- 路径必须相对、只允许 `[A-Za-z0-9._\-/]`，扩展名 `png/webp`（音频 `wav/ogg/mp3`）；拒绝绝对路径、`..`、URL、脚本。
- 限制：清单 ≤ 256 KB，单动作 ≤ 600 帧，全皮肤 ≤ 2000 帧，帧尺寸 ≤ 4096²。
- 版本不兼容、缺 `idle`、资源缺失一律拒绝加载，保留旧外观（SKIN-01）。
- 换外观不改变人格、记忆与音色；音色另有设置（PRD §5）。

## 测试皮肤设计

| 皮肤 | 动作 | 用途 |
|---|---|---|
| `xiaomu-test-a` | idle / listen / think / speak / nod / error 全有 | A02 基准：完整演出 + 音效 |
| `xiaomu-test-b` | 缺 `nod`（只有 idle / listen / think / speak） | A02 回退：缺动作报 `unsupported_action` 并回退 idle，气泡照常 |

两套皮肤由 `scripts/gen_skins.py`（Python + Pillow）程序生成，保证可复现、无版权争议；正式原创角色在 V0.5 替换。

## 后果

- 优点：解析器简单、可校验、可测试；非开发者改色即可产出新外观。
- 限制：透明 PNG 序列体积较大；不支骨骼动画与 3D（PRD 首版不做）。
- 迁移：若后续采用骨骼动画，新增 `skinVersion: 2` 与对应渲染器，旧皮肤保持可加载。

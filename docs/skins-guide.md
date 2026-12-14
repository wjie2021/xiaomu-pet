# 外观制作与导入指南

版本：0.2 · 日期：2026-12-14 · 关联：[ADR-0003](decisions/ADR-0003-skin-format.md)、[ADR-0010](decisions/ADR-0010-skins-and-persona.md)、[ADR-0014](decisions/ADR-0014-pixel-q-avatar.md)、[皮肤规格](protocol-v1.md)

本文面向「不想改代码」的外观作者：做一个本地外观包，在对话面板里导入、预览、应用；出问题时能看懂报错并恢复原外观。

## 1. 外观包长什么样

一个目录，必须有 `manifest.json` 和它引用的资源：

```
my-skin/
├── manifest.json
├── preview.png            # 预览图，建议 192×192 或等比
├── frames/
│   ├── idle-1.png
│   ├── idle-2.png
│   ├── think-1.png
│   └── ...
└── sounds/
    └── tap.wav            # 可选
```

- 帧必须是**透明 PNG（或 WebP）**，同一外观内尺寸一致（例如 192×192）。
- 只允许声明式资源：不允许脚本、不允许远程 URL、不允许绝对路径或 `..`。
- 单个动作最多 600 帧，整个外观最多 2000 帧；清单不超过 256 KB。

## 2. manifest.json

```json
{
  "skinVersion": 1,
  "id": "my-cat",
  "name": "我的小猫",
  "author": "你的名字",
  "license": "仅自用 / CC-BY-4.0 等",
  "preview": "preview.png",
  "frameSize": { "width": 192, "height": 192 },
  "anchor": { "x": 96, "y": 176 },
  "fps": 8,
  "actions": {
    "idle":   { "frames": ["frames/idle-1.png", "frames/idle-2.png"], "loop": "loop" },
    "listen": { "frames": ["frames/listen-1.png"], "loop": "hold" },
    "think":  { "frames": ["frames/think-1.png", "frames/think-2.png"], "loop": "once" },
    "speak":  { "frames": ["frames/speak-1.png", "frames/speak-2.png"], "loop": "once" },
    "nod":    { "frames": ["frames/nod-1.png", "frames/nod-2.png"], "loop": "once" },
    "error":  { "frames": ["frames/error-1.png"], "loop": "hold" }
  },
  "sounds": { "tap": { "file": "sounds/tap.wav" } }
}
```

| 字段 | 说明 |
|---|---|
| `id` | 小写字母/数字/`._-`，全局唯一；导入时 ID 冲突会被拒绝 |
| `name` / `author` / `license` | 面板展示与素材授权说明（必填） |
| `frameSize` / `anchor` | 帧尺寸与锚点（脚底位置）；窗口按 `frameSize × 缩放` 开 |
| `fps` | 动画帧率（1–60）；动作可单独覆盖 |
| `loop` | `loop` 循环 / `once` 播一次 / `hold` 停在最后一帧 |
| `actions` | **必须包含 `idle`**；推荐 `listen/think/speak/nod/error`，生命行为需要 `rest/stretch/look` 时也一并提供（缺了会回退 idle，不中断对话） |
| `sounds` | 可选本地音效（wav/ogg/mp3） |

## 3. 最快的改色方式

仓库自带生成脚本与示例外观 `skins/xiaomu-example`：

1. 打开 `scripts/gen_skins.py`，找到 `PALETTES["xiaomu-example"]` 的 7 个颜色值。
2. 改成你喜欢的颜色（RGBA），保存。
3. 运行 `python scripts/gen_skins.py`（需要 Pillow），重新生成三套测试外观。
4. 把 `skins/xiaomu-example` 整个目录复制出来、改 `manifest.json` 里的 `id` 与 `name`（不要让 ID 和内置外观重复）。
5. 在应用里导入这个目录。

不想用 Python 也可以：用任意绘图工具按同样尺寸与文件名替换帧图片，逻辑不变。

### 像素 Q 版（默认形象）

应用默认使用 `skins/xiaomu-pixel`（像素 Q 版角色，160×224，9 个动作，8fps），由 `npm run skins:pixel`（即 `python scripts/gen_pixel_skin.py`）生成；另有两个发型变体 `xiaomu-pixel-bob`、`xiaomu-pixel-wavy`，可在托盘菜单或设置面板切换。启动默认优先 `xiaomu-pixel`，其次人形备选 `xiaomu-human`，再其次第一个可用外观。

- 想换发型 / 衣服：改 `scripts/gen_pixel_skin.py` 顶部的 `SKIN_SPECS`，每个变体选一组 hair / top / bottom 部件名后重新生成；发色与衣服颜色由 `assets/pixel-src/` 的原图决定，脚本不重着色，要改色需编辑对应素材 PNG；
- 想换成自己的素材：按 `manifest.json` 的 9 个动作替换 `frames/` 即可，不需要改代码；
- 素材说明：现有像素素材来自用户自有项目 `pixel-companion`，原始 PNG 为 DLP 加密（文件头 `%TSD-Header-###%`），已用官方工具按「申请解密 → 自我备案」流程解密到 `assets/pixel-src/`，**仅限内部使用、不得外发**；公开分发前请替换为可外发素材（[ADR-0014](decisions/ADR-0014-pixel-q-avatar.md)）。

## 4. 在应用里导入

1. 打开对话面板 → 右上角 ⚙。
2. 「导入外观包」→ 选择包含 `manifest.json` 的目录。
3. 列表里出现新外观（带预览图），点「应用」即可切换；「恢复默认外观」回到内置外观。
4. 导入的外观在列表里标「导入」，可删除；内置外观不可删除。
5. 导入失败不会影响当前外观，会给出具体原因（缺 idle、资源缺失、版本不兼容、路径不安全等）。

导入后的外观保存在 `%APPDATA%/xiaomu-pet/skins/<id>/`，删除程序目录不会丢失；删掉该目录即可手动清理。

## 5. 常见报错

| 报错 | 原因 | 处理 |
|---|---|---|
| `missing_required_action` | 没有 `idle` 动作 | 补 `idle` 帧序列与清单条目 |
| `asset_missing` | 清单引用的 PNG/音效不存在 | 检查路径大小写与目录结构 |
| `skin_version_unsupported` | `skinVersion` 不是 1 | 改成 1（或等新版本应用） |
| `unsafe_asset_path` | 用了绝对路径、`..` 或 URL | 改为包内相对路径 |
| `unsupported_asset_type` | 帧不是 png/webp，或音效格式不对 | 换格式 |
| `frame_limit_exceeded` | 单动作 >600 帧 / 总帧数 >2000 | 减帧或提高 fps |
| `duplicate_id` | ID 与已有外观重复 | 改 `manifest.json` 的 `id` |

## 6. 设计提示

- 动作语义由应用决定：`think` 在等待模型、`speak` 在流式回答、`nod` 在回答完成、`error` 在失败或降级时播放；生命行为还会用 `rest`（久无互动/深夜趴下）、`stretch`（被拖动时）、`look`（鼠标靠近）。缺失动作会自动回退到 `idle`，不会中断对话。
- 空白区域不挡点击：透明度要真的透明（alpha=0），否则会挡住桌面点击。
- 锚点放在脚底中心，桌宠会「站在」任务栏上方。
- 换外观不改变人格、记忆与音色（音色在语音设置里单独配置）。

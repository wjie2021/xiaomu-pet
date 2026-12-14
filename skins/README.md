# 测试皮肤

本目录由 `scripts/gen_skins.py` 生成，**不要手改帧文件**；改脚本后重新生成。

| 皮肤 | 动作 | 用途 |
|---|---|---|
| `xiaomu-test-a` | idle / listen / think / speak / nod / error + tap 音效 | A02 基准：完整演出与音效 |
| `xiaomu-test-b` | idle / listen / think / speak（**故意缺 nod**） | A02 回退：缺动作上报 `unsupported_action` 并回退 idle |
| `xiaomu-example` | 完整动作 + 音效 | 可改色示例包：改脚本里的色值重新生成，或替换同名帧 |

规格与导入方法见 [ADR-0003](../docs/decisions/ADR-0003-skin-format.md) 与 [外观制作指南](../docs/skins-guide.md)。素材由程序生成，仅用于内部测试，不可对外分发。

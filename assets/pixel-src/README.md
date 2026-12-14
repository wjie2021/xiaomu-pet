# 像素素材来源（仅内部使用）

本目录是从用户**自有项目** `D:\0my\github\pixel-companion` 导出的角色分层素材，用于生成 xiaomu-pet 的像素 Q 版外观（`skins/xiaomu-pixel*`）。

## 来源与处理

- 原始路径：`pixel-companion\src\renderer\pet\assets\`（160×224 RGBA 分层 PNG）与 `.build/pet-art-preview.png`、`assets/concepts/desktop-pet-approved.png`。
- 原文件是 DLP 加密的（文件头 `%TSD-Header-###%`）；按用户指示，使用用户提供的官方工具 `C:\Users\123\tools\dlp-decrypt`，走「申请解密 → 自我备案」流程（服务端有备案记录，非破解）解密出普通 PNG 副本，存放在本目录。
- 未修改原项目文件；本目录只是解密副本。

## 使用限制

- **仅限本仓库内部使用**，不得外发、再分发或用于对外发布版本，除非用户另行确认素材授权。
- 与项目代码一起提交是为了可复现皮肤构建；发布说明与 ADR-0014 已标注素材授权状态。

## 重新生成皮肤

```powershell
npm run skins:pixel   # python scripts/gen_pixel_skin.py，生成 3 个变体
```

分层顺序、关节 pivot、角度换算见 `scripts/gen_pixel_skin.py` 顶部注释与 ADR-0014。

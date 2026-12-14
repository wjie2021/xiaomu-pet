# ADR-0006 分发与打包基线（V0.1）

状态：接受 · 日期：2026-12-14 · 决策人：技术负责人

## 背景

V0.1 收尾需要「可安装/可运行」的交付物与回退方案（交付计划 T09 / W-11）。当前依赖里已有 Electron 33 运行时（`node_modules/electron/dist`），而 electron-builder / electron-packager 需要额外下载与网络（本机曾因 GitHub 下载受限失败）。

## 决策

1. **目录分发**：`npm run package` 把 Electron 运行时复制到 `release/xiaomu-pet-<version>-win32-x64/`，再把 `dist/`、`skins/`、`assets/` 与一个最小 `package.json` 放进 `resources/app/`；可执行文件重命名为 `xiaomu-pet.exe`。
2. **不引入 electron-builder**：V0.1 内测用目录分发即可；安装器、签名与自动更新放到 V0.4 前评估（交付计划要求 V0.4 前明确签名与更新渠道）。
3. **用户数据位置固定**：`%APPDATA%/xiaomu-pet/`（settings.json、usage.json、credential.bin、logs/），与程序目录分离，删除程序目录不会丢掉设置，反之亦然。
4. **回退 = 保留上一版目录**：每次打包生成带版本号的目录，不覆盖旧版本；回退时运行旧目录的可执行文件，并把 `settings.json` 里新增字段视为可选（`sanitizeSettings` 已兼容）。
5. **构建可复现**：生产构建记录在 `BUILD-INFO.json`（版本、Electron/Node 版本、时间、分发模式、卸载说明）。

## 后果

- 内测包约 268 MB（Electron 运行时占绝大多数），符合邀请制内测预期。
- 未签名会触发 SmartScreen 提示：内测说明里必须写清楚，V0.4 前补签名。
- 目录分发没有自动更新，升级需手动替换目录；用户数据不受影响。
- 卸载 = 删除目录；用户数据需用户在设置里清理或手动删除 `%APPDATA%/xiaomu-pet`，这一条要写进用户指南（V1.0 前补）。

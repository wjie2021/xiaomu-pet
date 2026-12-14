# ADR-0001 技术栈与工程结构

状态：**接受**（2026-12-14 经用户确认：Electron + TypeScript） · 日期：2026-12-14 · 决策人：技术负责人

## 背景

交付计划要求 M0 第 1 周完成平台风险样机：透明窗、单窗口截图与预览、录放音中断；V0.1 要求不依赖模型也能完整演出，并保持「表现层可独立替换」。当前环境：Windows 11 x64、Node 22、git、Python 3.12 + Pillow 可用，未安装 Rust 与 .NET SDK（`dotnet --list-sdks` 为空）。

## 候选方案

| 维度 | Electron 33 + TypeScript | .NET WPF/WinUI 3 | Tauri 2（Rust + WebView2） |
|---|---|---|---|
| 透明窗与置顶 | 原生支持，`transparent` + `alwaysOnTop` | 原生支持，控制力最强 | 支持，需按平台验证 |
| 空白区点击穿透 | `setIgnoreMouseEvents` + alpha 命中检测，有成熟做法 | 直接控制窗口样式，最稳 | 依赖 WebView 与窗口 API，风险中等 |
| 截图 | `desktopCapturer` + `getDisplayMedia`，含窗口/屏幕选择 | Windows.Graphics.Capture，质量最好但代码量最大 | 需 Rust 侧调用系统 API |
| 音频录制/播放 | Web Audio + `getUserMedia`，打断控制灵活 | WASAPI，延迟最低但代码量大 | WebView 音频，等同 Electron 路径但受 WebView2 限制 |
| 2D PNG 序列渲染 | Canvas/CSS，开发最快 | Direct2D 组合，需自建动画管线 | WebView Canvas，同 Electron |
| 待机资源（≤300 MB） | 风险项，多进程基线约 150–250 MB | 最优（约 60–120 MB） | 中等（WebView2 进程） |
| 开发速度（单人） | 最快，单一语言 | 慢，XAML + C#/C++ 双栈 | 中，Rust 学习与工具链成本 |
| 环境准备 | 已有（npm 依赖可安装） | 需安装 .NET SDK | 需安装 Rust 工具链 |
| 与「表现层可替换」契合 | 高（渲染器可换，契约独立） | 高（渲染器可换） | 高 |

## 决策

采用 **Electron 33 + TypeScript**，单包、目录分层（`shared / core / main / preload / renderer`），构建用 esbuild，测试用 Node 内置 test runner（经 tsx 直接跑 TS），边界检查用自研脚本。

理由：

1. 单人开发阶段，速度与可验证性优先；Electron 能把透明窗、截图、音频三条风险路径在一周内做成样机。
2. PRD 要求「宠物表现层独立、可替换」——Electron 的渲染器天然可换（Canvas → WebGL → 换成其他壳），且契约不绑定实现。
3. 环境已经具备，无额外 SDK 安装；`.NET`/Rust 工具链缺失会直接推迟 M0。
4. 内存风险是可测的：W-04 用真实进程实测，若超出 300 MB 再决定是否迁移（退路见下）。

## 后果与约束

- 待机内存是主要风险（R-04）：W-04 必须实测「单只宠物稳定运行 30 分钟」的 CPU 与工作集，并写进风险记录。若超限超过 20%，启动 ADR 迁移评估（Tauri 或 .NET），不硬扛。
- 安装包体积约 80–120 MB，与邀请制内测的预期一致；分发方式留到 V0.4 前定。
- `core/` 必须保持 DOM-free、无 Electron 依赖，保证将来换壳只需要重写 `main/` 与 `renderer/`。
- 截图与音频能力在 Windows 上需要按需申请权限（`getDisplayMedia` / `getUserMedia`），首次使用前必须说明用途（PRD §3）。

## 退路

| 触发条件 | 动作 |
|---|---|
| W-04 实测工作集 > 300 MB 且优化后仍超 20% | 启动 Tauri/.NET 迁移评估，保留 `core/` 与契约不变 |
| 多屏混合 DPI 或点击穿透在 Electron 上不可接受 | 只保证单屏 + 矩形命中区，限制清单明示；同时评估 .NET |
| 截屏能力在目标机器受限 | 降级为区域截图，写限制说明 |

## 未采纳原因

- .NET：资源最优，但需要额外 SDK、开发速度与单人排期不匹配；当作性能退路保留。
- Tauri：包体与内存更优，但需要 Rust 工具链，且透明窗/截图需要更多平台验证，与 M0 一周出结论的目标冲突。

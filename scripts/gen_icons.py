#!/usr/bin/env python3
"""生成应用与托盘图标（从测试皮肤预览图裁切缩放，保证视觉一致）。

产物：
  assets/icons/app.png    256x256
  assets/icons/tray.png   32x32（Windows 托盘用）
  assets/icons/tray@2x.png 64x64

素材来自程序生成的测试皮肤，仅用于开发期；正式图标在 V0.5 前替换。
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "skins" / "xiaomu-test-a" / "preview.png"
OUT = ROOT / "assets" / "icons"


def main() -> None:
    if not SRC.exists():
        raise SystemExit(f"missing source image: {SRC}（先运行 scripts/gen_skins.py）")
    OUT.mkdir(parents=True, exist_ok=True)
    source = Image.open(SRC).convert("RGBA")
    for name, size in (("app.png", 256), ("tray.png", 32), ("tray@2x.png", 64)):
        resized = source.resize((size, size), Image.LANCZOS)
        resized.save(OUT / name, format="PNG")
        print(f"[icons] {OUT / name} {size}x{size}")
    print("[icons] done")


if __name__ == "__main__":
    main()

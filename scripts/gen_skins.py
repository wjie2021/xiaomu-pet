#!/usr/bin/env python3
"""生成两套测试皮肤（W-05）。

产物结构（每个皮肤一个目录）：
    skins/<skinId>/
      manifest.json
      preview.png
      frames/*.png
      sounds/tap.wav

设计目的（见 docs/decisions/ADR-0003-skin-format.md）：
- xiaomu-test-a：动作齐全（idle/listen/think/speak/nod/error）+ 音效，用于 A02 基准；
- xiaomu-test-b：故意缺少 nod，且颜色/轮廓不同，用于验证「缺动作回退 idle + 上报错误」，
  同时证明换外观不改变对话与气泡行为。

素材全部由本脚本生成，无第三方版权；重新生成是幂等的（会先清空目标目录）。
依赖：Pillow（pip install pillow）。如需使用 DSH 内置 Python：
  <dsh-python> scripts/gen_skins.py
"""

from __future__ import annotations

import math
import shutil
import struct
import wave
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SKINS_DIR = ROOT / "skins"
SIZE = 192
FPS = 8

PALETTES = {
    "xiaomu-test-a": {
        "name": "测试外观 A · 圆耳",
        "body": (242, 166, 90, 255),
        "body_dark": (214, 133, 62, 255),
        "belly": (255, 224, 189, 255),
        "ear": (232, 143, 74, 255),
        "eye": (58, 42, 34, 255),
        "mouth": (120, 62, 38, 255),
        "cheek": (247, 120, 96, 110),
    },
    "xiaomu-test-b": {
        "name": "测试外观 B · 尖耳",
        "body": (90, 176, 191, 255),
        "body_dark": (58, 138, 155, 255),
        "belly": (214, 244, 247, 255),
        "ear": (66, 156, 174, 255),
        "eye": (28, 52, 62, 255),
        "mouth": (30, 84, 96, 255),
        "cheek": (232, 140, 168, 110),
    },
    # 给非开发者改色用的示例包：换掉下面 6 个色值重新生成，即得到自己的外观。
    "xiaomu-example": {
        "name": "示例外观 · 可改色",
        "body": (150, 120, 200, 255),
        "body_dark": (116, 88, 164, 255),
        "belly": (240, 232, 252, 255),
        "ear": (132, 104, 184, 255),
        "eye": (34, 28, 46, 255),
        "mouth": (78, 52, 112, 255),
        "cheek": (208, 152, 220, 110),
    },
}


def ellipse(draw: ImageDraw.ImageDraw, box, fill):
    draw.ellipse(box, fill=fill)


def draw_creature(p: dict, *, dy: int = 0, look: tuple[int, int] = (0, 0),
                  ears_up: bool = True, eyes: str = "open", mouth: str = "smile") -> Image.Image:
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    ear_lift = -8 if ears_up else 0
    # 耳朵
    d.polygon([(62, 78 + dy), (52, 30 + dy + ear_lift), (96, 66 + dy)], fill=p["ear"])
    d.polygon([(130, 78 + dy), (140, 30 + dy + ear_lift), (96, 66 + dy)], fill=p["ear"])
    # 身体
    ellipse(d, (48, 56 + dy, 144, 180 + dy), p["body"])
    # 肚皮
    ellipse(d, (76, 112 + dy, 116, 172 + dy), p["belly"])
    # 脚
    ellipse(d, (62, 158 + dy, 92, 180 + dy), p["body_dark"])
    ellipse(d, (100, 158 + dy, 130, 180 + dy), p["body_dark"])
    # 腮红
    ellipse(d, (58, 104 + dy, 78, 118 + dy), p["cheek"])
    ellipse(d, (114, 104 + dy, 134, 118 + dy), p["cheek"])

    ex_l, ey_l = 74 + look[0], 96 + dy + look[1]
    ex_r, ey_r = 104 + look[0], 96 + dy + look[1]

    if eyes == "open":
        for (ex, ey) in ((ex_l, ey_l), (ex_r, ey_r)):
            ellipse(d, (ex, ey, ex + 16, ey + 20), p["eye"])
            ellipse(d, (ex + 4, ey + 4, ex + 8, ey + 9), (255, 255, 255, 235))
    elif eyes == "big":
        for (ex, ey) in ((ex_l, ey_l - 1), (ex_r, ey_r - 1)):
            ellipse(d, (ex - 2, ey - 3, ex + 19, ey + 24), p["eye"])
            ellipse(d, (ex + 4, ey + 4, ex + 9, ey + 10), (255, 255, 255, 240))
    elif eyes == "up":
        for (ex, ey) in ((ex_l, ey_l - 4), (ex_r, ey_r - 4)):
            ellipse(d, (ex, ey, ex + 15, ey + 16), p["eye"])
            ellipse(d, (ex + 4, ey + 1, ex + 8, ey + 5), (255, 255, 255, 235))
    elif eyes == "closed":
        for (ex, ey) in ((ex_l, ey_l + 6), (ex_r, ey_r + 6)):
            d.arc((ex, ey - 6, ex + 17, ey + 8), start=200, end=340, fill=p["eye"], width=3)
    elif eyes == "cross":
        for (ex, ey) in ((ex_l, ey_l), (ex_r, ey_r)):
            d.line((ex + 1, ey + 3, ex + 15, ey + 17), fill=p["eye"], width=3)
            d.line((ex + 15, ey + 3, ex + 1, ey + 17), fill=p["eye"], width=3)

    if mouth == "smile":
        d.arc((84, 120 + dy, 108, 138 + dy), start=20, end=160, fill=p["mouth"], width=3)
    elif mouth == "open":
        ellipse(d, (86, 120 + dy, 106, 138 + dy), p["mouth"])
    elif mouth == "o":
        ellipse(d, (90, 122 + dy, 102, 134 + dy), p["mouth"])
    elif mouth == "flat":
        d.line((86, 130 + dy, 106, 130 + dy), fill=p["mouth"], width=3)

    return img


def frames_for(p: dict, action: str) -> list[Image.Image]:
    if action == "idle":
        return [
            draw_creature(p, dy=0, eyes="open", mouth="smile"),
            draw_creature(p, dy=-2, eyes="open", mouth="smile"),
        ]
    if action == "listen":
        return [
            draw_creature(p, dy=0, eyes="big", mouth="smile", ears_up=True),
            draw_creature(p, dy=-2, eyes="big", mouth="smile", ears_up=True),
        ]
    if action == "think":
        return [
            draw_creature(p, dy=0, eyes="up", mouth="o", look=(0, -2)),
            draw_creature(p, dy=0, eyes="up", mouth="o", look=(-2, -2)),
        ]
    if action == "speak":
        return [
            draw_creature(p, dy=0, eyes="open", mouth="open"),
            draw_creature(p, dy=0, eyes="open", mouth="smile"),
            draw_creature(p, dy=0, eyes="open", mouth="open"),
        ]
    if action == "nod":
        return [
            draw_creature(p, dy=6, eyes="closed", mouth="smile"),
            draw_creature(p, dy=0, eyes="open", mouth="smile"),
        ]
    if action == "error":
        return [draw_creature(p, dy=2, eyes="cross", mouth="flat")]
    if action == "rest":
        return [
            draw_creature(p, dy=6, eyes="closed", mouth="flat", ears_up=False),
            draw_creature(p, dy=8, eyes="closed", mouth="flat", ears_up=False),
        ]
    if action == "stretch":
        return [
            draw_creature(p, dy=-6, eyes="closed", mouth="o", ears_up=True),
            draw_creature(p, dy=-10, eyes="closed", mouth="open", ears_up=True),
            draw_creature(p, dy=0, eyes="open", mouth="smile", ears_up=True),
        ]
    if action == "look":
        return [
            draw_creature(p, dy=0, eyes="big", mouth="smile", look=(-2, 0)),
            draw_creature(p, dy=0, eyes="big", mouth="smile", look=(2, 0)),
        ]
    raise ValueError(f"unknown action: {action}")


def write_wav(path: Path, freq: float = 660.0, duration: float = 0.12) -> None:
    rate = 22050
    count = int(rate * duration)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        samples = bytearray()
        for i in range(count):
            t = i / rate
            env = min(1.0, t / 0.01, (duration - t) / 0.03)
            value = int(12000 * env * math.sin(2 * math.pi * freq * t))
            samples += struct.pack("<h", value)
        wav.writeframes(bytes(samples))


def build_skin(skin_id: str, actions: list[str], *, with_sound: bool) -> None:
    p = PALETTES[skin_id]
    target = SKINS_DIR / skin_id
    if target.exists():
        shutil.rmtree(target)
    (target / "frames").mkdir(parents=True)

    manifest_actions = {}
    for action in actions:
        names = []
        loop = {"idle": "loop", "nod": "once", "error": "hold", "rest": "loop", "look": "hold"}.get(action, "once")
        for index, frame in enumerate(frames_for(p, action), start=1):
            name = f"frames/{action}-{index}.png"
            frame.save(target / name, format="PNG")
            names.append(name)
        manifest_actions[action] = {"frames": names, "loop": loop}

    preview = frames_for(p, "idle")[0]
    preview.save(target / "preview.png", format="PNG")

    # 让 anchor 落在脚底中心，方便宿主按「脚踩着桌面」定位。
    anchor = {"x": SIZE // 2, "y": 176}

    sounds = {}
    if with_sound:
        write_wav(target / "sounds" / "tap.wav")
        sounds = {"tap": {"file": "sounds/tap.wav"}}

    import json

    manifest = {
        "skinVersion": 1,
        "id": skin_id,
        "name": p["name"],
        "author": "小沐项目内部",
        "license": "程序生成的测试素材，仅用于内部测试，不可对外分发",
        "preview": "preview.png",
        "frameSize": {"width": SIZE, "height": SIZE},
        "anchor": anchor,
        "fps": FPS,
        "actions": manifest_actions,
        "sounds": sounds,
    }
    (target / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    total = sum(len(v["frames"]) for v in manifest_actions.values())
    print(f"[skins] {skin_id}: {len(manifest_actions)} actions, {total} frames, sound={bool(sounds)}")


def main() -> None:
    SKINS_DIR.mkdir(exist_ok=True)
    build_skin("xiaomu-test-a", ["idle", "listen", "think", "speak", "nod", "error", "rest", "stretch", "look"], with_sound=True)
    # B 皮肤故意缺少 nod：A02 用它验证「缺动作回退 idle + unsupported_action」。
    build_skin("xiaomu-test-b", ["idle", "listen", "think", "speak"], with_sound=False)
    # 示例包：完整动作，供非开发者改色/参照（SKIN-01）。
    build_skin("xiaomu-example", ["idle", "listen", "think", "speak", "nod", "error", "rest", "stretch", "look"], with_sound=True)
    readme = SKINS_DIR / "README.md"
    readme.write_text(
        "# 测试皮肤\n\n"
        "本目录由 `scripts/gen_skins.py` 生成，**不要手改帧文件**；改脚本后重新生成。\n\n"
        "| 皮肤 | 动作 | 用途 |\n|---|---|---|\n"
        "| `xiaomu-test-a` | idle / listen / think / speak / nod / error + tap 音效 | A02 基准：完整演出与音效 |\n"
        "| `xiaomu-test-b` | idle / listen / think / speak（**故意缺 nod**） | A02 回退：缺动作上报 `unsupported_action` 并回退 idle |\n"
        "| `xiaomu-example` | 完整动作 + 音效 | 可改色示例包：改脚本里的色值重新生成，或替换同名帧 |\n\n"
        "规格与导入方法见 [ADR-0003](../docs/decisions/ADR-0003-skin-format.md) 与 "
        "[外观制作指南](../docs/skins-guide.md)。素材由程序生成，仅用于内部测试，不可对外分发。\n",
        encoding="utf-8",
    )
    print("[skins] done")


if __name__ == "__main__":
    main()

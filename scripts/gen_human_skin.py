#!/usr/bin/env python3
"""生成「小沐·人形」外观包（过渡形象，SKIN-01 / PM 产品反馈）。

为什么是程序生成：
- 参考项目的 PNG 是 DLP 加密文件（文件头 %TSD-Header-###%），无法直接读取；
- 先用同一套皮肤规范生成一个「像人」的可演示形象，等拿到解密后的素材再替换帧即可。

产物：skins/xiaomu-human/{manifest.json,preview.png,frames/*.png}
规格：192×256、锚点脚底中心、9 个动作（idle/listen/think/speak/nod/error/rest/stretch/look）。
依赖：Pillow。
"""

from __future__ import annotations

import json
import math
import shutil
import struct
import wave
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SKINS = ROOT / "skins"
W, H = 192, 256
S = 3  # 超采样，最后缩小得到平滑边缘
FPS = 8

SKIN = (243, 192, 154, 255)
SKIN_SHADOW = (222, 160, 124, 255)
HAIR = (94, 62, 44, 255)
HAIR_LIGHT = (122, 84, 60, 255)
TOP = (86, 122, 180, 255)
TOP_DARK = (66, 98, 152, 255)
BOTTOM = (58, 64, 82, 255)
SHOE = (38, 42, 52, 255)
EYE = (44, 34, 32, 255)
MOUTH = (150, 74, 72, 255)
CHEEK = (232, 148, 148, 120)


def sc(v: float) -> float:
    return v * S


def draw_arm(d: ImageDraw.ImageDraw, shoulder: tuple[float, float], hand: tuple[float, float],
             color, width: float = 10) -> None:
    d.line([(sc(shoulder[0]), sc(shoulder[1])), (sc(hand[0]), sc(hand[1]))], fill=color,
           width=int(sc(width)))
    d.ellipse(
        (sc(hand[0] - width / 2), sc(hand[1] - width / 2),
         sc(hand[0] + width / 2), sc(hand[1] + width / 2)),
        fill=SKIN,
    )


def draw_human(
    *,
    body_dy: int = 0,
    head_dx: int = 0,
    head_dy: int = 0,
    eyes: str = "open",
    mouth: str = "smile",
    left_hand: tuple[float, float] | None = None,
    right_hand: tuple[float, float] | None = None,
    blush: bool = False,
) -> Image.Image:
    img = Image.new("RGBA", (W * S, H * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    dy = body_dy
    hx = head_dx
    hy = head_dy

    # 后发
    d.ellipse((sc(54 + hx), sc(46 + hy), sc(138 + hx), sc(150 + hy)), fill=HAIR)
    # 脖子
    d.rectangle((sc(88 + hx), sc(118 + hy), sc(104 + hx), sc(136 + hy)), fill=SKIN_SHADOW)
    # 腿
    d.rounded_rectangle((sc(80), sc(188 + dy), sc(94), sc(238 + dy)), radius=sc(6), fill=BOTTOM)
    d.rounded_rectangle((sc(98), sc(188 + dy), sc(112), sc(238 + dy)), radius=sc(6), fill=BOTTOM)
    # 鞋
    d.ellipse((sc(76), sc(232 + dy), sc(97), sc(244 + dy)), fill=SHOE)
    d.ellipse((sc(95), sc(232 + dy), sc(116), sc(244 + dy)), fill=SHOE)

    default_left = (58.0, 180.0 + dy)
    default_right = (134.0, 180.0 + dy)

    # 身体（连帽衫）
    d.rounded_rectangle((sc(68), sc(126 + dy), sc(124), sc(194 + dy)), radius=sc(14), fill=TOP)
    # 口袋 + 拉链
    d.rounded_rectangle((sc(84), sc(162 + dy), sc(108), sc(182 + dy)), radius=sc(6), fill=TOP_DARK)
    d.line((sc(96), sc(130 + dy), sc(96), sc(160 + dy)), fill=TOP_DARK, width=int(sc(2)))

    # 手臂画在身体之后，保证袖子与手可见
    draw_arm(d, (72, 136 + dy), left_hand or default_left, TOP_DARK)
    draw_arm(d, (120, 136 + dy), right_hand or default_right, TOP_DARK)

    # 前发 + 头
    d.ellipse((sc(58 + hx), sc(42 + hy), sc(134 + hx), sc(128 + hy)), fill=HAIR)
    d.ellipse((sc(64 + hx), sc(46 + hy), sc(128 + hx), sc(122 + hy)), fill=SKIN)
    # 刘海
    d.pieslice((sc(62 + hx), sc(38 + hy), sc(130 + hx), sc(104 + hy)), 180, 360, fill=HAIR)
    d.polygon(
        [(sc(62 + hx), sc(72 + hy)), (sc(94 + hx), sc(58 + hy)),
         (sc(98 + hx), sc(88 + hy)), (sc(70 + hx), sc(92 + hy))],
        fill=HAIR_LIGHT,
    )
    # 耳朵
    d.ellipse((sc(58 + hx), sc(90 + hy), sc(68 + hx), sc(102 + hy)), fill=SKIN_SHADOW)
    d.ellipse((sc(124 + hx), sc(90 + hy), sc(134 + hx), sc(102 + hy)), fill=SKIN_SHADOW)
    if blush:
        d.ellipse((sc(72 + hx), sc(104 + hy), sc(84 + hx), sc(112 + hy)), fill=CHEEK)
        d.ellipse((sc(108 + hx), sc(104 + hy), sc(120 + hx), sc(112 + hy)), fill=CHEEK)

    # 眼睛
    eye_y = 96 + hy
    if eyes == "closed":
        d.line((sc(80 + hx), sc(eye_y), sc(90 + hx), sc(eye_y)), fill=EYE, width=int(sc(2.5)))
        d.line((sc(102 + hx), sc(eye_y), sc(112 + hx), sc(eye_y)), fill=EYE, width=int(sc(2.5)))
    elif eyes == "up":
        d.ellipse((sc(81 + hx), sc(eye_y - 3), sc(89 + hx), sc(eye_y + 5)), fill=EYE)
        d.ellipse((sc(103 + hx), sc(eye_y - 3), sc(111 + hx), sc(eye_y + 5)), fill=EYE)
        d.ellipse((sc(83 + hx), sc(eye_y - 3), sc(87 + hx), sc(eye_y + 1)), fill=(255, 255, 255, 200))
        d.ellipse((sc(105 + hx), sc(eye_y - 3), sc(109 + hx), sc(eye_y + 1)), fill=(255, 255, 255, 200))
    elif eyes == "sad":
        d.line((sc(80 + hx), sc(eye_y - 2), sc(90 + hx), sc(eye_y + 2)), fill=EYE, width=int(sc(2.5)))
        d.line((sc(102 + hx), sc(eye_y + 2), sc(112 + hx), sc(eye_y - 2)), fill=EYE, width=int(sc(2.5)))
    else:
        d.ellipse((sc(80 + hx), sc(eye_y - 4), sc(90 + hx), sc(eye_y + 4)), fill=EYE)
        d.ellipse((sc(102 + hx), sc(eye_y - 4), sc(112 + hx), sc(eye_y + 4)), fill=EYE)
        d.ellipse((sc(82 + hx), sc(eye_y - 3), sc(86 + hx), sc(eye_y + 1)), fill=(255, 255, 255, 220))
        d.ellipse((sc(104 + hx), sc(eye_y - 3), sc(108 + hx), sc(eye_y + 1)), fill=(255, 255, 255, 220))
    # 眉毛
    d.line((sc(79 + hx), sc(eye_y - 9), sc(91 + hx), sc(eye_y - 10)), fill=HAIR, width=int(sc(2)))
    d.line((sc(101 + hx), sc(eye_y - 10), sc(113 + hx), sc(eye_y - 9)), fill=HAIR, width=int(sc(2)))

    # 嘴
    mouth_y = 114 + hy
    if mouth == "open":
        d.ellipse((sc(89 + hx), sc(mouth_y - 2), sc(103 + hx), sc(mouth_y + 8)), fill=MOUTH)
        d.ellipse((sc(92 + hx), sc(mouth_y + 2), sc(100 + hx), sc(mouth_y + 6)), fill=(240, 170, 160, 255))
    elif mouth == "flat":
        d.line((sc(88 + hx), sc(mouth_y + 2), sc(104 + hx), sc(mouth_y + 2)), fill=MOUTH, width=int(sc(2)))
    else:
        d.arc((sc(86 + hx), sc(mouth_y - 6), sc(106 + hx), sc(mouth_y + 8)), 20, 160, fill=MOUTH,
              width=int(sc(2.5)))

    return img.resize((W, H), Image.LANCZOS)


def frames_for(action: str) -> list[Image.Image]:
    if action == "idle":
        return [
            draw_human(body_dy=0, blush=True),
            draw_human(body_dy=-1, eyes="closed"),
        ]
    if action == "listen":
        return [
            draw_human(head_dx=-3, eyes="open", mouth="smile"),
            draw_human(head_dx=3, eyes="open", mouth="smile", blush=True),
        ]
    if action == "think":
        return [
            draw_human(eyes="up", mouth="flat", right_hand=(78.0, 112.0)),
            draw_human(eyes="up", mouth="flat", right_hand=(76.0, 108.0), head_dx=-2),
        ]
    if action == "speak":
        return [
            draw_human(mouth="open", right_hand=(140.0, 152.0)),
            draw_human(mouth="smile", right_hand=(132.0, 168.0)),
            draw_human(mouth="open", right_hand=(142.0, 158.0), blush=True),
        ]
    if action == "nod":
        return [
            draw_human(head_dy=5, eyes="closed", mouth="smile"),
            draw_human(head_dy=0, eyes="open", mouth="smile"),
        ]
    if action == "error":
        return [draw_human(eyes="sad", mouth="flat", head_dx=-2)]
    if action == "rest":
        return [
            draw_human(body_dy=3, head_dy=7, eyes="closed", mouth="flat"),
            draw_human(body_dy=4, head_dy=9, eyes="closed", mouth="flat"),
        ]
    if action == "stretch":
        return [
            draw_human(body_dy=-3, left_hand=(52.0, 84.0), right_hand=(140.0, 84.0), eyes="closed", mouth="open"),
            draw_human(body_dy=-5, left_hand=(46.0, 70.0), right_hand=(146.0, 70.0), eyes="closed", mouth="open"),
            draw_human(body_dy=0, left_hand=(58.0, 180.0), right_hand=(134.0, 180.0), eyes="open", mouth="smile", blush=True),
        ]
    if action == "look":
        return [
            draw_human(head_dx=-4, eyes="open", blush=True),
            draw_human(head_dx=4, eyes="open", blush=True),
        ]
    raise ValueError(f"unknown action: {action}")


def write_wav(path: Path, freq: float = 520.0, duration: float = 0.1) -> None:
    rate = 22050
    count = int(rate * duration)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        frames = bytearray()
        for i in range(count):
            t = i / rate
            env = min(1.0, t / 0.01, (duration - t) / 0.03)
            frames += struct.pack("<h", int(9000 * env * math.sin(2 * math.pi * freq * t)))
        wav.writeframes(bytes(frames))


ACTIONS = ["idle", "listen", "think", "speak", "nod", "error", "rest", "stretch", "look"]
LOOPS = {"idle": "loop", "rest": "loop", "nod": "once", "error": "hold", "look": "hold"}


def main() -> None:
    target = SKINS / "xiaomu-human"
    if target.exists():
        shutil.rmtree(target)
    (target / "frames").mkdir(parents=True)
    manifest_actions = {}
    for action in ACTIONS:
        names = []
        for index, frame in enumerate(frames_for(action), start=1):
            name = f"frames/{action}-{index}.png"
            frame.save(target / name, format="PNG")
            names.append(name)
        manifest_actions[action] = {"frames": names, "loop": LOOPS.get(action, "once")}

    preview = frames_for("idle")[0]
    preview.save(target / "preview.png", format="PNG")
    write_wav(target / "sounds/tap.wav")

    manifest = {
        "skinVersion": 1,
        "id": "xiaomu-human",
        "name": "小沐·人形（过渡版）",
        "author": "小沐团队（程序生成）",
        "license": "内部测试素材；正式角色素材待替换",
        "preview": "preview.png",
        "frameSize": {"width": W, "height": H},
        "anchor": {"x": W // 2, "y": 240},
        "fps": FPS,
        "actions": manifest_actions,
        "sounds": {"tap": {"file": "sounds/tap.wav"}},
    }
    (target / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    total = sum(len(value["frames"]) for value in manifest_actions.values())
    print(f"[human-skin] {len(manifest_actions)} actions, {total} frames -> {target}")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""生成「像素 Q 版」桌面宠物皮肤包（3 套，SKIN-01 / ADR-0003 / W-37）。

素材来自用户自有项目 pixel-companion（已授权解密），目录 `assets/pixel-src/`：
160×224 RGBA 像素画分层 PNG。本脚本只做「按关节旋转 + 位移 + alpha 合成」，
不在运行时重着色，直接用原图。

分层对齐与原项目渲染代码一致：
    画布 160×224；绘制顺序 = 左腿、右腿、躯干、左臂、右臂、脸(head*)、头发(hair-*)
    关节 pivot：左腿(70,149)、右腿(90,149)、躯干(80,126)、
                左臂(61,113)、右臂(99,113)、头/发(80,105)
    旋转：Pillow Image.rotate(原项目角度取反, center=pivot, NEAREST, fillcolor 透明) 后 alpha 合成
    垂直位移 dy：直接平移（脸+发一起下移实现 headDrop）
    角度符号沿用原项目：左臂正角度抬起（wave +112°），右臂镜像用负角度（-112° 抬起）；
                头正负为左右歪头；nod 用垂直 headDrop。

产出：
    skins/<id>/{manifest.json, preview.png, frames/*.png, sounds/tap.wav}
    docs/evidence/pixel-skin-2026-12-14/pet-pixel.png（idle 第 1 帧 ×2，便于产品看效果）

用法：
    python scripts/gen_pixel_skin.py                    # 生成 3 套 + 证据图
    python scripts/gen_pixel_skin.py --skin xiaomu-pixel
    python scripts/gen_pixel_skin.py --skip-evidence

依赖：Pillow。
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "assets" / "pixel-src"
SKINS_DIR = ROOT / "skins"
TAP_SRC = SKINS_DIR / "xiaomu-human" / "sounds" / "tap.wav"
EVIDENCE_DIR = ROOT / "docs" / "evidence" / "pixel-skin-2026-12-14"

W, H = 160, 224
FPS = 8
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
TRANSPARENT = (0, 0, 0, 0)

# 关节 pivot（沿用原项目渲染代码）。
PIVOT_LEG_LEFT = (70, 149)
PIVOT_LEG_RIGHT = (90, 149)
PIVOT_TORSO = (80, 126)
PIVOT_ARM_LEFT = (61, 113)
PIVOT_ARM_RIGHT = (99, 113)
PIVOT_HEAD = (80, 105)


# ---------------------------------------------------------------------------
# 皮肤定义（参数化：换头发 / 上衣 / 下装即可派生新外观）
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SkinSpec:
    id: str
    name: str
    hair: str
    top: str
    bottom: str
    # 可选：给脸部按 mask 重新着色，让脸和手/腿肤色一致（变体素材自带更深的皮肤色）。
    skin_tint: str | None = None


SKIN_SPECS: tuple[SkinSpec, ...] = (
    SkinSpec("xiaomu-pixel", "小沐·像素 Q 版", "hair-tousled", "jacket", "trousers"),
    SkinSpec("xiaomu-pixel-bob", "小沐·像素 Q 版·短发", "hair-bob", "sweatshirt", "shorts", skin_tint="#d99053"),
    SkinSpec("xiaomu-pixel-wavy", "小沐·像素 Q 版·卷发", "hair-wavy", "sweater", "trousers", skin_tint="#945225"),
)

AUTHOR = "小沐团队（基于用户自有素材）"
LICENSE = "用户自有素材（已授权使用，可随项目分发）"

FACES = {
    "open": "head.png",
    "blink": "head-blink.png",
    "talk": "head-talk.png",
}

# 原项目角度符号：正角度 = 抬起（左臂 wave +112°、右臂镜像 -112°），
# 头正负 = 左右歪头。原项目渲染代码里这个符号与 Pillow `rotate` 的正方向相反：
# 实测同一素材直接 `rotate(+112°)` 会把左臂折向胸前，`rotate(-112°)` 才是举手。
# 因此对外 Pose 数值严格沿用原项目符号，送进 Pillow 前统一取反（见 ACTION_FRAMES）。
# 若后续拿到原项目渲染器源码确认符号，只需改这一个常量。
ORIGINAL_ANGLE_TO_PILLOW = -1


# ---------------------------------------------------------------------------
# 素材加载 / 解密等待
# ---------------------------------------------------------------------------


def png_magic_ok(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            return handle.read(8) == PNG_MAGIC
    except OSError:
        return False


def missing_parts(spec: SkinSpec) -> list[str]:
    """返回该皮肤仍不可用（缺文件或仍是 DLP 密文）的素材名。"""
    needed = [FACES["open"], FACES["blink"], FACES["talk"], f"{spec.hair}.png"]
    needed += [f"{spec.top}-torso.png", f"{spec.top}-arm-left.png", f"{spec.top}-arm-right.png"]
    needed += [f"{spec.bottom}-leg-left.png", f"{spec.bottom}-leg-right.png"]
    missing = []
    for name in needed:
        path = SRC_DIR / name
        if not path.exists() or not png_magic_ok(path):
            missing.append(name)
    return missing


class PartCache:
    """按文件名缓存已解码的分层，校验尺寸与模式。"""

    def __init__(self) -> None:
        self._cache: dict[str, Image.Image] = {}

    def get(self, name: str) -> Image.Image:
        image = self._cache.get(name)
        if image is None:
            path = SRC_DIR / name
            if not path.exists():
                raise FileNotFoundError(f"缺少素材：{path}")
            image = Image.open(path).convert("RGBA")
            if image.size != (W, H):
                raise ValueError(f"素材尺寸不是 {W}×{H}：{path} -> {image.size}")
            self._cache[name] = image
        return image


def hex_rgb(value: str) -> tuple[int, int, int, int]:
    text = value.lstrip("#")
    return (int(text[0:2], 16), int(text[2:4], 16), int(text[4:6], 16), 255)


def tint_skin(image: Image.Image, mask_path: Path, color: str) -> Image.Image:
    """按 mask 的皮肤区域(R=100)把像素替换成目标肤色；mask 缺失时原样返回。"""
    if not mask_path.exists() or not png_magic_ok(mask_path):
        return image
    mask = Image.open(mask_path).convert("RGBA")
    if mask.size != image.size:
        return image
    target = hex_rgb(color)
    pixels = image.load()
    mask_pixels = mask.load()
    for y in range(image.height):
        for x in range(image.width):
            if mask_pixels[x, y][0] == 100 and mask_pixels[x, y][3] > 0 and pixels[x, y][3] > 0:
                pixels[x, y] = target
    return image


@dataclass
class Parts:
    legs_left: Image.Image
    legs_right: Image.Image
    torso: Image.Image
    arm_left: Image.Image
    arm_right: Image.Image
    faces: dict[str, Image.Image] = field(default_factory=dict)
    hair: Image.Image | None = None

    @classmethod
    def load(cls, spec: SkinSpec, cache: PartCache) -> "Parts":
        faces = {key: cache.get(file) for key, file in FACES.items()}
        if spec.skin_tint:
            faces = {
                key: tint_skin(image, SRC_DIR / f"{file[:-4]}-mask.png", spec.skin_tint)
                if (SRC_DIR / f"{file[:-4]}-mask.png").exists()
                else image
                for key, (image, file) in zip(faces.keys(), zip(faces.values(), FACES.values()))
            }
        return cls(
            legs_left=cache.get(f"{spec.bottom}-leg-left.png"),
            legs_right=cache.get(f"{spec.bottom}-leg-right.png"),
            torso=cache.get(f"{spec.top}-torso.png"),
            arm_left=cache.get(f"{spec.top}-arm-left.png"),
            arm_right=cache.get(f"{spec.top}-arm-right.png"),
            faces=faces,
            hair=cache.get(f"{spec.hair}.png"),
        )


# ---------------------------------------------------------------------------
# 合成
# ---------------------------------------------------------------------------


def rotated(layer: Image.Image, angle: float, pivot: tuple[int, int]) -> Image.Image:
    """绕关节旋转（NEAREST + 透明填充，保持像素风不糊）。

    `angle` 是原项目符号（正 = 抬起）；送进 Pillow 前按 ORIGINAL_ANGLE_TO_PILLOW 换算。
    """
    if not angle:
        return layer
    return layer.rotate(
        ORIGINAL_ANGLE_TO_PILLOW * angle,
        center=pivot,
        resample=Image.NEAREST,
        fillcolor=TRANSPARENT,
    )


def shifted(layer: Image.Image, dx: int, dy: int) -> Image.Image:
    """整数像素平移（越界部分裁掉，不循环）。"""
    if dx == 0 and dy == 0:
        return layer
    return layer.transform(
        layer.size,
        Image.AFFINE,
        (1, 0, -dx, 0, 1, -dy),
        resample=Image.NEAREST,
        fillcolor=TRANSPARENT,
    )


def place(
    canvas: Image.Image,
    layer: Image.Image,
    *,
    angle: float = 0.0,
    pivot: tuple[int, int] | None = None,
    dx: int = 0,
    dy: int = 0,
) -> None:
    image = rotated(layer, angle, pivot) if angle and pivot else layer
    image = shifted(image, dx, dy)
    canvas.alpha_composite(image)


@dataclass
class Pose:
    face: str = "open"
    head_angle: float = 0.0
    head_drop: int = 0
    torso_dy: int = 0
    arm_left: float = 0.0
    arm_right: float = 0.0
    leg_left: float = 0.0
    leg_right: float = 0.0


def render(parts: Parts, pose: Pose) -> Image.Image:
    canvas = Image.new("RGBA", (W, H), TRANSPARENT)
    # 绘制顺序：左腿、右腿、躯干、左臂、右臂、脸、头发（像素画前后关系）。
    place(canvas, parts.legs_left, angle=pose.leg_left, pivot=PIVOT_LEG_LEFT)
    place(canvas, parts.legs_right, angle=pose.leg_right, pivot=PIVOT_LEG_RIGHT)
    place(canvas, parts.torso, angle=0.0, pivot=PIVOT_TORSO, dy=pose.torso_dy)
    place(canvas, parts.arm_left, angle=pose.arm_left, pivot=PIVOT_ARM_LEFT)
    place(canvas, parts.arm_right, angle=pose.arm_right, pivot=PIVOT_ARM_RIGHT)
    face = parts.faces.get(pose.face)
    if face is None:
        raise ValueError(f"未知表情：{pose.face}")
    # headDrop 让脸和头发一起垂直下移，头歪时头发跟随同一 pivot。
    place(canvas, face, angle=pose.head_angle, pivot=PIVOT_HEAD, dy=pose.head_drop)
    if parts.hair is not None:
        place(canvas, parts.hair, angle=pose.head_angle, pivot=PIVOT_HEAD, dy=pose.head_drop)
    return canvas


# 动作帧设计：2–3 帧，帧间位移小，像素风。
# loop 规则：idle/rest = loop；error/look = hold；其余 = once。
ACTION_FRAMES: dict[str, list[Pose]] = {
    # 平静呼吸：躯干+头+发 0 / -1，第 2 帧眨眼。
    "idle": [
        Pose(face="open", torso_dy=0, head_drop=0),
        Pose(face="blink", torso_dy=-1, head_drop=-1),
    ],
    # 侧耳倾听：头左右 ±6°，睁眼。
    "listen": [
        Pose(face="open", head_angle=-6),
        Pose(face="open", head_angle=6),
    ],
    # 思考：右臂 -13°（手托下巴方向），头 0、中性。
    "think": [
        Pose(face="open", arm_right=-13),
        Pose(face="open", arm_right=-13, head_drop=1),
    ],
    # 说话：嘴动（head-talk），左臂 ±8°。
    "speak": [
        Pose(face="talk", arm_left=8),
        Pose(face="talk", arm_left=-8),
        Pose(face="talk", arm_left=8),
    ],
    # 点头：headDrop 0→5，第 1 帧眨眼，最后回正。
    "nod": [
        Pose(face="blink", head_drop=0),
        Pose(face="open", head_drop=5),
        Pose(face="open", head_drop=0),
    ],
    # 出错：眨眼 + headDrop 3 + 歪头 -4°，hold。
    "error": [
        Pose(face="blink", head_angle=-4, head_drop=2),
        Pose(face="blink", head_angle=-4, head_drop=3),
    ],
    # 趴下休息：headDrop 7→9 + 眨眼 + 躯干 dy 2，loop。
    "rest": [
        Pose(face="blink", head_drop=7, torso_dy=2),
        Pose(face="blink", head_drop=9, torso_dy=2),
    ],
    # 伸懒腰：双臂上举（左 +112° / 右 -112°），中间帧更大，最后一帧回正。
    "stretch": [
        Pose(face="open", arm_left=112, arm_right=-112),
        Pose(face="open", arm_left=124, arm_right=-124, torso_dy=-1),
        Pose(face="open", arm_left=0, arm_right=0),
    ],
    # 看过来：头 ±10°，hold。
    "look": [
        Pose(face="open", head_angle=-10),
        Pose(face="open", head_angle=10),
    ],
}

ACTION_ORDER = ["idle", "listen", "think", "speak", "nod", "error", "rest", "stretch", "look"]

LOOPS = {
    "idle": "loop",
    "rest": "loop",
    "listen": "once",
    "think": "once",
    "speak": "once",
    "nod": "once",
    "error": "hold",
    "stretch": "once",
    "look": "hold",
}


# ---------------------------------------------------------------------------
# 输出
# ---------------------------------------------------------------------------


def write_manifest(spec: SkinSpec, action_entries: dict[str, dict[str, object]], target: Path) -> None:
    manifest = {
        "skinVersion": 1,
        "id": spec.id,
        "name": spec.name,
        "author": AUTHOR,
        "license": LICENSE,
        "preview": "preview.png",
        "frameSize": {"width": W, "height": H},
        "anchor": {"x": 80, "y": 218},
        "fps": FPS,
        "actions": action_entries,
        "sounds": {"tap": {"file": "sounds/tap.wav"}},
    }
    (target / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def build_skin(spec: SkinSpec, cache: PartCache) -> tuple[bool, str]:
    missing = missing_parts(spec)
    if missing:
        return False, f"{spec.id}: 素材不可用（{', '.join(missing)}）"
    if not TAP_SRC.exists():
        return False, f"{spec.id}: 缺少音效源 {TAP_SRC}"

    target = SKINS_DIR / spec.id
    # 只覆盖本脚本产出的 3 个目录，和 gen_human_skin.py 一致，保持可复现。
    if target.exists():
        shutil.rmtree(target)
    (target / "frames").mkdir(parents=True)

    parts = Parts.load(spec, cache)
    action_entries: dict[str, dict[str, object]] = {}
    total = 0
    for action in ACTION_ORDER:
        frames = ACTION_FRAMES[action]
        names: list[str] = []
        for index, pose in enumerate(frames, start=1):
            rel = f"frames/{action}-{index}.png"
            render(parts, pose).save(target / rel, format="PNG")
            names.append(rel)
            total += 1
        action_entries[action] = {"frames": names, "loop": LOOPS[action]}

    # preview 用 idle 第 1 帧，和既有皮肤约定一致。
    render(parts, ACTION_FRAMES["idle"][0]).save(target / "preview.png", format="PNG")

    (target / "sounds").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(TAP_SRC, target / "sounds" / "tap.wav")

    write_manifest(spec, action_entries, target)
    frames_desc = " / ".join(f"{action}×{len(ACTION_FRAMES[action])}" for action in ACTION_ORDER)
    return True, f"{spec.id}: 9 动作 {total} 帧 -> skins/{spec.id}  [{frames_desc}]"


def write_evidence(cache: PartCache) -> Path:
    """idle 第 1 帧放大 2 倍落盘，供产品看效果。"""
    spec = SKIN_SPECS[0]
    parts = Parts.load(spec, cache)
    frame = render(parts, ACTION_FRAMES["idle"][0])
    big = frame.resize((W * 2, H * 2), Image.NEAREST)
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    out = EVIDENCE_DIR / "pet-pixel.png"
    big.save(out, format="PNG")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成「像素 Q 版」皮肤包")
    parser.add_argument(
        "--skin",
        action="append",
        default=None,
        help="只生成指定皮肤（可重复；缺省生成全部 3 套）",
    )
    parser.add_argument("--skip-evidence", action="store_true", help="不生成 docs/evidence 证据图")
    args = parser.parse_args(argv)

    selected = SKIN_SPECS
    if args.skin:
        wanted = {item.strip() for item in ",".join(args.skin).split(",") if item.strip()}
        selected = tuple(spec for spec in SKIN_SPECS if spec.id in wanted)
        unknown = wanted - {spec.id for spec in SKIN_SPECS}
        if unknown:
            print(f"[pixel-skin] 未知皮肤：{', '.join(sorted(unknown))}", file=sys.stderr)
            return 2

    cache = PartCache()
    failures = 0
    produced: list[SkinSpec] = []
    for spec in selected:
        ok, message = build_skin(spec, cache)
        if ok:
            produced.append(spec)
            print(f"[pixel-skin] {message}")
        else:
            failures += 1
            print(f"[pixel-skin] SKIP {message}", file=sys.stderr)

    if not args.skip_evidence and any(spec.id == SKIN_SPECS[0].id for spec in produced):
        out = write_evidence(cache)
        print(f"[pixel-skin] 证据图 {out.relative_to(ROOT)}（idle 第 1 帧 ×2）")

    if failures:
        print(f"[pixel-skin] 有 {failures} 套皮肤未生成（素材未解密或缺失）", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

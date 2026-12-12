"""
JsonCut x JsonSound Commercial Motion Design Engine v4
Apple Keynote / Linear / Anthropic / Screen Studio Grade Choreography
- Masked kinetic typography (clip-mask reveals, per-clause stagger, tracking animation, highlight pill wipes)
- Screen Studio dynamic follow-cam (smooth macro zoom & focus tracking on 100% REAL UI + REAL 窗台.mp4 footage)
- Live diagonal Before/After filter curtain wipe on real footage
- Floating glassmorphic Z-space telemetry callouts & bezier leader lines
- Seamless match-cut transitions & whip-blur momentum across all 8 scenes (24.375s @ 128 BPM Samba)
- Multi-core parallel scene rendering via ProcessPoolExecutor
"""
import math
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

W, H, FPS = 1920, 1080, 30
BPM = 128.0
BEAT = 60.0 / BPM          # 0.46875s
BAR = BEAT * 4.0           # 1.875s

ROOT = Path(r"C:\Users\39173\Desktop\jsoncut")
PROJ_DIR = ROOT / "projects" / "JsonTwins_Launch"
OUT_DIR = PROJ_DIR / "media" / "v4"
OUT_DIR.mkdir(parents=True, exist_ok=True)
CAP_DIR = PROJ_DIR / "captures"

FFMPEG = str(ROOT / "node_modules" / "@ffmpeg-installer" / "win32-x64" / "ffmpeg.exe")
ICON_CUT_PATH = ROOT / "public" / "icon.png"
ICON_SOUND_PATH = Path(r"C:\Users\39173\Desktop\JsonSound\程序\JsonSound.ico")

BG_LIGHT = (247, 249, 252)
WHITE = (255, 255, 255)
INK = (15, 23, 42)
INK2 = (71, 85, 105)
MUTED = (148, 163, 184)
LINE = (224, 231, 240)
BLUE = (37, 99, 235)
BLUE_BRIGHT = (59, 130, 246)
RED = (239, 68, 68)
GREEN = (16, 185, 129)
AMBER = (245, 158, 11)
DARK_BG = (9, 13, 24)
DARK_GLASS = (16, 23, 40)


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(f"C:/Windows/Fonts/{name}", size)


F_CN_HERO = font("msyhbd.ttc", 94)
F_CN_XL = font("msyhbd.ttc", 78)
F_CN_LG = font("msyhbd.ttc", 56)
F_CN_MD = font("msyhbd.ttc", 38)
F_CN_SM = font("msyh.ttc", 28)
F_CN_XS = font("msyh.ttc", 22)
F_EN_GHOST = font("bahnschrift.ttf", 290)
F_EN_HERO = font("bahnschrift.ttf", 132)
F_EN_LG = font("bahnschrift.ttf", 68)
F_EN_MD = font("bahnschrift.ttf", 36)
F_EN_SM = font("segoeui.ttf", 26)
F_EYE = font("bahnschrift.ttf", 22)
F_MONO = font("consola.ttf", 24)
F_MONO_B = font("consolab.ttf", 25)
F_MONO_SM = font("consola.ttf", 20)
F_MONO_LG = font("consolab.ttf", 40)


# ---------------- EASING & MOTION CURVES (APPLE / LINEAR CUBIC BEZIER) ----------------
def clamp01(x: float) -> float:
    return 0.0 if x < 0.0 else 1.0 if x > 1.0 else x


def ease_out_quint(t: float) -> float:
    t = clamp01(t)
    return 1.0 - pow(1.0 - t, 5.0)


def ease_out_expo(t: float) -> float:
    t = clamp01(t)
    return 1.0 if t >= 1.0 else 1.0 - pow(2.0, -10.0 * t)


def ease_in_expo(t: float) -> float:
    t = clamp01(t)
    return 0.0 if t <= 0.0 else pow(2.0, 10.0 * (t - 1.0))


def ease_in_out_quint(t: float) -> float:
    t = clamp01(t)
    return 16 * t**5 if t < 0.5 else 1.0 - pow(-2.0 * t + 2.0, 5.0) / 2.0


def ease_in_out_cubic(t: float) -> float:
    t = clamp01(t)
    return 4 * t**3 if t < 0.5 else 1.0 - pow(-2.0 * t + 2.0, 3.0) / 2.0


def ease_spring(t: float, stiffness: float = 1.35) -> float:
    """Crisp Apple-like spring overshoot."""
    t = clamp01(t)
    tm = t - 1.0
    return 1.0 + (stiffness + 1.0) * (tm ** 3) + stiffness * (tm ** 2)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def blend_rgb(c1, c2, alpha: float):
    a = clamp01(alpha)
    return tuple(int(c1[i] * (1.0 - a) + c2[i] * a) for i in range(3))


# ---------------- 3D PERSPECTIVE + SPECULAR GLASS ENGINE ----------------
def project_3d(pts_3d: np.ndarray, yaw: float, pitch: float, roll: float = 0.0,
               cam_z: float = 1650.0, focal: float = 1550.0,
               cx: float = W / 2, cy: float = H / 2) -> np.ndarray:
    cyw, syw = math.cos(yaw), math.sin(yaw)
    cp, sp = math.cos(pitch), math.sin(pitch)
    cr, sr = math.cos(roll), math.sin(roll)
    ry = np.array([[cyw, 0, syw], [0, 1, 0], [-syw, 0, cyw]], dtype=np.float64)
    rx = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]], dtype=np.float64)
    rz = np.array([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]], dtype=np.float64)
    p = pts_3d @ (rz @ rx @ ry).T
    z = np.maximum(120.0, cam_z - p[:, 2])
    return np.stack([cx + (p[:, 0] * focal) / z, cy + (p[:, 1] * focal) / z], axis=-1)


def solve_perspective_coeffs(src_quad, dst_quad):
    matrix = []
    for (sx, sy), (dx, dy) in zip(src_quad, dst_quad):
        matrix.append([dx, dy, 1, 0, 0, 0, -sx * dx, -sx * dy])
        matrix.append([0, 0, 0, dx, dy, 1, -sy * dx, -sy * dy])
    a = np.asarray(matrix, dtype=np.float64)
    b = np.asarray([c for pt in src_quad for c in pt], dtype=np.float64)
    return np.linalg.solve(a, b).tolist()


def composite_3d_plane(
    canvas: Image.Image,
    plane_rgba: Image.Image,
    center_3d: tuple[float, float, float],
    plane_w: float,
    plane_h: float,
    yaw: float,
    pitch: float,
    roll: float = 0.0,
    opacity: float = 1.0,
    shadow_offset_z: float = -75.0,
    shadow_alpha: float = 0.17,
    cx: float = W / 2,
    cy: float = H / 2,
    cam_z: float = 1650.0,
):
    if opacity <= 0.01:
        return None
    pw, ph = plane_w / 2.0, plane_h / 2.0
    local = np.array([[-pw, -ph, 0.0], [pw, -ph, 0.0], [pw, ph, 0.0], [-pw, ph, 0.0]], dtype=np.float64)
    world = local + np.array(center_3d, dtype=np.float64)
    dst_pts = project_3d(world, yaw, pitch, roll, cam_z=cam_z, cx=cx, cy=cy)

    if shadow_alpha > 0.005:
        sh_world = world + np.array([0.0, 26.0, shadow_offset_z])
        sh_pts = project_3d(sh_world, yaw, pitch, roll, cam_z=cam_z, cx=cx, cy=cy)
        xs, ys = sh_pts[:, 0], sh_pts[:, 1]
        pad = 38
        bx0, by0 = max(0, int(math.floor(xs.min())) - pad), max(0, int(math.floor(ys.min())) - pad)
        bx1, by1 = min(W, int(math.ceil(xs.max())) + pad), min(H, int(math.ceil(ys.max())) + pad)
        if bx1 > bx0 and by1 > by0:
            sh = Image.new("RGBA", (bx1 - bx0, by1 - by0), (0, 0, 0, 0))
            ImageDraw.Draw(sh).polygon(
                [(float(px - bx0), float(py - by0)) for px, py in sh_pts],
                fill=(15, 23, 42, int(255 * shadow_alpha * opacity)),
            )
            sh = sh.filter(ImageFilter.GaussianBlur(20))
            canvas.paste(sh, (bx0, by0), sh)

    xs, ys = dst_pts[:, 0], dst_pts[:, 1]
    bx0, by0 = max(0, int(math.floor(xs.min())) - 2), max(0, int(math.floor(ys.min())) - 2)
    bx1, by1 = min(W, int(math.ceil(xs.max())) + 2), min(H, int(math.ceil(ys.max())) + 2)
    if bx1 <= bx0 or by1 <= by0:
        return dst_pts

    local_dst = [(float(px - bx0), float(py - by0)) for px, py in dst_pts]
    iw, ih = plane_rgba.size
    src_quad = [(0.0, 0.0), (float(iw), 0.0), (float(iw), float(ih)), (0.0, float(ih))]
    coeffs = solve_perspective_coeffs(src_quad, local_dst)
    warped = plane_rgba.transform((bx1 - bx0, by1 - by0), Image.Transform.PERSPECTIVE, coeffs, Image.Resampling.BICUBIC)
    if opacity < 0.99:
        r, g, b, a = warped.split()
        a = a.point(lambda p: int(p * opacity))
        warped = Image.merge("RGBA", (r, g, b, a))
    canvas.paste(warped, (bx0, by0), warped)
    return dst_pts


# ---------------- AMBIENT ARCHITECTURAL BACKGROUND & MOTION DESIGN PRIMITIVES ----------------
_BG_CACHE: dict[str, Image.Image] = {}


def get_light_bg() -> Image.Image:
    if "light" not in _BG_CACHE:
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
        nx, ny = xx / W, yy / H
        r = np.full((H, W), 247.5, dtype=np.float32)
        g = np.full((H, W), 249.0, dtype=np.float32)
        b = np.full((H, W), 252.0, dtype=np.float32)
        d1 = np.exp(-((nx - 0.18) ** 2 / 0.16 + (ny - 0.12) ** 2 / 0.18))
        r -= d1 * 8.5; g -= d1 * 2.5; b += d1 * 4.5
        d2 = np.exp(-((nx - 0.84) ** 2 / 0.18 + (ny - 0.86) ** 2 / 0.18))
        r += d2 * 3.5; g += d2 * 1.0; b -= d2 * 3.0
        arr = np.stack([np.clip(r, 0, 255), np.clip(g, 0, 255), np.clip(b, 0, 255)], axis=-1).astype(np.uint8)
        im = Image.fromarray(arr, "RGB")
        _BG_CACHE["light"] = im
    return _BG_CACHE["light"].copy()


def draw_kinetic_backdrop(im: Image.Image, t: float, drift_x: float = 0.0, beat_pulse: float = 0.0):
    """Living subtle architectural drafting grid + drifting editorial hairlines + beat rings."""
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    ox = int((t * 18.0 + drift_x) % 72)
    # Subtle micro crosshairs on drifting architectural grid
    for gx in range(ox, W, 72):
        for gy in range(54, H, 72):
            d.point((gx, gy), fill=(186, 198, 214, 130))
    # Subtle drifting horizontal architectural guide hairlines
    ly1 = int(128 + math.sin(t * 0.9) * 6)
    ly2 = int(H - 92 - math.sin(t * 0.9) * 6)
    d.line((64, ly1, W - 64, ly1), fill=(203, 213, 225, 78), width=1)
    d.line((64, ly2, W - 64, ly2), fill=(203, 213, 225, 78), width=1)
    # Expanding soft cobalt pulse ring on beat hits
    if beat_pulse > 0.01:
        rr = int(140 + (1.0 - beat_pulse) * 620)
        ra = int(65 * beat_pulse)
        d.ellipse((W // 2 - rr, H // 2 - rr, W // 2 + rr, H // 2 + rr), outline=(37, 99, 235, ra), width=2)
    im.paste(ov, (0, 0), ov)


def draw_centered_text(draw: ImageDraw.ImageDraw, cx: float, y: float, text: str, fnt, fill):
    bb = draw.textbbox((0, 0), text, font=fnt)
    draw.text((cx - (bb[2] - bb[0]) / 2, y), text, font=fnt, fill=fill)


def draw_masked_line(canvas: Image.Image, cx: float, y: float, text: str, fnt, fill, prog: float,
                     slide_px: float = 68.0, highlight_pill=None):
    """APPLE KEYNOTE MASKED REVEAL: text rises cleanly out of an invisible horizontal clip mask."""
    p = ease_out_quint(prog)
    if p <= 0.005:
        return
    tmp_d = ImageDraw.Draw(canvas)
    bb = tmp_d.textbbox((0, 0), text, font=fnt)
    tw, th = bb[2] - bb[0] + 24, bb[3] - bb[1] + 28
    pad_x = 32 if highlight_pill else 8
    mw, mh = int(tw + pad_x * 2), int(th + 18)
    mask_im = Image.new("RGBA", (mw, mh), (0, 0, 0, 0))
    md = ImageDraw.Draw(mask_im)
    dy = lerp(slide_px, 0.0, p)
    if highlight_pill:
        # Animated left-to-right pill wipe behind text!
        wp = ease_out_expo(clamp01((prog - 0.12) / 0.55))
        pw = int(mw * wp)
        if pw > 12:
            md.rounded_rectangle((0, int(dy), pw, int(dy + mh - 6)), radius=18, fill=(*highlight_pill, 255))
    md.text((pad_x - bb[0] + 10, 6 - bb[1] + dy), text, font=fnt, fill=(*fill[:3], int(255 * clamp01(prog * 3.0))))
    canvas.paste(mask_im, (int(cx - mw / 2), int(y)), mask_im)


def draw_floating_pill(base: Image.Image, box: tuple[int, int, int, int], radius: int, fill, outline=LINE, shadow_a: int = 26):
    x0, y0, x1, y1 = box
    pad = 36
    sh = Image.new("RGBA", (x1 - x0 + pad * 2, y1 - y0 + pad * 2), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle(
        (pad, pad + 14, pad + x1 - x0, pad + y1 - y0 + 14), radius=radius, fill=(15, 23, 42, shadow_a)
    )
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    base.paste(sh, (x0 - pad, y0 - pad), sh)
    d = ImageDraw.Draw(base, "RGBA")
    d.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=2)


def draw_glass_callout(canvas: Image.Image, anchor_xy: tuple[float, float], card_xy: tuple[float, float],
                       tag: str, value: str, accent=BLUE, prog: float = 1.0, dark: bool = False):
    """Floating Apple/Linear Z-space telemetry callout pill connected by an animated leader line."""
    p = ease_spring(prog, 1.25)
    a = clamp01(prog * 2.6)
    if a <= 0.02:
        return
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    ax, ay = anchor_xy
    cx, cy = card_xy[0], card_xy[1] + lerp(28.0, 0.0, p)

    # Animated magnetic leader line + anchor beacon
    lp = ease_out_expo(clamp01(prog * 1.8))
    mx = lerp(ax, cx, lp)
    my = lerp(ay, cy, lp)
    d.line((ax, ay, mx, my), fill=(*accent, int(210 * a)), width=3)
    d.ellipse((ax - 7, ay - 7, ax + 7, ay + 7), fill=(*accent, int(255 * a)), outline=(255, 255, 255, int(255 * a)), width=3)

    # Measure card width dynamically
    bb1 = d.textbbox((0, 0), tag, font=F_MONO_SM)
    bb2 = d.textbbox((0, 0), value, font=F_CN_SM)
    cw = max(bb1[2] - bb1[0], bb2[2] - bb2[0]) + 56
    ch = 92
    x0, y0 = int(cx - cw / 2), int(cy - ch / 2)
    x1, y1 = int(cx + cw / 2), int(cy + ch / 2)

    # Soft elevated shadow
    sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((x0, y0 + 12, x1, y1 + 12), radius=20, fill=(15, 23, 42, int(44 * a)))
    sh = sh.filter(ImageFilter.GaussianBlur(16))
    canvas.paste(sh, (0, 0), sh)

    bg = (15, 23, 42, int(238 * a)) if dark else (255, 255, 255, int(244 * a))
    out_c = (*accent, int(210 * a))
    d.rounded_rectangle((x0, y0, x1, y1), radius=20, fill=bg, outline=out_c, width=3)
    d.rounded_rectangle((x0 + 16, y0 + 18, x0 + 23, y1 - 18), radius=4, fill=(*accent, int(255 * a)))
    d.text((x0 + 36, y0 + 14), tag, font=F_MONO_SM, fill=(*accent, int(255 * a)))
    val_col = (248, 250, 252, int(255 * a)) if dark else (15, 23, 42, int(255 * a))
    d.text((x0 + 36, y0 + 44), value, font=F_CN_SM, fill=val_col)
    canvas.paste(ov, (0, 0), ov)


def add_specular_sheen(ui: Image.Image, progress: float):
    """Subtle luxury Apple diagonal glass reflection sweep across a 3D UI surface."""
    if not (0.0 < progress < 1.0):
        return
    w, h = ui.size
    ov = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    sx = int(lerp(-w * 0.4, w * 1.4, progress))
    bw = int(w * 0.14)
    poly = [(sx, 0), (sx + bw, 0), (sx + bw - int(h * 0.45), h), (sx - int(h * 0.45), h)]
    d.polygon(poly, fill=(255, 255, 255, 28))
    ov = ov.filter(ImageFilter.GaussianBlur(28))
    ui.alpha_composite(ov)


def paste_icon_with_shadow(base: Image.Image, icon: Image.Image, cx: int, cy: int, scale: float = 1.0, alpha: float = 1.0):
    if scale <= 0.02 or alpha <= 0.02:
        return
    sz = max(8, int(round(icon.width * scale)))
    ic = icon.resize((sz, sz), Image.Resampling.LANCZOS) if sz != icon.width else icon.copy()
    if alpha < 0.99:
        r, g, b, a = ic.split()
        a = a.point(lambda p: int(p * alpha))
        ic = Image.merge("RGBA", (r, g, b, a))
    pad = 36
    sh = Image.new("RGBA", (sz + pad * 2, sz + pad * 2), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle(
        (pad + 6, pad + 18, pad + sz - 6, pad + sz + 12), radius=int(sz * 0.22), fill=(15, 23, 42, int(34 * alpha))
    )
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    base.paste(sh, (cx - sz // 2 - pad, cy - sz // 2 - pad), sh)
    base.paste(ic, (cx - sz // 2, cy - sz // 2), ic)


def draw_spark(draw: ImageDraw.ImageDraw, cx: float, cy: float, r: float, fill):
    pts = [
        (cx, cy - r), (cx + r * 0.24, cy - r * 0.24),
        (cx + r, cy), (cx + r * 0.24, cy + r * 0.24),
        (cx, cy + r), (cx - r * 0.24, cy + r * 0.24),
        (cx - r, cy), (cx - r * 0.24, cy - r * 0.24),
    ]
    draw.polygon(pts, fill=fill)


# ---------------- REAL UI + REAL FOOTAGE + SCREEN STUDIO FOLLOW-CAM ----------------
_ASSETS: dict[str, object] = {}


def load_assets():
    if _ASSETS:
        return _ASSETS
    jc_insp = Image.open(CAP_DIR / "real_jc_inspector.png").convert("RGBA")
    jc_tall = Image.open(CAP_DIR / "real_jc_inspector_tall.png").convert("RGBA")
    jc_notes = Image.open(CAP_DIR / "real_jc_notes.png").convert("RGBA")
    js_listen = Image.open(CAP_DIR / "real_jsonsound_listen.png").convert("RGBA")
    js_arr = Image.open(CAP_DIR / "real_jsonsound_arr.png").convert("RGBA")
    ic_cut = Image.open(ICON_CUT_PATH).convert("RGBA")
    ic_snd = Image.open(ICON_SOUND_PATH).convert("RGBA")

    # Patch crisp green "实时热同步" badge everywhere
    badge = jc_insp.crop((675, 10, 895, 64))
    jc_tall.paste(badge, (675, 10))
    jc_notes.paste(badge, (675, 10))

    wf_paths = sorted((CAP_DIR / "window_frames").glob("f_*.jpg"))
    wf_960 = [np.asarray(Image.open(p).convert("RGB").resize((960, 540), Image.Resampling.LANCZOS), dtype=np.float32) for p in wf_paths]
    wf_full = Image.open(CAP_DIR / "_real_window.png").convert("RGB").resize((W, H), Image.Resampling.LANCZOS)
    lh_tile = Image.open(CAP_DIR / "_real_lighthouse.png").convert("RGB").resize((76, 44), Image.Resampling.LANCZOS)
    win_tiles = [Image.fromarray(wf_960[min(len(wf_960) - 1, i * 15)].astype(np.uint8)).resize((76, 44), Image.Resampling.LANCZOS) for i in range(9)]

    mask_960 = Image.new("L", (960, 540), 0)
    ImageDraw.Draw(mask_960).rounded_rectangle((0, 0, 959, 539), radius=18, fill=255)

    _ASSETS.update({
        "jc_insp": jc_insp, "jc_tall": jc_tall, "jc_notes": jc_notes,
        "js_listen": js_listen, "js_arr": js_arr,
        "ic_cut": ic_cut, "ic_snd": ic_snd,
        "wf_960": wf_960, "wf_full": wf_full,
        "win_tiles": win_tiles, "lh_tile": lh_tile, "mask_960": mask_960,
    })
    return _ASSETS


def grade_array(a: np.ndarray, mode: str) -> np.ndarray:
    if mode == "warm":
        out = a.copy()
        out[:, :, 0] = np.clip(out[:, :, 0] * 1.14 + 10, 0, 255)
        out[:, :, 1] = np.clip(out[:, :, 1] * 1.04 + 4, 0, 255)
        out[:, :, 2] = np.clip(out[:, :, 2] * 0.76, 0, 255)
        return out
    if mode == "cinema":
        out = (a - 118.0) * 1.28 + 114.0
        lum = (0.299 * a[:, :, 0] + 0.587 * a[:, :, 1] + 0.114 * a[:, :, 2]) / 255.0
        sh = np.clip(1.0 - lum * 1.65, 0.0, 1.0)
        hi = np.clip((lum - 0.44) * 1.9, 0.0, 1.0)
        out[:, :, 0] += hi * 20.0 - sh * 22.0
        out[:, :, 1] += hi * 5.0 + sh * 6.0
        out[:, :, 2] += sh * 32.0 - hi * 16.0
        yy, xx = np.mgrid[0:a.shape[0], 0:a.shape[1]].astype(np.float32)
        vig = 1.0 - 0.30 * (((xx - a.shape[1] / 2) / (a.shape[1] * 0.58)) ** 2 + ((yy - a.shape[0] / 2) / (a.shape[0] * 0.62)) ** 2)
        out *= vig[:, :, None]
        return np.clip(out, 0, 255)
    return a


def get_window_wipe_frame(t: float, mode_left: str, mode_right: str, wipe_pos: float) -> Image.Image:
    """Real 窗台.mp4 frame with a sleek diagonal luminous Before/After wipe curtain!"""
    assets = load_assets()
    frames = assets["wf_960"]
    arr = frames[int(t * FPS) % len(frames)]
    if wipe_pos <= 0.0:
        return Image.fromarray(grade_array(arr, mode_right).astype(np.uint8), "RGB")
    if wipe_pos >= 1.0:
        return Image.fromarray(grade_array(arr, mode_left).astype(np.uint8), "RGB")

    a_l = grade_array(arr, mode_left)
    a_r = grade_array(arr, mode_right)
    h, w, _ = arr.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # Slanted diagonal light-curtain line!
    cut_x = lerp(-140.0, w + 140.0, ease_in_out_cubic(wipe_pos)) - (yy - h / 2) * 0.24
    mask = np.clip((cut_x - xx) / 10.0 + 0.5, 0.0, 1.0)[:, :, None]
    blended = a_l * mask + a_r * (1.0 - mask)
    # Crisp luminous white-blue specular edge on the wipe seam!
    edge = np.exp(-((xx - cut_x) / 5.5) ** 2)[:, :, None]
    blended = np.clip(blended + edge * np.array([[[210.0, 230.0, 255.0]]], dtype=np.float32), 0, 255)
    return Image.fromarray(blended.astype(np.uint8), "RGB")


def composite_real_video(ui: Image.Image, frame_rgb: Image.Image, stage_xy: tuple[int, int],
                         show_pin: bool = False, pin_pop: float = 0.0, pin_rip: float = 0.0,
                         filmstrip_y: int | None = None, clip1_end_x: int = 842):
    assets = load_assets()
    sx, sy = stage_xy
    fr = frame_rgb.copy()
    if show_pin and pin_pop > 0.02:
        ov = Image.new("RGBA", fr.size, (0, 0, 0, 0))
        fd = ImageDraw.Draw(ov)
        px, py = 468, 306
        if pin_rip > 0.01:
            rr = int(18 + pin_rip * 84)
            ra = int(225 * (1.0 - pin_rip))
            fd.ellipse((px - rr, py - rr, px + rr, py + rr), fill=(37, 99, 235, int(ra * 0.14)), outline=(37, 99, 235, ra), width=4)
        pr = int(22 * pin_pop)
        if pr > 4:
            fd.ellipse((px - pr, py - pr, px + pr, py + pr), fill=(37, 99, 235, 255), outline=(255, 255, 255, 255), width=4)
            if pin_pop > 0.55:
                draw_centered_text(fd, px, py - 14, "1", F_MONO_B, (255, 255, 255, 255))
        fr.paste(ov, (0, 0), ov)
    ui.paste(fr, (sx, sy), assets["mask_960"])

    if filmstrip_y is not None:
        ov = Image.new("RGBA", ui.size, (0, 0, 0, 0))
        for i, tile in enumerate(assets["win_tiles"]):
            tx = 248 + i * 74
            if tx + 68 < clip1_end_x:
                t_rgba = tile.convert("RGBA")
                r, g, b, _ = t_rgba.split()
                ov.paste(Image.merge("RGBA", (r, g, b, Image.new("L", t_rgba.size, 85))), (tx, filmstrip_y))
        lh = assets["lh_tile"].convert("RGBA")
        r, g, b, _ = lh.split()
        lh_soft = Image.merge("RGBA", (r, g, b, Image.new("L", lh.size, 85)))
        c2_start = clip1_end_x + 14
        for i in range(7):
            tx = c2_start + i * 76
            if tx + 72 < 1430:
                ov.paste(lh_soft, (tx, filmstrip_y))
        ui.alpha_composite(ov)


def round_window(im: Image.Image, radius: int = 28) -> Image.Image:
    w, h = im.size
    out = im.copy()
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w - 1, h - 1), radius=radius, fill=255)
    out.putalpha(mask)
    ImageDraw.Draw(out).rounded_rectangle((1, 1, w - 2, h - 2), radius=radius, outline=(203, 213, 225, 255), width=3)
    return out


def draw_cursor(im: Image.Image, x: float, y: float, click_p: float = 0.0, scale: float = 1.55):
    ov = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    if 0.0 < click_p < 1.0:
        rr = int(12 + click_p * 54 * scale)
        ra = int(225 * (1.0 - click_p))
        d.ellipse((x - rr, y - rr, x + rr, y + rr), fill=(37, 99, 235, int(ra * 0.14)), outline=(37, 99, 235, ra), width=4)
        rr2 = int(6 + click_p * 28 * scale)
        d.ellipse((x - rr2, y - rr2, x + rr2, y + rr2), outline=(37, 99, 235, int(ra * 0.55)), width=2)
    pts = [(0.0, 0.0), (0.0, 32.0), (7.6, 25.0), (13.4, 37.5), (18.2, 35.2), (12.4, 22.8), (22.8, 22.8)]
    press = 1.0 - 0.16 * math.sin(clamp01(click_p * 2.8) * math.pi) if click_p > 0 else 1.0
    sc = scale * press
    sh = [(x + px * sc + 3, y + py * sc + 5) for px, py in pts]
    fg = [(x + px * sc, y + py * sc) for px, py in pts]
    d.polygon(sh, fill=(15, 23, 42, 74))
    d.polygon(fg, fill=(255, 255, 255, 255))
    d.line(fg + [fg[0]], fill=(255, 255, 255, 255), width=int(5 * scale), joint="curve")
    d.polygon(fg, fill=(15, 23, 42, 255))
    im.alpha_composite(ov)


def eval_path(t: float, pts: list[tuple[float, float, float]]) -> tuple[float, float]:
    if t <= pts[0][0]:
        return pts[0][1], pts[0][2]
    for i in range(len(pts) - 1):
        t0, x0, y0 = pts[i]
        t1, x1, y1 = pts[i + 1]
        if t <= t1:
            u = ease_in_out_cubic((t - t0) / max(1e-4, t1 - t0))
            return lerp(x0, x1, u), lerp(y0, y1, u)
    return pts[-1][1], pts[-1][2]


def make_3d_title(eyebrow: str, headline: str, prog: float = 1.0, accent=BLUE, w: int = 1280, h: int = 160) -> Image.Image:
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw_masked_line(im, w / 2, 4, eyebrow, F_CN_XS, accent, clamp01(prog * 1.25), slide_px=34.0)
    draw_masked_line(im, w / 2, 46, headline, F_CN_LG, INK, clamp01((prog - 0.08) * 1.25), slide_px=64.0)
    return im


def screen_studio_zoom_crop(ui: Image.Image, focus_xy: tuple[float, float], zoom: float, out_w: int = 1920, out_h: int = 1152) -> Image.Image:
    """Screen Studio-style smooth virtual camera pan & macro zoom over a 2400x1440 Retina UI!"""
    iw, ih = ui.size
    cw = iw / max(1.0, zoom)
    ch = cw * (out_h / out_w)
    if ch > ih:
        ch = ih
        cw = ch * (out_w / out_h)
    fx, fy = focus_xy
    x0 = max(0.0, min(iw - cw, fx - cw / 2.0))
    y0 = max(0.0, min(ih - ch, fy - ch / 2.0))
    cropped = ui.crop((int(x0), int(y0), int(x0 + cw), int(y0 + ch)))
    return cropped.resize((out_w, out_h), Image.Resampling.LANCZOS)


# ==============================================================================
# SCENE 1: SNAPPY 1-BAR KINETIC HOOK -> BRACKET MORPH (1.875s = 1 bar @ 128 BPM)
# ==============================================================================
def scene_01(t: float, dur: float) -> Image.Image:
    im = get_light_bg()
    beat_p = clamp01(1.0 - ((t % BEAT) / 0.20))
    draw_kinetic_backdrop(im, t, beat_pulse=beat_p * 0.65)

    # Beat 1 (0.00-0.55s): Fast crisp terminal zip -> glides cleanly up
    p_in = ease_spring(t / 0.28, 1.25)
    p_up = ease_in_out_quint((t - 0.42) / 0.34)
    p_exit = ease_in_expo((t - 1.56) / 0.315)

    term_y = int(lerp(450, 385, p_in) - lerp(0, 178, p_up))
    term_a = clamp01((t / 0.12) * (1.0 - 0.68 * p_up) * (1.0 - p_exit))

    cmd = 'ffmpeg -filter_complex "[0:v]trim=1.2:4.8,setpts=PTS-STARTPTS[v0];overlay=..."'
    chars = int(clamp01(t / 0.46) * len(cmd))
    if term_a > 0.04:
        x0, x1 = W // 2 - 620, W // 2 + 620
        fc = blend_rgb(BG_LIGHT, DARK_GLASS, term_a)
        draw_floating_pill(im, (x0, term_y, x1, term_y + 106), 22, (*fc, 255), (*blend_rgb(BG_LIGHT, (59, 130, 246), term_a * 0.55), 255), int(26 * term_a))
        d = ImageDraw.Draw(im)
        for idx, col in enumerate((RED, AMBER, GREEN)):
            d.ellipse((x0 + 28 + idx * 20, term_y + 18, x0 + 39 + idx * 20, term_y + 29), fill=blend_rgb(fc, col, 0.92))
        shown = cmd[:chars] + ("|" if int(t * 10) % 2 == 0 and t < 0.6 else "")
        d.text((x0 + 30, term_y + 52), "$ " + shown, font=F_MONO_SM, fill=blend_rgb(fc, (215, 224, 238), 0.95))

    # Beat 2 (0.469s) & Beat 3 (0.938s): Snappy masked kinetic typography + cobalt highlight pill!
    if t < 1.72:
        fade_out = 1.0 - clamp01((t - 1.50) / 0.22)
        if t >= 0.44:
            draw_masked_line(im, W / 2, 424 - int(32 * p_exit), "AI 已经会剪视频了。", F_CN_HERO,
                             blend_rgb(BG_LIGHT, INK, fade_out), (t - 0.44) / 0.30, slide_px=84.0)
        if t >= 0.92:
            draw_masked_line(im, W / 2, 554 - int(32 * p_exit), "只是你看不见，也改不动。", F_CN_XL,
                             WHITE if fade_out > 0.5 else blend_rgb(BG_LIGHT, BLUE, fade_out),
                             (t - 0.92) / 0.32, slide_px=78.0,
                             highlight_pill=blend_rgb(BG_LIGHT, BLUE, fade_out))
        if t >= 1.12:
            draw_masked_line(im, W / 2, 694, "AI CAN EDIT VIDEO.  YOU JUST CAN'T SEE IT.", F_EYE,
                             blend_rgb(BG_LIGHT, MUTED, fade_out), (t - 1.12) / 0.26, slide_px=28.0)

    # Beat 4.4 (1.56s -> 1.875s): Crisp `{ }` core pill springs into center -> Match-Cut into Scene 2!
    if t >= 1.54:
        mp = ease_spring((t - 1.54) / 0.32, 1.4)
        pw = int(lerp(24, 118, clamp01(mp)))
        ph = int(lerp(24, 62, clamp01(mp)))
        draw_floating_pill(im, (W // 2 - pw // 2, 392 - ph // 2, W // 2 + pw // 2, 392 + ph // 2), 28, WHITE, BLUE, 26)
        if mp > 0.40:
            draw_centered_text(ImageDraw.Draw(im), W / 2, 376, "{ }", F_MONO_B, BLUE)

    return im


# ==============================================================================
# SCENE 2: SNAPPY 1-BAR TWIN LAUNCH -> ZOOM WHIP (1.875s = 1 bar @ 128 BPM)
# ==============================================================================
def scene_02(t: float, dur: float) -> Image.Image:
    im = get_light_bg()
    assets = load_assets()
    beat_p = clamp01(1.0 - ((t % BEAT) / 0.20))
    draw_kinetic_backdrop(im, t, drift_x=t * 55, beat_pulse=beat_p * 0.75)

    p_ic = ease_spring(t / 0.38, 1.45)
    p_whip = ease_in_expo((t - 1.56) / 0.315)

    spread = int(lerp(0, 232, p_ic) + lerp(0, 260, p_whip))
    bob = math.sin(t * 5.6) * 6.0
    d = ImageDraw.Draw(im, "RGBA")

    for r_i, rad in enumerate((195, 315)):
        rp = ease_out_expo((t - r_i * 0.06) / 0.40)
        rr = int(rad * rp)
        if rr > 20:
            d.ellipse((W // 2 - rr, 392 - rr, W // 2 + rr, 392 + rr), outline=(37, 99, 235, int(48 * (1 - p_whip))), width=2)

    lw = int(spread * clamp01(p_ic))
    d.line((W // 2 - lw, 392, W // 2 + lw, 392), fill=(203, 213, 225, int(235 * (1 - p_whip))), width=3)

    for sgn in (-1, 1):
        u = (t * 2.2) % 1.0
        px = W // 2 + sgn * lerp(58, max(60, spread - 105), u)
        d.ellipse((px - 5, 387, px + 5, 397), fill=(*BLUE, int(240 * (1 - p_whip))))

    if p_whip < 0.85:
        draw_floating_pill(im, (W // 2 - 58, 361, W // 2 + 58, 423), 28, WHITE, BLUE, int(22 * (1 - p_whip)))
        draw_centered_text(ImageDraw.Draw(im), W / 2, 376, "{ }", F_MONO_B, BLUE)

    ic_cut = assets["ic_cut"].resize((230, 230), Image.Resampling.LANCZOS)
    ic_snd = assets["ic_snd"].resize((230, 230), Image.Resampling.LANCZOS)
    paste_icon_with_shadow(im, ic_cut, W // 2 - spread, int(392 + bob), scale=lerp(0.65, 1.0, clamp01(p_ic)) * lerp(1.0, 1.45, p_whip), alpha=1.0 - p_whip)
    paste_icon_with_shadow(im, ic_snd, W // 2 + spread, int(392 - bob), scale=lerp(0.65, 1.0, clamp01(p_ic)), alpha=1.0 - p_whip)

    if t >= 0.22 and p_whip < 0.8:
        a = clamp01((t - 0.22) / 0.16) * (1.0 - p_whip)
        draw_centered_text(ImageDraw.Draw(im), W // 2 - spread, 532, "JsonCut", F_EN_MD, blend_rgb(BG_LIGHT, INK, a))
        draw_centered_text(ImageDraw.Draw(im), W // 2 + spread, 532, "JsonSound", F_EN_MD, blend_rgb(BG_LIGHT, INK, a))

    if t >= 0.46 and p_whip < 0.8:
        draw_masked_line(im, W / 2, 622, "一纸 JSON，音画共生", F_CN_HERO,
                         blend_rgb(BG_LIGHT, INK, 1.0 - p_whip), (t - 0.46) / 0.34, slide_px=80.0)
        draw_masked_line(im, W / 2, 744, "JSONCUT  ×  JSONSOUND  ·  PRECISION AI SUITE", F_EYE,
                         blend_rgb(BG_LIGHT, MUTED, 1.0 - p_whip), (t - 0.62) / 0.32, slide_px=28.0)
    return im


# ==============================================================================
# SCENE 3: SCREEN STUDIO FOLLOW-CAM ON REAL JSONCUT + LIVE JSON CALLOUT (3.75s)
# ==============================================================================
def scene_03(t: float, dur: float) -> Image.Image:
    im = get_light_bg()
    assets = load_assets()
    draw_kinetic_backdrop(im, t, drift_x=t * 32)

    # Dynamic Screen Studio Follow-Cam Choreography (ZERO dizzying yaw wobble — locked poised 3D!):
    #   0.00 -> 0.85s: Hero wide view of REAL JsonCut UI (zoom 1.0)
    #   0.85 -> 2.15s: Smooth Screen Studio macro punch-zoom (1.0 -> 1.78x) straight onto Timeline Rolling Seam as cursor stretches clip!
    #   2.15 -> 3.45s: Smooth follow-cam pan across to right Inspector 1.5x speed pill (zoom 1.65x) as cursor clicks 1.5x!
    #   3.45 -> 3.75s: Gentle pull-back momentum toward Scene 4
    z_in = ease_in_out_cubic(clamp01((t - 0.65) / 0.55))
    pan_r = ease_in_out_cubic(clamp01((t - 2.00) / 0.58))
    drag_p = ease_in_out_cubic(clamp01((t - 1.05) / 0.82))
    spd_on = t >= 2.68

    dur_val = lerp(4.20, 4.95, drag_p)
    speed_val = 1.50 if spd_on else 1.00

    # 1. Build LIVE real JsonCut UI surface (2400x1440) with moving 窗台.mp4 + PHYSICALLY STRETCHING timeline clip!
    ui = assets["jc_insp"].copy()
    fr = get_window_wipe_frame(t * speed_val, "original", "original", 1.0)
    seam_x = int(lerp(845, 955, drag_p))
    # Physically stretch Clip 1 & shift Clip 2 cleanly on the real timeline track BEFORE compositing filmstrips!
    ud = ImageDraw.Draw(ui, "RGBA")
    if drag_p > 0.01:
        ud.rectangle((810, 1132, 1455, 1212), fill=(255, 255, 255, 255))
        ud.rounded_rectangle((234, 1139, seam_x - 4, 1201), radius=10, fill=(255, 255, 255, 255), outline=(37, 99, 235, 255), width=4)
        c2x0 = seam_x + 8
        ud.rounded_rectangle((c2x0, 1139, 1442, 1201), radius=10, fill=(255, 255, 255, 255), outline=(203, 213, 225, 255), width=2)
        ud.rounded_rectangle((c2x0, 1139, c2x0 + 8, 1201), radius=4, fill=(37, 99, 235, 255))
    composite_real_video(ui, fr, (492, 246), show_pin=False, filmstrip_y=1148, clip1_end_x=seam_x)
    ud = ImageDraw.Draw(ui, "RGBA")
    if drag_p > 0.01:
        ud.text((seam_x - 68, 1152), f"{dur_val:.1f}s", font=F_MONO_SM, fill=(37, 99, 235, 255))
        ud.text((seam_x + 30, 1154), "FX  02 海岸灯塔", font=F_CN_XS, fill=(15, 23, 42, 255))
    # Glowing Rolling Edit seam bar
    if t > 0.85:
        ud.rounded_rectangle((seam_x - 5, 1130, seam_x + 5, 1210), radius=5, fill=(37, 99, 235, 250))

    # Live Inspector Duration input box & 1.5x pill update!
    if drag_p > 0.02:
        ud.rounded_rectangle((2178, 306, 2368, 352), radius=8, fill=(239, 246, 255, 255), outline=(37, 99, 235, 255), width=2)
        ud.text((2194, 317), f"{dur_val:.2f}", font=F_MONO_SM, fill=(37, 99, 235, 255))
    if spd_on:
        ud.rounded_rectangle((2134, 835, 2210, 873), radius=10, fill=(248, 250, 252, 255), outline=(226, 232, 240, 255), width=2)
        draw_centered_text(ud, 2172, 842, "1×", F_MONO_SM, (71, 85, 105, 255))
        ud.rounded_rectangle((2219, 835, 2295, 873), radius=10, fill=(17, 24, 39, 255))
        draw_centered_text(ud, 2257, 842, "1.5×", F_MONO_SM, (255, 255, 255, 255))

    # Screen Studio cursor gliding across real UI
    cx_u, cy_u = eval_path(t, [
        (0.00, 1020, 560),
        (0.95, 845, 1170),
        (1.05, 845, 1170),
        (1.88, 955, 1170),
        (2.62, 2256, 854),
        (3.75, 2248, 848),
    ])
    clk_p = (t - 1.00) / 0.45 if 1.00 <= t < 1.45 else ((t - 2.68) / 0.46 if 2.68 <= t < 3.14 else 0.0)
    draw_cursor(ui, cx_u, cy_u, click_p=clk_p, scale=1.45)

    # Screen Studio Follow-Cam crop!
    zoom = lerp(1.0, 1.72, z_in) * lerp(1.0, 0.94, pan_r)
    fx = lerp(1200.0, lerp(890.0, 1910.0, pan_r), z_in)
    fy = lerp(720.0, lerp(1080.0, 790.0, pan_r), z_in)
    cam_ui = screen_studio_zoom_crop(ui, (fx, fy), zoom, 1920, 1152)
    add_specular_sheen(cam_ui, (t - 0.15) / 1.45)
    cam_ui = round_window(cam_ui, 30)

    # Locked calm 3D hero plane (ZERO dizzying yaw swing!)
    yaw, pitch, roll = -0.10, 0.085, -0.006
    cam_z = lerp(1620.0, 1545.0, ease_in_out_cubic(t / dur))
    composite_3d_plane(im, cam_ui, (0.0, 82.0, 55.0), 1440, 864, yaw, pitch, roll,
                       opacity=clamp01(t / 0.22), shadow_offset_z=-88.0, shadow_alpha=0.22, cy=570, cam_z=cam_z)

    # Floating Z-space LIVE JSON Telemetry Callout Pills pinpoint-locked to their targets!
    if 0.92 <= t < 2.45:
        cp = clamp01((t - 0.92) / 0.35) * (1.0 - clamp01((t - 2.15) / 0.28))
        draw_glass_callout(im, (int(lerp(945, 1020, drag_p)), 795), (510, 445),
                           "LIVE project.json · 2ms SYNC", f'"duration": {dur_val:.2f}s', BLUE, cp, dark=True)
    if t >= 2.55:
        cp = clamp01((t - 2.55) / 0.35)
        draw_glass_callout(im, (1578, 708), (640, 445),
                           "LIVE project.json · SPEED LOCK", f'"speed": {speed_val:.2f}x  (联动时长)', GREEN, cp, dark=True)

    # 3D Perspective Masked Headline aligned in the EXACT same 3D plane!
    t3d = make_3d_title("REAL-TIME SYNC  ·  前端所见，即后端代码", "拖一下时间轴，JSON 毫秒级同步", clamp01(t / 0.65), BLUE)
    composite_3d_plane(im, t3d, (0.0, -405.0, 90.0), 1160, 148, yaw, pitch, roll,
                       opacity=1.0, shadow_offset_z=-20.0, shadow_alpha=0.05, cy=570, cam_z=cam_z)
    return im


# ==============================================================================
# SCENE 4: FULL-BLEED CINEMA PULL-BACK -> PIN -> DIAGONAL FILTER WIPE (3.75s)
# ==============================================================================
def scene_04(t: float, dur: float) -> Image.Image:
    im = get_light_bg()
    assets = load_assets()
    draw_kinetic_backdrop(im, t, drift_x=-t * 28)

    if t < 1.875:
        # ---- BAR 1 (0.00 -> 1.875s): Real 窗台.mp4 Pull-Back Reveal into Real JsonCut + Spatial Pin! ----
        lt = t
        # Apple Keynote Pull-Back: starts zoomed tight on REAL 窗台.mp4 (2.05x) -> smoothly reveals real JsonCut + AI 批注 panel (1.18x)!
        pull = ease_out_quint(clamp01(lt / 0.85))
        zoom = lerp(2.05, 1.18, pull)
        fx = lerp(972.0, 1395.0, pull)
        fy = lerp(520.0, 560.0, pull)

        ui = assets["jc_notes"].copy()
        pin_on = lt >= 0.88
        pin_pop = ease_spring((lt - 0.88) / 0.34, 1.4) if pin_on else 0.0
        pin_rip = clamp01((lt - 0.88) / 0.72) if pin_on else 0.0
        fr = get_window_wipe_frame(lt, "original", "original", 1.0)
        composite_real_video(ui, fr, (492, 246), show_pin=pin_on, pin_pop=pin_pop, pin_rip=pin_rip)

        if pin_on:
            ud = ImageDraw.Draw(ui, "RGBA")
            ga = int(245 * clamp01((lt - 0.88) / 0.22))
            ud.rounded_rectangle((1965, 340, 2378, 456), radius=14, outline=(37, 99, 235, ga), width=6)

        cx_u, cy_u = eval_path(lt, [
            (0.00, 1280, 700),
            (0.84, 960, 552),
            (1.18, 960, 552),
            (1.875, 2120, 405),
        ])
        clk_p = (lt - 0.88) / 0.48 if 0.88 <= lt < 1.36 else 0.0
        draw_cursor(ui, cx_u, cy_u, click_p=clk_p, scale=1.55)

        cam_ui = screen_studio_zoom_crop(ui, (fx, fy), zoom, 1920, 1080)
        add_specular_sheen(cam_ui, (lt - 0.35) / 1.2)
        cam_ui = round_window(cam_ui, 30)

        yaw, pitch, roll = 0.08 * pull, 0.07 * pull, 0.004 * pull
        cam_z = lerp(1530.0, 1465.0, ease_in_out_cubic(lt / 1.875))
        composite_3d_plane(im, cam_ui, (0.0, lerp(0.0, 82.0, pull), 55.0), lerp(1880.0, 1480.0, pull), lerp(1058.0, 832.0, pull),
                           yaw, pitch, roll, opacity=1.0, shadow_offset_z=-80.0, shadow_alpha=0.22 * pull, cy=570, cam_z=cam_z)

        # Floating Glass Telemetry Callout pinpoint-locked right onto Spatial Pin #1!
        if lt >= 0.94:
            draw_glass_callout(im, (626, 636), (430, 868),
                               "SPATIAL PIN #1 · (46, 48)", "玻璃杯高光更暖，切点紧 0.2s", BLUE, (lt - 0.94) / 0.36, dark=False)

        t3d = make_3d_title("01 · SPATIAL PIN ON REAL FOOTAGE", "点哪标哪，画面坐标直写 JSON", clamp01((lt - 0.15) / 0.55), BLUE)
        composite_3d_plane(im, t3d, (0.0, -398.0, 95.0), 1160, 148, yaw, pitch, roll,
                           opacity=clamp01((lt - 0.15) / 0.28), shadow_offset_z=-20.0, shadow_alpha=0.05, cy=570, cam_z=cam_z)
    else:
        # ---- BAR 2 (1.875 -> 3.75s): REAL Filter Cards + DIAGONAL BEFORE/AFTER WIPE ON REAL 窗台.mp4! ----
        lt = t - 1.875
        yaw, pitch, roll = -0.085, 0.072, -0.005
        cam_z = lerp(1525.0, 1445.0, ease_in_out_cubic(lt / 1.875))

        ui = assets["jc_tall"].copy()
        # Two crisp diagonal light-curtain wipes triggered directly by clicking REAL Filter Cards:
        #   0.48s -> click 暖色胶片 -> diagonal wipe transforms 窗台.mp4 into Golden Warm Film!
        #   1.18s -> click 电影质感 -> diagonal wipe transforms 窗台.mp4 into Teal-Orange Cinema!
        if lt < 0.48:
            fr = get_window_wipe_frame(t, "original", "original", 1.0)
            active = "orig"
        elif lt < 1.18:
            fr = get_window_wipe_frame(t, "warm", "original", (lt - 0.48) / 0.52)
            active = "warm"
        else:
            fr = get_window_wipe_frame(t, "cinema", "warm", (lt - 1.18) / 0.52)
            active = "cinema"

        composite_real_video(ui, fr, (492, 516), show_pin=False)
        ud = ImageDraw.Draw(ui, "RGBA")
        if active != "orig":
            ud.rounded_rectangle((1969, 1148, 2167, 1198), radius=10, fill=(255, 255, 255, 255), outline=(226, 232, 240, 255), width=2)
            ud.ellipse((1985, 1166, 1999, 1180), fill=(148, 163, 184, 255))
            ud.text((2010, 1160), "原片", font=F_CN_XS, fill=(51, 65, 85, 255))
            if active == "warm":
                ud.rounded_rectangle((1969, 1208, 2167, 1258), radius=10, fill=(17, 24, 39, 255), outline=(245, 158, 11, 255), width=3)
                ud.ellipse((1985, 1226, 1999, 1240), fill=(245, 158, 11, 255))
                ud.text((2010, 1220), "暖色胶片", font=F_CN_XS, fill=(255, 255, 255, 255))
            else:
                ud.rounded_rectangle((2177, 1148, 2375, 1198), radius=10, fill=(17, 24, 39, 255), outline=(37, 99, 235, 255), width=3)
                ud.ellipse((2193, 1166, 2207, 1180), fill=(59, 130, 246, 255))
                ud.text((2218, 1160), "电影质感", font=F_CN_XS, fill=(255, 255, 255, 255))

        cx_u, cy_u = eval_path(lt, [
            (0.00, 1840, 960),
            (0.44, 2068, 1233),
            (0.72, 2068, 1233),
            (1.14, 2276, 1173),
            (1.875, 2270, 1170),
        ])
        clk_p = (lt - 0.48) / 0.44 if 0.48 <= lt < 0.92 else ((lt - 1.18) / 0.46 if 1.18 <= lt < 1.64 else 0.0)
        draw_cursor(ui, cx_u, cy_u, click_p=clk_p, scale=1.60)

        macro = round_window(ui.crop((410, 450, 2400, 1460)), 30)
        composite_3d_plane(im, macro, (0.0, 84.0, 55.0), 1480, 751, yaw, pitch, roll,
                           opacity=clamp01(lt / 0.16), shadow_offset_z=-82.0, shadow_alpha=0.22, cy=570, cam_z=cam_z)

        if lt >= 0.52:
            if active == "warm":
                draw_glass_callout(im, (1520, 895), (740, 888), "WARM FILM LUT · ACTIVE", "暖色胶片代理生效", AMBER, clamp01((lt - 0.52) / 0.30), dark=True)
            else:
                draw_glass_callout(im, (1695, 845), (740, 888), "CINEMA LUT · LIVE PROXY", "电影质感实时渲染", BLUE, clamp01((lt - 0.52) / 0.30), dark=True)

        t3d = make_3d_title("02 · VISUAL FILTER CARDS · LIVE WIPE", "卡片一键调色，零 FFmpeg 语法", clamp01(lt / 0.50), BLUE)
        composite_3d_plane(im, t3d, (0.0, -398.0, 95.0), 1160, 148, yaw, pitch, roll,
                           opacity=1.0, shadow_offset_z=-20.0, shadow_alpha=0.05, cy=570, cam_z=cam_z)

    return im


# ==============================================================================
# SCENE 5: 100% REAL JSONSOUND FOLLOW-CAM (听音 SPECTROGRAM -> 编曲 PIANO ROLL) (2.8125s)
# ==============================================================================
def scene_05(t: float, dur: float) -> Image.Image:
    im = get_light_bg()
    assets = load_assets()
    beat_p = clamp01(1.0 - ((t % BEAT) / 0.22))
    draw_kinetic_backdrop(im, t, drift_x=t * 40, beat_pulse=beat_p * 0.65)

    yaw, pitch, roll = 0.095, 0.08, 0.005
    cam_z = lerp(1585.0, 1500.0, ease_in_out_cubic(t / dur))
    sw = ease_in_out_quint(clamp01((t - 1.26) / 0.44))

    # --- Layer A: REAL JsonSound 听音 with Screen Studio Macro Follow-Cam along crimson beat peaks! ---
    if sw < 0.99:
        ui_l = assets["js_listen"].copy()
        ov = Image.new("RGBA", ui_l.size, (0, 0, 0, 0))
        bd = ImageDraw.Draw(ov)
        sweep_x = int(lerp(1165, 2140, clamp01(t / 1.75)))
        bd.rectangle((sweep_x - 32, 204, sweep_x + 4, 1368), fill=(37, 99, 235, 32))
        bd.line((sweep_x, 204, sweep_x, 1368), fill=(37, 99, 235, 220), width=4)
        # Beat-locked impact rings on spectrogram crimson peaks as beam crosses them!
        for bx in (1285, 1495, 1705, 1915):
            dist = abs(sweep_x - bx)
            if dist < 85:
                bp = 1.0 - dist / 85.0
                rr = int(18 + (1.0 - bp) * 48)
                bd.ellipse((bx - rr, 1140 - rr, bx + rr, 1140 + rr), outline=(239, 68, 68, int(210 * bp)), width=4)
        ui_l.alpha_composite(ov)

        cx_l, cy_l = eval_path(t, [(0.0, 1520, 1120), (0.62, 1248, 72), (1.45, 1265, 92)])
        clk_l = (t - 0.66) / 0.44 if 0.66 <= t < 1.10 else 0.0
        if sw < 0.55:
            draw_cursor(ui_l, cx_l, cy_l, click_p=clk_l, scale=1.50)

        # Follow-cam starts macro-focused (1.38x) on the beat spectrogram -> pulls back cleanly to full 听音!
        lz = lerp(1.36, 1.0, ease_out_quint(clamp01(t / 0.85)))
        cam_l = screen_studio_zoom_crop(ui_l, (lerp(1560.0, 1200.0, ease_out_quint(clamp01(t / 0.85))),
                                               lerp(940.0, 720.0, ease_out_quint(clamp01(t / 0.85)))), lz, 1920, 1152)
        cam_l = round_window(cam_l, 30)
        composite_3d_plane(im, cam_l, (lerp(0.0, -250.0, sw), 88.0, lerp(60.0, -200.0, sw)),
                           1410, 846, yaw, pitch, roll,
                           opacity=clamp01(t / 0.18) * lerp(1.0, 0.35, sw),
                           shadow_offset_z=-80.0, shadow_alpha=0.20, cy=570, cam_z=cam_z)

    # --- Layer B: REAL JsonSound 编曲 rising smoothly from Z-depth with live 窗台.mp4 sync monitor! ---
    if sw > 0.01:
        ui_a = assets["js_arr"].copy()
        mini_v = get_window_wipe_frame(t, "cinema", "cinema", 1.0).resize((298, 158), Image.Resampling.LANCZOS)
        mv_m = Image.new("L", (298, 158), 0)
        ImageDraw.Draw(mv_m).rounded_rectangle((0, 0, 297, 157), radius=12, fill=255)
        ui_a.paste(mini_v, (36, 132), mv_m)

        ov2 = Image.new("RGBA", ui_a.size, (0, 0, 0, 0))
        bd2 = ImageDraw.Draw(ov2)
        arr_px = int(lerp(520, 1680, clamp01((t - 1.25) / 1.56)))
        bd2.rectangle((arr_px - 28, 318, arr_px + 4, 1326), fill=(37, 99, 235, 30))
        bd2.line((arr_px, 318, arr_px, 1326), fill=(37, 99, 235, 220), width=4)
        ui_a.alpha_composite(ov2)

        cx_a, cy_a = eval_path(t - 1.35, [(0.0, 740, 620), (0.50, 688, 272), (1.30, 1180, 560)])
        clk_a = (t - 1.88) / 0.44 if 1.88 <= t < 2.32 else 0.0
        if sw > 0.25:
            draw_cursor(ui_a, cx_a, cy_a, click_p=clk_a, scale=1.50)

        cam_a = ui_a.resize((1920, 1152), Image.Resampling.LANCZOS)
        add_specular_sheen(cam_a, (t - 1.40) / 1.1)
        cam_a = round_window(cam_a, 30)
        composite_3d_plane(im, cam_a, (lerp(240.0, 24.0, sw), lerp(130.0, 88.0, sw), lerp(-160.0, 72.0, sw)),
                           1410, 846, yaw, pitch, roll,
                           opacity=sw, shadow_offset_z=-90.0, shadow_alpha=0.22, cy=570, cam_z=cam_z)

        if t >= 1.75:
            draw_glass_callout(im, (690, 390), (1440, 855),
                               "VIDEO-SYNCED SCORE · 17 LAYERS", "画面卡点自动对齐编曲小节", GREEN, (t - 1.75) / 0.35, dark=True)

    sub_lbl = "JSONSOUND · 实拍听音节拍分析" if sw < 0.5 else "JSONSOUND · 实拍分层编曲与画面卡点"
    t3d = make_3d_title(sub_lbl, "每一拍重音，精准落格", clamp01(t / 0.55), BLUE)
    composite_3d_plane(im, t3d, (0.0, -404.0, 95.0), 1160, 148, yaw, pitch, roll,
                       opacity=1.0, shadow_offset_z=-20.0, shadow_alpha=0.05, cy=570, cam_z=cam_z)
    return im


# ==============================================================================
# SCENE 6: ARCHITECTURAL CLOSED LOOP -> OBSIDIAN SHOCKWAVE FLIP (2.8125s)
# ==============================================================================
def scene_06(t: float, dur: float) -> Image.Image:
    im = get_light_bg()
    draw_kinetic_backdrop(im, t, drift_x=t * 24)

    draw_masked_line(im, W / 2, 46, "THE CLOSED CREATIVE LOOP  ·  双向创作闭环", F_CN_XS, BLUE, clamp01(t / 0.45), slide_px=30.0)
    draw_masked_line(im, W / 2, 86, "以乐剪画，以画配乐", F_CN_LG, INK, clamp01((t - 0.08) / 0.48), slide_px=62.0)

    nodes = [
        (280, 510, "AGY / Claude", "写代码 & 改 JSON", INK),
        (730, 510, "project.json", "单一真相源协议", BLUE),
        (1190, 385, "JsonCut", "可视化微调 & 出片", RED),
        (1190, 635, "JsonSound", "听音卡点 & 原创编曲", GREEN),
        (1640, 510, "MP4 / CapCut", "一键母带或精修", INK),
    ]
    edges = [
        ((412, 510), (598, 510), BLUE),
        ((862, 476), (1056, 402), RED),
        ((862, 544), (1056, 618), GREEN),
        ((1190, 456), (1190, 564), BLUE),
        ((1324, 402), (1508, 484), INK),
        ((1324, 618), (1508, 536), GREEN),
    ]

    # STRICT 3-STAGE CHOREOGRAPHY:
    # Stage 1 (0.00-0.55s): Nodes spring cleanly into place
    # Stage 2 (0.55-0.95s): Precision rails draw cleanly node-to-node
    # Stage 3 (0.95s+): Luminous comet data packets with trailing tails launch!
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)
    rail_p = ease_out_expo((t - 0.55) / 0.40)
    if t >= 0.55:
        for p0, p1, col in edges:
            ex, ey = lerp(p0[0], p1[0], rail_p), lerp(p0[1], p1[1], rail_p)
            od.line((p0[0], p0[1], ex, ey), fill=(203, 213, 225, 255), width=4)

    if t >= 0.95:
        ft = t - 0.95
        for idx, (p0, p1, col) in enumerate(edges):
            prog = ft * 1.55 - idx * 0.11
            if prog >= 0:
                u = prog % 1.0
                # Comet trail (5 fading tail segments)
                for k in range(5, 0, -1):
                    uk = max(0.0, u - k * 0.035)
                    tx, ty = lerp(p0[0], p1[0], uk), lerp(p0[1], p1[1], uk)
                    r_t = max(2, 7 - k)
                    od.ellipse((tx - r_t, ty - r_t, tx + r_t, ty + r_t), fill=(*col, int(190 * (1 - k / 6))))
                px, py = lerp(p0[0], p1[0], u), lerp(p0[1], p1[1], u)
                od.ellipse((px - 11, py - 11, px + 11, py + 11), fill=(*col, 70))
                od.ellipse((px - 6, py - 6, px + 6, py + 6), fill=(*col, 255))
    im.paste(ov, (0, 0), ov)

    for idx, (cx, cy, title, sub, accent) in enumerate(nodes):
        np_in = ease_spring((t - idx * 0.06) / 0.36, 1.35)
        a = clamp01((t - idx * 0.06) / 0.18)
        if a <= 0.01:
            continue
        dy = int(lerp(56, 0, np_in))
        box = (cx - 134, cy - 68 + dy, cx + 134, cy + 68 + dy)
        draw_floating_pill(im, box, 22, WHITE, accent if idx in (1, 2, 3) else LINE, 22)
        d = ImageDraw.Draw(im)
        d.rounded_rectangle((box[0] + 22, box[1] + 18, box[0] + 52, box[1] + 25), radius=3, fill=accent)
        draw_centered_text(d, cx, box[1] + 40, title, F_EN_SM, INK)
        draw_centered_text(d, cx, box[1] + 78, sub, F_CN_XS, MUTED)

    if t >= 1.05:
        draw_masked_line(im, W / 2, 830, "Music cuts video.  Video scores music.", F_EN_MD, INK2, (t - 1.05) / 0.45, slide_px=40.0)

    # Match-cut outro (2.52s -> 2.8125s): expanding obsidian shockwave circle flips the entire world to Dark Climax!
    if t >= 2.52:
        wp = ease_in_expo((t - 2.52) / 0.2925)
        rr = int(lerp(12, 1280, wp))
        d = ImageDraw.Draw(im)
        d.ellipse((W // 2 - rr, H // 2 - rr, W // 2 + rr, H // 2 + rr), fill=DARK_BG)
    return im


# ==============================================================================
# SCENE 7: HIGH-FASHION KINETIC TYPOGRAPHY CLIMAX (1.875s = 4 rapid Samba beats!)
# ==============================================================================
def scene_07(t: float, dur: float) -> Image.Image:
    beats = [
        ("JSON-NATIVE", "JSON", "一切皆可编程 · 可版本化 · 可协作", BLUE),
        ("REAL-TIME", "LIVE", "毫秒级热同步 · 滤镜代理所见即所得", RED),
        ("ZERO BLOAT", "PURE", "54KB 原生外壳 · 拒绝臃肿套壳", GREEN),
        ("YOUR FINAL CUT", "CUT", "母带直出 · 或一键接力 CapCut", WHITE),
    ]
    idx = min(3, int(t / BEAT))
    lt = t - idx * BEAT
    p = ease_out_quint(lt / 0.20)
    head, ghost, sub, accent = beats[idx]

    im = Image.new("RGB", (W, H), DARK_BG)
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)

    # Geometric kinetic accent wipe bar sweeping on each Samba beat!
    wipe_w = int(lerp(W, 0, ease_out_expo(lt / 0.16)))
    if wipe_w > 4:
        od.rectangle((0, 0, wipe_w, H), fill=(*accent, 34))

    # Oversized parallax ghost typography gliding across dark obsidian background!
    gx = W / 2 + lerp(110.0, -90.0, lt / BEAT) * (1 if idx % 2 == 0 else -1)
    draw_centered_text(od, gx, 330, ghost, F_EN_GHOST, (255, 255, 255, 16))

    # Razor-sharp architectural accent rail
    slash_w = int(lerp(0, 520, ease_out_expo(lt / 0.18)))
    od.line((W // 2 - slash_w, 412, W // 2 + slash_w, 412), fill=(*accent, 255), width=6)

    # Expanding shockwave ring on Beat 1 of each word
    ring_r = int(lerp(60, 480, ease_out_expo(lt / 0.34)))
    ring_a = int(120 * (1.0 - clamp01(lt / 0.34)))
    if ring_a > 2:
        od.ellipse((W // 2 - ring_r, H // 2 - ring_r, W // 2 + ring_r, H // 2 + ring_r), outline=(*accent, ring_a), width=3)
    im.paste(ov, (0, 0), ov)

    # Masked foreground kinetic typography
    draw_masked_line(im, W / 2, 434, head, F_EN_HERO, WHITE, lt / 0.22, slide_px=95.0)
    draw_masked_line(im, W / 2, 598, sub, F_CN_MD, (215, 224, 238), (lt - 0.04) / 0.22, slide_px=52.0)

    d = ImageDraw.Draw(im)
    if idx == 3:
        draw_spark(d, W / 2, 326, lerp(6, 46, clamp01(p)), BLUE_BRIGHT)

    # 4-beat rhythm progress bars at bottom
    for b in range(4):
        bx = W // 2 - 96 + b * 52
        d.rounded_rectangle((bx, 862, bx + 36, 870), radius=4, fill=accent if b == idx else (45, 58, 82))

    # Luminous white flash-cut on final 0.14s -> seamless launch into pure white Outro!
    if t >= dur - 0.14:
        fp = ease_in_expo((t - (dur - 0.14)) / 0.14)
        im = Image.blend(im, Image.new("RGB", (W, H), BG_LIGHT), fp)
    return im


# ==============================================================================
# SCENE 8: APPLE-GRADE LUMINOUS WHITE OUTRO (2.8125s = 6 beats)
# ==============================================================================
def scene_08(t: float, dur: float) -> Image.Image:
    im = get_light_bg()
    assets = load_assets()
    draw_kinetic_backdrop(im, t, drift_x=-t * 14)

    p = ease_out_quint(t / 0.65)
    fade_out = 1.0 - clamp01((t - (dur - 0.45)) / 0.45)

    # Subtle expanding ceramic aperture ring
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)
    rr = int(lerp(180, 360, ease_out_expo(t / 1.4)))
    od.ellipse((W // 2 - rr, 366 - rr, W // 2 + rr, 366 + rr), outline=(37, 99, 235, int(36 * fade_out)), width=2)
    im.paste(ov, (0, 0), ov)

    ic_cut = assets["ic_cut"].resize((212, 212), Image.Resampling.LANCZOS)
    ic_snd = assets["ic_snd"].resize((212, 212), Image.Resampling.LANCZOS)
    sp = int(lerp(95, 134, p))
    paste_icon_with_shadow(im, ic_cut, W // 2 - sp, 362, scale=lerp(0.86, 1.0, p), alpha=clamp01(t / 0.22) * fade_out)
    paste_icon_with_shadow(im, ic_snd, W // 2 + sp, 362, scale=lerp(0.86, 1.0, p), alpha=clamp01(t / 0.22) * fade_out)

    draw_masked_line(im, W / 2, 512, "JsonCut  ·  JsonSound", F_EN_LG,
                     blend_rgb(BG_LIGHT, INK, fade_out), (t - 0.12) / 0.50, slide_px=64.0)
    draw_masked_line(im, W / 2, 616, "AI 写代码，你定质感。", F_CN_LG,
                     blend_rgb(BG_LIGHT, BLUE, fade_out), (t - 0.28) / 0.52, slide_px=64.0)
    draw_masked_line(im, W / 2, 722, "AI EDITS THE CODE.  YOU CRAFT THE CUT.", F_EYE,
                     blend_rgb(BG_LIGHT, MUTED, fade_out), (t - 0.45) / 0.48, slide_px=30.0)
    return im


SCENES = {
    1: ("01_hook.mp4", 1.875, scene_01),
    2: ("02_twins.mp4", 1.875, scene_02),
    3: ("03_livesync.mp4", 3.75, scene_03),
    4: ("04_control.mp4", 3.75, scene_04),
    5: ("05_jsonsound.mp4", 2.8125, scene_05),
    6: ("06_loop.mp4", 2.8125, scene_06),
    7: ("07_climax.mp4", 1.875, scene_07),
    8: ("08_outro.mp4", 2.8125, scene_08),
}


def render_one(idx: int):
    filename, duration, fn = SCENES[idx]
    out_path = OUT_DIR / filename
    total_frames = int(round(duration * FPS))
    proc = subprocess.Popen(
        [
            FFMPEG, "-y", "-v", "error",
            "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-preset", "fast", "-crf", "17", str(out_path),
        ],
        stdin=subprocess.PIPE,
    )
    assert proc.stdin is not None
    for f in range(total_frames):
        im = fn(f / FPS, duration)
        proc.stdin.write(im.tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError(f"FFmpeg failed on {filename}")
    return f"Rendered v4/{filename} ({duration:.3f}s, {total_frames} frames)"


if __name__ == "__main__":
    only = list(SCENES.keys())
    if "--only" in sys.argv:
        only = [int(x) for x in sys.argv[sys.argv.index("--only") + 1].split(",")]
    workers = min(4, len(only))
    with ProcessPoolExecutor(max_workers=workers) as ex:
        for msg in ex.map(render_one, only):
            print(msg, flush=True)
    print("ALL_V4_MOTION_DESIGN_SCENES_OK", flush=True)

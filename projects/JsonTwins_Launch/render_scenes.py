"""
JsonCut x JsonSound Commercial Motion Engine v2
- True 3D perspective exploded-view projection (homography + Z-depth parallax + soft floating shadows)
- 128 BPM Samba-paced kinetic choreography (1 beat = 0.46875s, 1 bar = 1.875s)
- Zero flat boxes: pure floating architectural instruments in luminous space
"""
import math
import subprocess
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H, FPS = 1920, 1080, 30
BPM = 128.0
BEAT = 60.0 / BPM          # 0.46875s
BAR = BEAT * 4.0           # 1.875s

ROOT = Path(r"C:\Users\39173\Desktop\jsoncut")
OUT_DIR = ROOT / "projects" / "JsonTwins_Launch" / "media" / "v3"
OUT_DIR.mkdir(parents=True, exist_ok=True)
CAP_DIR = ROOT / "projects" / "JsonTwins_Launch" / "captures"

FFMPEG = str(ROOT / "node_modules" / "@ffmpeg-installer" / "win32-x64" / "ffmpeg.exe")
ICON_CUT_PATH = ROOT / "public" / "icon.png"
ICON_SOUND_PATH = Path(r"C:\Users\39173\Desktop\JsonSound\程序\JsonSound.ico")

BG_LIGHT = (248, 249, 251)
WHITE = (255, 255, 255)
INK = (17, 24, 39)
INK2 = (75, 85, 99)
MUTED = (148, 163, 184)
LINE = (224, 231, 240)
BLUE = (37, 99, 235)
BLUE_SOFT = (232, 241, 255)
RED = (239, 68, 68)
GREEN = (16, 185, 129)
AMBER = (245, 158, 11)
DARK_BG = (11, 17, 32)
DARK_GLASS = (18, 26, 44)


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(f"C:/Windows/Fonts/{name}", size)


F_CN_XL = font("msyhbd.ttc", 84)
F_CN_LG = font("msyhbd.ttc", 60)
F_CN_MD = font("msyhbd.ttc", 40)
F_CN_SM = font("msyh.ttc", 28)
F_CN_XS = font("msyh.ttc", 22)
F_EN_HERO = font("bahnschrift.ttf", 126)
F_EN_LG = font("bahnschrift.ttf", 66)
F_EN_MD = font("bahnschrift.ttf", 36)
F_EN_SM = font("segoeui.ttf", 26)
F_EYE = font("bahnschrift.ttf", 22)
F_MONO = font("consola.ttf", 24)
F_MONO_B = font("consolab.ttf", 25)
F_MONO_SM = font("consola.ttf", 20)


def clamp01(x: float) -> float:
    return 0.0 if x < 0.0 else 1.0 if x > 1.0 else x


def ease_out_expo(t: float) -> float:
    t = clamp01(t)
    return 1.0 if t >= 1.0 else 1.0 - pow(2.0, -10.0 * t)


def ease_out_back(t: float, s: float = 1.55) -> float:
    """Snappy spring overshoot ideal for Samba-paced kinetic UI hits."""
    t = clamp01(t)
    tm = t - 1.0
    return 1.0 + (s + 1.0) * (tm ** 3) + s * (tm ** 2)


def ease_in_out(t: float) -> float:
    t = clamp01(t)
    return 4 * t * t * t if t < 0.5 else 1 - pow(-2 * t + 2, 3) / 2


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def blend_rgb(c1, c2, alpha: float):
    a = clamp01(alpha)
    return tuple(int(c1[i] * (1 - a) + c2[i] * a) for i in range(3))


# ---------------- TRUE 3D PERSPECTIVE PROJECTION ENGINE ----------------
def project_3d(pts_3d: np.ndarray, yaw: float, pitch: float, roll: float = 0.0,
               cam_z: float = 1650.0, focal: float = 1550.0,
               cx: float = W / 2, cy: float = H / 2) -> np.ndarray:
    """Project (N,3) 3D points with Euler camera rotation onto 2D screen coordinates."""
    cyw, syw = math.cos(yaw), math.sin(yaw)
    cp, sp = math.cos(pitch), math.sin(pitch)
    cr, sr = math.cos(roll), math.sin(roll)

    ry = np.array([[cyw, 0, syw], [0, 1, 0], [-syw, 0, cyw]], dtype=np.float64)
    rx = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]], dtype=np.float64)
    rz = np.array([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]], dtype=np.float64)
    rot = rz @ rx @ ry

    p = pts_3d @ rot.T
    z = np.maximum(120.0, cam_z - p[:, 2])
    sx = cx + (p[:, 0] * focal) / z
    sy = cy + (p[:, 1] * focal) / z
    return np.stack([sx, sy], axis=-1)


def solve_perspective_coeffs(src_quad, dst_quad):
    """Find 8-element PIL perspective transform mapping dst -> src."""
    matrix = []
    for (sx, sy), (dx, dy) in zip(src_quad, dst_quad):
        matrix.append([dx, dy, 1, 0, 0, 0, -sx * dx, -sx * dy])
        matrix.append([0, 0, 0, dx, dy, 1, -sy * dx, -sy * dy])
    a = np.asarray(matrix, dtype=np.float64)
    b = np.asarray([c for pt in src_quad for c in pt], dtype=np.float64)
    res = np.linalg.solve(a, b)
    return res.tolist()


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
    shadow_offset_z: float = -70.0,
    shadow_alpha: float = 0.16,
    cx: float = W / 2,
    cy: float = H / 2,
    plane_rot_x: float = 0.0,
    plane_rot_y: float = 0.0,
    cam_z: float = 1650.0,
):
    """Project a crisp 2D RGBA UI surface into true 3D space with floating depth shadow."""
    if opacity <= 0.01:
        return None
    pw, ph = plane_w / 2.0, plane_h / 2.0
    local = np.array(
        [[-pw, -ph, 0.0], [pw, -ph, 0.0], [pw, ph, 0.0], [-pw, ph, 0.0]],
        dtype=np.float64,
    )
    if plane_rot_x != 0.0 or plane_rot_y != 0.0:
        cpx, spx = math.cos(plane_rot_x), math.sin(plane_rot_x)
        cpy, spy = math.cos(plane_rot_y), math.sin(plane_rot_y)
        rx = np.array([[1, 0, 0], [0, cpx, -spx], [0, spx, cpx]])
        ry = np.array([[cpy, 0, spy], [0, 1, 0], [-spy, 0, cpy]])
        local = local @ (ry @ rx).T

    world = local + np.array(center_3d, dtype=np.float64)
    dst_pts = project_3d(world, yaw, pitch, roll, cam_z=cam_z, cx=cx, cy=cy)

    # Soft floating shadow projected onto lower Z plane
    if shadow_alpha > 0.005:
        sh_world = world + np.array([0.0, 28.0, shadow_offset_z])
        sh_pts = project_3d(sh_world, yaw, pitch, roll, cam_z=cam_z, cx=cx, cy=cy)
        xs, ys = sh_pts[:, 0], sh_pts[:, 1]
        pad = 36
        bx0 = max(0, int(math.floor(xs.min())) - pad)
        by0 = max(0, int(math.floor(ys.min())) - pad)
        bx1 = min(W, int(math.ceil(xs.max())) + pad)
        by1 = min(H, int(math.ceil(ys.max())) + pad)
        if bx1 > bx0 and by1 > by0:
            sh_layer = Image.new("RGBA", (bx1 - bx0, by1 - by0), (0, 0, 0, 0))
            sd = ImageDraw.Draw(sh_layer)
            poly = [(float(px - bx0), float(py - by0)) for px, py in sh_pts]
            sd.polygon(poly, fill=(15, 23, 42, int(255 * shadow_alpha * opacity)))
            sh_layer = sh_layer.filter(ImageFilter.GaussianBlur(18))
            canvas.paste(sh_layer, (bx0, by0), sh_layer)

    # Bounding box optimization so PIL perspective warp only computes the occupied region
    xs, ys = dst_pts[:, 0], dst_pts[:, 1]
    bx0 = max(0, int(math.floor(xs.min())) - 2)
    by0 = max(0, int(math.floor(ys.min())) - 2)
    bx1 = min(W, int(math.ceil(xs.max())) + 2)
    by1 = min(H, int(math.ceil(ys.max())) + 2)
    if bx1 <= bx0 or by1 <= by0:
        return dst_pts

    local_dst = [(float(px - bx0), float(py - by0)) for px, py in dst_pts]
    iw, ih = plane_rgba.size
    src_quad = [(0.0, 0.0), (float(iw), 0.0), (float(iw), float(ih)), (0.0, float(ih))]
    coeffs = solve_perspective_coeffs(src_quad, local_dst)

    warped = plane_rgba.transform(
        (bx1 - bx0, by1 - by0),
        Image.Transform.PERSPECTIVE,
        coeffs,
        Image.Resampling.BICUBIC,
    )
    if opacity < 0.99:
        r, g, b, a = warped.split()
        a = a.point(lambda p: int(p * opacity))
        warped = Image.merge("RGBA", (r, g, b, a))

    canvas.paste(warped, (bx0, by0), warped)
    return dst_pts


# ---------------- BACKGROUNDS & HELPERS ----------------
def make_light_bg() -> Image.Image:
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx, ny = xx / W, yy / H
    r = np.full((H, W), 248.5, dtype=np.float32)
    g = np.full((H, W), 249.5, dtype=np.float32)
    b = np.full((H, W), 251.5, dtype=np.float32)
    d1 = np.exp(-((nx - 0.18) ** 2 / 0.14 + (ny - 0.10) ** 2 / 0.16))
    r -= d1 * 7.0
    g -= d1 * 2.5
    b += d1 * 4.0
    d2 = np.exp(-((nx - 0.85) ** 2 / 0.16 + (ny - 0.88) ** 2 / 0.16))
    r += d2 * 3.0
    g += d2 * 1.0
    b -= d2 * 2.5
    arr = np.stack([np.clip(r, 0, 255), np.clip(g, 0, 255), np.clip(b, 0, 255)], axis=-1).astype(np.uint8)
    im = Image.fromarray(arr, "RGB")
    draw = ImageDraw.Draw(im)
    for gx in range(64, W, 64):
        for gy in range(64, H, 64):
            draw.point((gx, gy), fill=(216, 222, 232))
    return im


def make_dark_bg() -> Image.Image:
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    nx, ny = xx / W, yy / H
    d = np.exp(-((nx - 0.5) ** 2 / 0.16 + (ny - 0.5) ** 2 / 0.20))
    r = 10 + d * 14
    g = 15 + d * 20
    b = 30 + d * 42
    arr = np.stack([np.clip(r, 0, 255), np.clip(g, 0, 255), np.clip(b, 0, 255)], axis=-1).astype(np.uint8)
    return Image.fromarray(arr, "RGB")


LIGHT_BG = make_light_bg()
DARK_BG_IM = make_dark_bg()
ICON_CUT_ORIG = Image.open(ICON_CUT_PATH).convert("RGBA")
ICON_SOUND_ORIG = Image.open(ICON_SOUND_PATH).convert("RGBA")


def draw_centered_text(draw: ImageDraw.ImageDraw, cx: float, y: float, text: str, fnt, fill):
    bbox = draw.textbbox((0, 0), text, font=fnt)
    tw = bbox[2] - bbox[0]
    draw.text((cx - tw / 2, y), text, font=fnt, fill=fill)


def paste_icon_with_shadow(base: Image.Image, icon: Image.Image, cx: int, cy: int, scale: float = 1.0, alpha: float = 1.0):
    if scale <= 0.02 or alpha <= 0.02:
        return
    sz = max(8, int(round(icon.width * scale)))
    ic = icon.resize((sz, sz), Image.Resampling.LANCZOS) if sz != icon.width else icon.copy()
    if alpha < 0.99:
        r, g, b, a = ic.split()
        a = a.point(lambda p: int(p * alpha))
        ic = Image.merge("RGBA", (r, g, b, a))
    pad = 34
    sh = Image.new("RGBA", (sz + pad * 2, sz + pad * 2), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.rounded_rectangle((pad + 6, pad + 16, pad + sz - 6, pad + sz + 10), radius=int(sz * 0.22), fill=(15, 23, 42, int(30 * alpha)))
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    base.paste(sh, (cx - sz // 2 - pad, cy - sz // 2 - pad), sh)
    base.paste(ic, (cx - sz // 2, cy - sz // 2), ic)


def draw_spark(draw: ImageDraw.ImageDraw, cx: float, cy: float, r: float, fill):
    pts = [
        (cx, cy - r), (cx + r * 0.25, cy - r * 0.25),
        (cx + r, cy), (cx + r * 0.25, cy + r * 0.25),
        (cx, cy + r), (cx - r * 0.25, cy + r * 0.25),
        (cx - r, cy), (cx - r * 0.25, cy - r * 0.25),
    ]
    draw.polygon(pts, fill=fill)


def draw_floating_pill(base: Image.Image, box: tuple[int, int, int, int], radius: int, fill, outline=LINE, shadow_a: int = 24):
    x0, y0, x1, y1 = box
    pad = 36
    sh = Image.new("RGBA", (x1 - x0 + pad * 2, y1 - y0 + pad * 2), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.rounded_rectangle((pad, pad + 12, pad + x1 - x0, pad + y1 - y0 + 12), radius=radius, fill=(15, 23, 42, shadow_a))
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    base.paste(sh, (x0 - pad, y0 - pad), sh)
    d = ImageDraw.Draw(base)
    d.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=2)


def render_clip(filename: str, duration: float, frame_fn):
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
        t = f / FPS
        im = frame_fn(t, duration)
        proc.stdin.write(im.tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError(f"FFmpeg failed on {filename}")
    print(f"Rendered {filename} ({duration:.3f}s, {total_frames} frames)")


# ---------------- SCENE 1: FLOATING HOOK (3.75s = 2 bars @ 128 BPM) ----------------
def scene_01(t: float, dur: float) -> Image.Image:
    im = LIGHT_BG.copy()
    d = ImageDraw.Draw(im)

    # Floating dark terminal pill pops with Samba spring bounce, then glides up cleanly on Bar 1 Beat 4
    p_in = ease_out_back(t / 0.42, 1.2)
    p_up = ease_in_out((t - 1.35) / 0.50)
    term_y = int(lerp(460, 395, p_in) - lerp(0, 175, p_up))
    term_alpha = clamp01((t / 0.22) * (1.0 - 0.72 * p_up))

    cmd = 'ffmpeg -filter_complex "[0:v]trim=1.2:4.8,setpts=PTS-STARTPTS[v0];overlay..."'
    chars = int(clamp01(t / 1.15) * len(cmd))
    if term_alpha > 0.04:
        fill_c = blend_rgb(BG_LIGHT, DARK_GLASS, term_alpha)
        draw_floating_pill(im, (340, term_y, 1580, term_y + 112), 20, fill_c, blend_rgb(BG_LIGHT, (45, 58, 86), term_alpha), int(26 * term_alpha))
        d = ImageDraw.Draw(im)
        for idx, col in enumerate((RED, AMBER, GREEN)):
            d.ellipse((368 + idx * 20, term_y + 19, 379 + idx * 20, term_y + 30), fill=blend_rgb(fill_c, col, 0.9))
        shown = cmd[:chars] + ("_" if int(t * 8) % 2 == 0 and t < 1.4 else "")
        d.text((372, term_y + 52), "$ " + shown, font=F_MONO_SM, fill=blend_rgb(fill_c, (215, 224, 238), 0.95))

    # Beat 4 -> Bar 2 Beat 1 (1.875s): crisp spring typographic punch!
    p1 = ease_out_back((t - 1.406) / 0.42, 1.1)
    if t >= 1.406:
        y1 = int(lerp(525, 448, p1))
        draw_centered_text(d, W / 2, y1, "AI 已经会剪视频了。", F_CN_XL, blend_rgb(BG_LIGHT, INK, clamp01((t - 1.406) / 0.22)))

    # Syncopated Samba hit at Bar 2 Beat 2.5 (2.34s)
    p2 = ease_out_back((t - 2.34) / 0.42, 1.2)
    if t >= 2.34:
        y2 = int(lerp(640, 566, p2))
        draw_centered_text(d, W / 2, y2, "只是你看不见，也改不动。", F_CN_XL, blend_rgb(BG_LIGHT, BLUE, clamp01((t - 2.34) / 0.22)))

    p3 = ease_out_expo((t - 2.65) / 0.45)
    if p3 > 0.01:
        draw_centered_text(d, W / 2, 702, "AI CAN EDIT VIDEO.  YOU JUST CAN'T SEE IT.", F_EYE, blend_rgb(BG_LIGHT, MUTED, p3))

    return im


# ---------------- SCENE 2: FLOATING CERAMIC TWINS (2.8125s = 6 beats) ----------------
def scene_02(t: float, dur: float) -> Image.Image:
    im = LIGHT_BG.copy()
    d = ImageDraw.Draw(im)

    # Snappy spring burst from center on Beat 1
    p_ic = ease_out_back(t / 0.58, 1.35)
    spread = int(lerp(30, 215, p_ic))
    float_bob = math.sin(t * 4.5) * 6.0

    ic_cut = ICON_CUT_ORIG.resize((226, 226), Image.Resampling.LANCZOS)
    ic_snd = ICON_SOUND_ORIG.resize((226, 226), Image.Resampling.LANCZOS)

    p_conn = ease_out_expo((t - 0.28) / 0.35)
    if p_conn > 0.01:
        lw = int(175 * p_conn)
        d.line((W // 2 - lw, 392, W // 2 + lw, 392), fill=blend_rgb(BG_LIGHT, LINE, p_conn), width=3)
        draw_floating_pill(im, (W // 2 - 48, 368, W // 2 + 48, 416), 24, WHITE, LINE, 16)
        d = ImageDraw.Draw(im)
        draw_centered_text(d, W / 2, 378, "{ }", F_MONO_B, BLUE)

    paste_icon_with_shadow(im, ic_cut, W // 2 - spread, int(392 + float_bob), scale=lerp(0.75, 1.0, clamp01(p_ic)), alpha=clamp01(t / 0.20))
    paste_icon_with_shadow(im, ic_snd, W // 2 + spread, int(392 - float_bob), scale=lerp(0.75, 1.0, clamp01(p_ic)), alpha=clamp01(t / 0.20))

    d = ImageDraw.Draw(im)
    p_txt = ease_out_back((t - 0.468) / 0.48, 1.15)
    if t >= 0.468:
        a = clamp01((t - 0.468) / 0.24)
        draw_centered_text(d, W // 2 - spread, 526, "JsonCut", F_EN_MD, blend_rgb(BG_LIGHT, INK, a))
        draw_centered_text(d, W // 2 + spread, 526, "JsonSound", F_EN_MD, blend_rgb(BG_LIGHT, INK, a))

    p_head = ease_out_back((t - 0.9375) / 0.52, 1.2)
    if t >= 0.9375:
        a = clamp01((t - 0.9375) / 0.24)
        y = int(lerp(700, 628, p_head))
        draw_centered_text(d, W / 2, y, "一纸 JSON，音画共生", F_CN_XL, blend_rgb(BG_LIGHT, INK, a))
        draw_centered_text(d, W / 2, y + 114, "JSONCUT  ×  JSONSOUND  ·  PRECISION AI SUITE", F_EYE, blend_rgb(BG_LIGHT, MUTED, a))

    return im


# ---------------- REAL UI + LIVE FOOTAGE + SCREEN STUDIO CURSOR + 3D TYPOGRAPHY ----------------
_REAL_CACHE: dict[str, object] = {}


def _load_real_assets():
    if _REAL_CACHE:
        return _REAL_CACHE
    jc_insp = Image.open(CAP_DIR / "real_jc_inspector.png").convert("RGBA")
    jc_tall = Image.open(CAP_DIR / "real_jc_inspector_tall.png").convert("RGBA")
    jc_notes = Image.open(CAP_DIR / "real_jc_notes.png").convert("RGBA")
    js_listen = Image.open(CAP_DIR / "real_jsonsound_listen.png").convert("RGBA")
    js_arr = Image.open(CAP_DIR / "real_jsonsound_arr.png").convert("RGBA")

    # Patch crisp green "实时热同步" badge from jc_insp onto tall & notes so never shows "重连中"
    badge = jc_insp.crop((675, 10, 895, 64))
    jc_tall.paste(badge, (675, 10))
    jc_notes.paste(badge, (675, 10))

    # Load real moving 窗台.mp4 frames (115 frames @ 30fps -> 3.8s of real sunlight + floating dust motes!)
    wf_dir = CAP_DIR / "window_frames"
    wf_paths = sorted(wf_dir.glob("f_*.jpg"))
    wf_frames = [np.asarray(Image.open(p).convert("RGB").resize((960, 540), Image.Resampling.LANCZOS), dtype=np.float32) for p in wf_paths]

    # Rounded mask for 960x540 preview canvas
    mask_960 = Image.new("L", (960, 540), 0)
    ImageDraw.Draw(mask_960).rounded_rectangle((0, 0, 959, 539), radius=18, fill=255)

    # Pre-build crisp mini filmstrip tiles for timeline (from 窗台 + 灯塔!)
    lh_im = Image.open(CAP_DIR / "_real_lighthouse.png").convert("RGB").resize((76, 44), Image.Resampling.LANCZOS)
    win_tiles = [Image.fromarray(wf_frames[min(len(wf_frames) - 1, i * 16)].astype(np.uint8)).resize((76, 44), Image.Resampling.LANCZOS) for i in range(8)]

    _REAL_CACHE.update({
        "jc_insp": jc_insp,
        "jc_tall": jc_tall,
        "jc_notes": jc_notes,
        "js_listen": js_listen,
        "js_arr": js_arr,
        "wf": wf_frames,
        "mask_960": mask_960,
        "win_tiles": win_tiles,
        "lh_tile": lh_im,
    })
    return _REAL_CACHE


def get_graded_window_frame(t: float, grade: str = "original", blend_from: str | None = None, blend_t: float = 1.0) -> Image.Image:
    """Return a real 960x540 frame of 窗台.mp4 with real-time filter grading."""
    assets = _load_real_assets()
    frames = assets["wf"]
    idx = int(t * FPS) % len(frames)
    arr = frames[idx]

    def apply_grade(a: np.ndarray, g: str) -> np.ndarray:
        if g == "warm":
            out = a.copy()
            out[:, :, 0] = np.clip(out[:, :, 0] * 1.12 + 8, 0, 255)
            out[:, :, 1] = np.clip(out[:, :, 1] * 1.03 + 3, 0, 255)
            out[:, :, 2] = np.clip(out[:, :, 2] * 0.80, 0, 255)
            return out
        if g == "cinema":
            # Crisp teal-orange cinema contrast + subtle lens vignette
            out = (a - 118.0) * 1.24 + 114.0
            # Push shadows cool teal, highlights warm amber
            lum = (0.299 * a[:, :, 0] + 0.587 * a[:, :, 1] + 0.114 * a[:, :, 2]) / 255.0
            sh = np.clip(1.0 - lum * 1.6, 0.0, 1.0)
            hi = np.clip((lum - 0.45) * 1.8, 0.0, 1.0)
            out[:, :, 0] += hi * 16.0 - sh * 18.0
            out[:, :, 1] += hi * 4.0 + sh * 4.0
            out[:, :, 2] += sh * 26.0 - hi * 14.0
            yy, xx = np.mgrid[0:540, 0:960].astype(np.float32)
            vig = 1.0 - 0.28 * (((xx - 480) / 560) ** 2 + ((yy - 270) / 340) ** 2)
            out *= vig[:, :, None]
            return np.clip(out, 0, 255)
        return a

    g_cur = apply_grade(arr, grade)
    if blend_from and blend_t < 0.99:
        g_prev = apply_grade(arr, blend_from)
        bt = ease_out_expo(blend_t)
        g_cur = g_prev * (1.0 - bt) + g_cur * bt
    return Image.fromarray(g_cur.astype(np.uint8), "RGB")


def composite_real_video_into_jc(ui: Image.Image, t: float, stage_xy: tuple[int, int], grade: str = "original",
                                 blend_from: str | None = None, blend_t: float = 1.0,
                                 show_pin: bool = False, pin_pop: float = 1.0, pin_ripple: float = 0.0,
                                 show_subtitle: bool = True, filmstrip_y: int | None = None):
    """Composite live 窗台.mp4 footage inside the exact real JsonCut preview stage + optional filmstrip."""
    assets = _load_real_assets()
    sx, sy = stage_xy
    frame = get_graded_window_frame(t, grade, blend_from, blend_t)
    # Draw optional clean bottom subtitle over real video
    if show_subtitle:
        fd = ImageDraw.Draw(frame, "RGBA")
        fd.rounded_rectangle((280, 446, 680, 504), radius=14, fill=(15, 23, 42, 148))
        draw_centered_text(fd, 480, 456, "一纸 JSON，所见即所得", F_CN_SM, (255, 255, 255, 245))
    # Draw real Spatial Pin 1 onto the sunlit glass vase if active
    if show_pin and pin_pop > 0.02:
        fd = ImageDraw.Draw(frame, "RGBA")
        px, py = 468, 306
        if pin_ripple > 0.01:
            rr = int(20 + pin_ripple * 72)
            ra = int(220 * (1.0 - pin_ripple))
            fd.ellipse((px - rr, py - rr, px + rr, py + rr), outline=(37, 99, 235, ra), width=4)
        pr = int(21 * pin_pop)
        if pr > 4:
            fd.ellipse((px - pr, py - pr, px + pr, py + pr), fill=(37, 99, 235, 255), outline=(255, 255, 255, 255), width=4)
            if pin_pop > 0.6:
                draw_centered_text(fd, px, py - 14, "1", F_MONO_B, (255, 255, 255, 255))
    ui.paste(frame, (sx, sy), assets["mask_960"])

    # Subtle real filmstrip tiles inside timeline video clips if visible
    if filmstrip_y is not None:
        # Clip 1: x in [242, 822], Clip 2: x in [852, 1420]
        strip_a = Image.new("RGBA", (ui.width, ui.height), (0, 0, 0, 0))
        for i, tile in enumerate(assets["win_tiles"]):
            tx = 248 + i * 74
            if tx + 72 < 830:
                t_rgba = tile.convert("RGBA")
                r, g, b, _ = t_rgba.split()
                a = Image.new("L", t_rgba.size, 82)
                strip_a.paste(Image.merge("RGBA", (r, g, b, a)), (tx, filmstrip_y))
        lh = assets["lh_tile"].convert("RGBA")
        r, g, b, _ = lh.split()
        lh_soft = Image.merge("RGBA", (r, g, b, Image.new("L", lh.size, 82)))
        for i in range(7):
            tx = 860 + i * 78
            if tx + 74 < 1425:
                strip_a.paste(lh_soft, (tx, filmstrip_y))
        ui.alpha_composite(strip_a)


def round_window_surface(im: Image.Image, radius: int = 28) -> Image.Image:
    """Apply crisp macOS/Win11 rounded window corners + ceramic hairline rim."""
    w, h = im.size
    out = im.copy()
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w - 1, h - 1), radius=radius, fill=255)
    out.putalpha(mask)
    d = ImageDraw.Draw(out)
    d.rounded_rectangle((1, 1, w - 2, h - 2), radius=radius, outline=(203, 213, 225, 255), width=3)
    return out


def draw_screen_cursor(im: Image.Image, x: float, y: float, click_p: float = 0.0, scale: float = 1.45):
    """Draw a razor-sharp Screen Studio macOS cursor + true translucent click ripple via alpha_composite."""
    ov = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    if 0.0 < click_p < 1.0:
        rr = int(14 + click_p * 52 * scale)
        ra = int(215 * (1.0 - click_p))
        d.ellipse(
            (x - rr, y - rr, x + rr, y + rr),
            fill=(37, 99, 235, int(ra * 0.16)),
            outline=(37, 99, 235, ra),
            width=4,
        )
        # Inner crisp secondary ring
        rr2 = int(6 + click_p * 28 * scale)
        d.ellipse((x - rr2, y - rr2, x + rr2, y + rr2), outline=(37, 99, 235, int(ra * 0.55)), width=2)

    # Classic crisp macOS pointer polygon scaled cleanly
    pts_base = [
        (0.0, 0.0), (0.0, 32.0), (7.6, 25.0), (13.4, 37.5),
        (18.2, 35.2), (12.4, 22.8), (22.8, 22.8),
    ]
    press = 1.0 - 0.16 * math.sin(clamp01(click_p * 2.8) * math.pi) if click_p > 0 else 1.0
    sc = scale * press
    sh_pts = [(x + px * sc + 3, y + py * sc + 5) for px, py in pts_base]
    fg_pts = [(x + px * sc, y + py * sc) for px, py in pts_base]
    d.polygon(sh_pts, fill=(15, 23, 42, 72))
    d.polygon(fg_pts, fill=(255, 255, 255, 255))
    d.line(fg_pts + [fg_pts[0]], fill=(255, 255, 255, 255), width=int(5 * scale), joint="curve")
    d.polygon(fg_pts, fill=(15, 23, 42, 255))
    im.alpha_composite(ov)


def make_3d_title_plane(eyebrow: str, headline: str, accent=BLUE, width: int = 1280, height: int = 160) -> Image.Image:
    """Create a transparent RGBA typography surface meant to be projected into the exact 3D camera plane."""
    im = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    draw_centered_text(d, width / 2, 12, eyebrow, F_CN_XS, (*accent, 245))
    draw_centered_text(d, width / 2, 50, headline, F_CN_LG, (*INK, 255))
    return im


def eval_cursor_path(t: float, waypoints: list[tuple[float, float, float]]) -> tuple[float, float]:
    """Evaluate smoothly eased cursor coordinates across [(time, x, y), ...]."""
    if t <= waypoints[0][0]:
        return waypoints[0][1], waypoints[0][2]
    for i in range(len(waypoints) - 1):
        t0, x0, y0 = waypoints[i]
        t1, x1, y1 = waypoints[i + 1]
        if t <= t1:
            u = ease_in_out((t - t0) / max(1e-4, t1 - t0))
            return lerp(x0, x1, u), lerp(y0, y1, u)
    return waypoints[-1][1], waypoints[-1][2]


# ---------------- SCENE 3: FIXED-ANGLE MACRO 3D — REAL JSONCUT + BACKEND JSON + CURSOR (3.75s) ----------------
def make_s3_json_plane(dur_val: float, speed_val: float, hi_dur: bool, hi_spd: bool) -> Image.Image:
    pw, ph = 860, 560
    im = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((0, 0, pw - 1, ph - 1), radius=26, fill=(15, 23, 42, 244), outline=(59, 130, 246, 175), width=3)
    d.line((28, 62, pw - 28, 62), fill=(38, 52, 82, 210), width=2)
    d.text((32, 20), "BACKEND  ·  project.json", font=F_MONO_B, fill=(147, 197, 253, 255))
    d.rounded_rectangle((pw - 182, 15, pw - 24, 47), radius=15, fill=(37, 99, 235, 72), outline=(59, 130, 246, 190), width=1)
    d.text((pw - 165, 21), "AGY / Claude", font=F_MONO_SM, fill=(191, 219, 254, 255))

    lines = [
        ('{', (148, 163, 184), False),
        ('  "meta": { "1920x1080", "fps": 30 },', (148, 163, 184), False),
        ('  "tracks": [{', (148, 163, 184), False),
        ('    "id": "c_win",', (226, 232, 240), False),
        ('    "name": "01 窗台晨光",', (226, 232, 240), False),
        (f'    "duration": {dur_val:.2f},', (96, 165, 250) if hi_dur else (226, 232, 240), hi_dur),
        (f'    "speed": {speed_val:.2f},', (52, 211, 153) if hi_spd else (226, 232, 240), hi_spd),
        ('    "trimStart": 1.80', (148, 163, 184), False),
        ('  }]', (148, 163, 184), False),
        ('}', (148, 163, 184), False),
    ]
    for i, (txt, col, hi) in enumerate(lines):
        cy = 84 + i * 44
        if hi:
            d.rounded_rectangle((24, cy - 4, pw - 24, cy + 34), radius=10, fill=(37, 99, 235, 68))
        f_use = F_CN_XS if "窗台" in txt else F_MONO
        d.text((38, cy), txt, font=f_use, fill=(*col, 255))
    return im


def scene_03(t: float, dur: float) -> Image.Image:
    im = LIGHT_BG.copy()
    assets = _load_real_assets()

    # LOCKED poised 3D angle (ZERO dizzying yaw swing!) + subtle luxury macro dolly-in
    yaw, pitch, roll = -0.13, 0.10, -0.008
    cam_z = lerp(1640.0, 1555.0, ease_in_out(t / dur))

    # Synchronized edits driven by Screen Studio cursor:
    # 1) 0.90s -> 1.85s: drag Rolling Edit seam on timeline -> duration 4.20 -> 4.95
    drag_p = ease_in_out(clamp01((t - 0.95) / 0.85))
    dur_val = lerp(4.20, 4.95, drag_p)
    hi_dur = 0.85 < t < 2.10

    # 2) 2.55s: click 1.5x speed pill in Inspector -> speed 1.00 -> 1.50
    spd_clicked = t >= 2.55
    speed_val = 1.50 if spd_clicked else 1.00
    hi_spd = t >= 2.50

    # Build LIVE real JsonCut UI surface (2400x1440) with moving 窗台.mp4 footage!
    ui = assets["jc_insp"].copy()
    composite_real_video_into_jc(
        ui, t * speed_val, (492, 246), grade="original",
        show_pin=False, show_subtitle=True, filmstrip_y=1148,
    )
    ud = ImageDraw.Draw(ui, "RGBA")

    # Live Rolling Edit seam feedback on real timeline (x = 845 -> 928) — no duplicate playhead!
    seam_x = int(lerp(845, 928, drag_p))
    if t > 0.70:
        ud.rounded_rectangle((seam_x - 6, 1134, seam_x + 6, 1212), radius=6, fill=(37, 99, 235, 240))
        ud.rounded_rectangle((seam_x - 38, 1092, seam_x + 38, 1126), radius=10, fill=(15, 23, 42, 235))
        draw_centered_text(ud, seam_x, 1097, f"{dur_val:.1f}s", F_MONO_SM, (255, 255, 255, 255))

    # Live Inspector 1.5x speed pill activation when cursor clicks it at 2.55s!
    if spd_clicked:
        ud.rounded_rectangle((2134, 835, 2210, 873), radius=10, fill=(248, 250, 252, 255), outline=(226, 232, 240, 255), width=2)
        draw_centered_text(ud, 2172, 842, "1×", F_MONO_SM, (71, 85, 105, 255))
        ud.rounded_rectangle((2219, 835, 2295, 873), radius=10, fill=(17, 24, 39, 255))
        draw_centered_text(ud, 2257, 842, "1.5×", F_MONO_SM, (255, 255, 255, 255))

    # Screen Studio animated mouse cursor moving across real JsonCut UI!
    cx_u, cy_u = eval_cursor_path(t, [
        (0.00, 980, 560),
        (0.85, 845, 1172),   # arrive at Rolling Edit seam
        (0.95, 845, 1172),   # click!
        (1.80, 928, 1172),   # drag seam smoothly right!
        (2.48, 2256, 854),   # glide to Inspector 1.5x pill
        (3.75, 2248, 848),   # settle gently
    ])
    click_p = 0.0
    if 0.90 <= t < 1.38:
        click_p = (t - 0.90) / 0.48
    elif 2.55 <= t < 3.05:
        click_p = (t - 2.55) / 0.50
    draw_screen_cursor(ui, cx_u, cy_u, click_p=click_p, scale=1.60)
    ui_round = round_window_surface(ui, 30)

    # 1. Composite BACKEND project.json dark-glass plane peeking cleanly on left-rear
    back_center = (-535.0, 120.0, -145.0)
    front_center = (145.0, 96.0, 55.0)
    json_plane = make_s3_json_plane(dur_val, speed_val, hi_dur, hi_spd)
    composite_3d_plane(im, json_plane, back_center, 740, 480, yaw, pitch, roll,
                       opacity=clamp01(t / 0.25), shadow_alpha=0.20, cy=575, cam_z=cam_z)

    # 2. Glowing precision Z-axis laser connectors bridging Backend JSON -> Real JsonCut UI
    d = ImageDraw.Draw(im)
    for idx, ay in enumerate((-120.0, 20.0, 150.0)):
        p_b = project_3d(np.array([[back_center[0] + 220, back_center[1] + ay, back_center[2]]]), yaw, pitch, roll, cam_z=cam_z, cy=575)[0]
        p_f = project_3d(np.array([[front_center[0] - 580, front_center[1] + ay, front_center[2]]]), yaw, pitch, roll, cam_z=cam_z, cy=575)[0]
        d.line((p_b[0], p_b[1], p_f[0], p_f[1]), fill=blend_rgb(BG_LIGHT, BLUE, 0.55), width=2)
        sp = ((t * 1.4) + idx * 0.33) % 1.0
        d.ellipse((lerp(p_b[0], p_f[0], sp) - 5, lerp(p_b[1], p_f[1], sp) - 5,
                   lerp(p_b[0], p_f[0], sp) + 5, lerp(p_b[1], p_f[1], sp) + 5), fill=BLUE)

    # 3. Composite HUGE REAL JsonCut UI floating cleanly in front (100% framed including right Inspector!)
    composite_3d_plane(im, ui_round, front_center, 1340, 804, yaw, pitch, roll,
                       opacity=clamp01(t / 0.22), shadow_offset_z=-90.0, shadow_alpha=0.22, cy=575, cam_z=cam_z)

    # 4. 3D Perspective Title aligned to EXACT same camera plane (100% safely inside top frame!)
    title_3d = make_3d_title_plane("REAL-TIME SYNC  ·  前端所见，即后端代码", "拖一下时间轴，JSON 毫秒级同步", BLUE)
    composite_3d_plane(im, title_3d, (55.0, -408.0, 85.0), 1120, 140, yaw, pitch, roll,
                       opacity=clamp01(t / 0.30), shadow_offset_z=-20.0, shadow_alpha=0.05, cy=575, cam_z=cam_z)
    return im


# ---------------- SCENE 4: SLOW MACRO REAL FOOTAGE + REAL UI + 3D SUBTITLES (3.75s = 2 calm bars) ----------------
def scene_04(t: float, dur: float) -> Image.Image:
    im = LIGHT_BG.copy()
    assets = _load_real_assets()

    if t < 1.875:
        # ---- BAR 1 (0.00s -> 1.875s): REAL Spatial Pin on REAL 窗台.mp4 Footage ----
        lt = t
        # Calm locked 3D macro angle (ZERO dizzying yaw swing!) + silky slow push-in
        yaw, pitch, roll = 0.085, 0.075, 0.005
        cam_z = lerp(1520.0, 1445.0, ease_in_out(lt / 1.875))

        ui = assets["jc_notes"].copy()
        pin_clicked = lt >= 0.82
        pin_pop = ease_out_back((lt - 0.82) / 0.36, 1.35) if pin_clicked else 0.0
        pin_rip = clamp01((lt - 0.82) / 0.72) if pin_clicked else 0.0
        composite_real_video_into_jc(
            ui, lt, (492, 246), grade="original",
            show_pin=pin_clicked, pin_pop=pin_pop, pin_ripple=pin_rip,
            show_subtitle=False, filmstrip_y=1148,
        )
        # Illuminate the real first AI 批注 card on the right when pin drops!
        if pin_clicked:
            ud = ImageDraw.Draw(ui, "RGBA")
            ga = int(235 * clamp01((lt - 0.82) / 0.25))
            ud.rounded_rectangle((1965, 340, 2378, 456), radius=14, outline=(37, 99, 235, ga), width=5)

        # Animated Screen Studio cursor gliding deliberately onto sunlit glass vase (x=960, y=552)
        cx_u, cy_u = eval_cursor_path(lt, [
            (0.00, 1320, 740),
            (0.78, 960, 552),   # arrive right on the glass vase!
            (1.15, 960, 552),   # pause cleanly on pin
            (1.875, 2120, 405), # glide over to highlight the generated AI 批注 card
        ])
        click_p = (lt - 0.82) / 0.50 if 0.82 <= lt < 1.32 else 0.0
        draw_screen_cursor(ui, cx_u, cy_u, click_p=click_p, scale=1.70)

        # Tight macro crop (fills ~86% viewport cleanly, ZERO clipping!)
        macro = round_window_surface(ui.crop((410, 100, 2400, 1080)), 30)  # 1990 x 980
        composite_3d_plane(im, macro, (0.0, 86.0, 55.0), 1480, 728, yaw, pitch, roll,
                           opacity=clamp01(lt / 0.18), shadow_offset_z=-80.0, shadow_alpha=0.22, cy=575, cam_z=cam_z)

        # 3D Perspective Subtitle floating in the EXACT same 3D camera plane (100% framed!)
        t3d = make_3d_title_plane("01 · SPATIAL PIN ON REAL FOOTAGE", "点哪标哪，画面坐标直写 JSON", BLUE)
        composite_3d_plane(im, t3d, (0.0, -392.0, 95.0), 1140, 145, yaw, pitch, roll,
                           opacity=clamp01(lt / 0.24), shadow_offset_z=-20.0, shadow_alpha=0.05, cy=575, cam_z=cam_z)
    else:
        # ---- BAR 2 (1.875s -> 3.75s): REAL Filter Cards Live-Grading REAL 窗台.mp4 Footage ----
        lt = t - 1.875
        # Calm locked mirrored 3D macro angle + silky slow push-in
        yaw, pitch, roll = -0.085, 0.075, -0.005
        cam_z = lerp(1520.0, 1445.0, ease_in_out(lt / 1.875))

        ui = assets["jc_tall"].copy()
        if lt < 0.55:
            grade, b_from, b_t = "original", None, 1.0
            active_card = "orig"
        elif lt < 1.25:
            grade, b_from, b_t = "warm", "original", (lt - 0.55) / 0.25
            active_card = "warm"
        else:
            grade, b_from, b_t = "cinema", "warm", (lt - 1.25) / 0.25
            active_card = "cinema"

        composite_real_video_into_jc(
            ui, t, (492, 516), grade=grade, blend_from=b_from, blend_t=b_t,
            show_pin=False, show_subtitle=False,
        )
        # Update active visual filter card highlight cleanly on the REAL 8-card grid!
        ud = ImageDraw.Draw(ui, "RGBA")
        if active_card != "orig":
            ud.rounded_rectangle((1969, 1148, 2167, 1198), radius=10, fill=(255, 255, 255, 255), outline=(226, 232, 240, 255), width=2)
            ud.ellipse((1985, 1166, 1999, 1180), fill=(148, 163, 184, 255))
            ud.text((2010, 1160), "原片", font=F_CN_XS, fill=(51, 65, 85, 255))
            if active_card == "warm":
                ud.rounded_rectangle((1969, 1208, 2167, 1258), radius=10, fill=(17, 24, 39, 255), outline=(37, 99, 235, 255), width=3)
                ud.ellipse((1985, 1226, 1999, 1240), fill=(245, 158, 11, 255))
                ud.text((2010, 1220), "暖色胶片", font=F_CN_XS, fill=(255, 255, 255, 255))
            elif active_card == "cinema":
                ud.rounded_rectangle((2177, 1148, 2375, 1198), radius=10, fill=(17, 24, 39, 255), outline=(37, 99, 235, 255), width=3)
                ud.ellipse((2193, 1166, 2207, 1180), fill=(59, 130, 246, 255))
                ud.text((2218, 1160), "电影质感", font=F_CN_XS, fill=(255, 255, 255, 255))

        cx_u, cy_u = eval_cursor_path(lt, [
            (0.00, 1820, 960),
            (0.50, 2068, 1233),  # arrive at 暖色胶片 card
            (0.75, 2068, 1233),
            (1.20, 2276, 1173),  # glide to 电影质感 card
            (1.875, 2270, 1170),
        ])
        click_p = 0.0
        if 0.55 <= lt < 1.00:
            click_p = (lt - 0.55) / 0.45
        elif 1.25 <= lt < 1.72:
            click_p = (lt - 1.25) / 0.47
        draw_screen_cursor(ui, cx_u, cy_u, click_p=click_p, scale=1.70)

        # Tight macro crop showcasing REAL moving video + ALL 8 REAL Visual Filter Cards 100% inside frame!
        macro = round_window_surface(ui.crop((410, 450, 2400, 1460)), 30)  # 1990 x 1010
        composite_3d_plane(im, macro, (0.0, 86.0, 55.0), 1460, 741, yaw, pitch, roll,
                           opacity=clamp01(lt / 0.18), shadow_offset_z=-80.0, shadow_alpha=0.22, cy=575, cam_z=cam_z)

        # 3D Perspective Subtitle floating in the EXACT same 3D camera plane (100% framed!)
        t3d = make_3d_title_plane("02 · VISUAL FILTER CARDS · LIVE PROXY", "卡片一键调色，零 FFmpeg 语法", BLUE)
        composite_3d_plane(im, t3d, (0.0, -392.0, 95.0), 1140, 145, yaw, pitch, roll,
                           opacity=clamp01(lt / 0.24), shadow_offset_z=-20.0, shadow_alpha=0.05, cy=575, cam_z=cam_z)

    return im


# ---------------- SCENE 5: 100% REAL JSONSOUND UI — 听音 + 编曲 (2.8125s = 6 beats) ----------------
def scene_05(t: float, dur: float) -> Image.Image:
    im = LIGHT_BG.copy()
    assets = _load_real_assets()

    # LOCKED poised 3D macro angle (ZERO dizzying spinning!) + subtle macro zoom-in
    yaw, pitch, roll = 0.10, 0.085, 0.006
    cam_z = lerp(1600.0, 1515.0, ease_in_out(t / dur))

    # Smooth 3D depth transition at Beat 3 (1.406s): Real 听音 -> Real 编曲!
    sw = ease_in_out(clamp01((t - 1.28) / 0.42))

    # --- Layer A: 100% REAL JsonSound 听音 UI (2400x1440) ---
    ui_l = assets["js_listen"].copy()
    # Translucent cobalt beat-scan highlight beam sweeping smoothly across real spectrogram!
    beam = Image.new("RGBA", ui_l.size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(beam)
    sweep_x = int(lerp(1160, 2120, clamp01(t / 1.85)))
    bd.rectangle((sweep_x - 24, 204, sweep_x + 4, 1368), fill=(37, 99, 235, 28))
    bd.line((sweep_x, 204, sweep_x, 1368), fill=(37, 99, 235, 195), width=4)
    ui_l.alpha_composite(beam)

    cx_l, cy_l = eval_cursor_path(t, [
        (0.00, 1640, 1140),
        (0.68, 1248, 72),
        (1.50, 1280, 96),
    ])
    clk_l = (t - 0.72) / 0.45 if 0.72 <= t < 1.17 else 0.0
    if sw < 0.7:
        draw_screen_cursor(ui_l, cx_l, cy_l, click_p=clk_l, scale=1.60)
    ui_l_round = round_window_surface(ui_l, 30)

    # --- Layer B: 100% REAL JsonSound 编曲 UI (2400x1440) ---
    ui_a = assets["js_arr"].copy()
    # Composite live mini 窗台.mp4 video preview into JsonSound 编曲's real video monitor box!
    mini_vid = get_graded_window_frame(t, "original").resize((298, 158), Image.Resampling.LANCZOS)
    mv_mask = Image.new("L", (298, 158), 0)
    ImageDraw.Draw(mv_mask).rounded_rectangle((0, 0, 297, 157), radius=12, fill=255)
    ui_a.paste(mini_vid, (36, 132), mv_mask)

    beam2 = Image.new("RGBA", ui_a.size, (0, 0, 0, 0))
    bd2 = ImageDraw.Draw(beam2)
    arr_px = int(lerp(520, 1620, clamp01((t - 1.25) / 1.56)))
    bd2.rectangle((arr_px - 22, 318, arr_px + 4, 1326), fill=(37, 99, 235, 26))
    bd2.line((arr_px, 318, arr_px, 1326), fill=(37, 99, 235, 195), width=4)
    ui_a.alpha_composite(beam2)

    cx_a, cy_a = eval_cursor_path(t - 1.35, [
        (0.00, 760, 620),
        (0.55, 688, 272),   # click 画面卡点 pill (62.1 星图仪亮起)!
        (1.35, 1180, 560),  # glide smoothly along piano-roll melody
    ])
    clk_a = (t - 1.92) / 0.45 if 1.92 <= t < 2.37 else 0.0
    if sw > 0.2:
        draw_screen_cursor(ui_a, cx_a, cy_a, click_p=clk_a, scale=1.60)
    ui_a_round = round_window_surface(ui_a, 30)

    # Painter's order: draw receding plane first, active hero plane huge in front!
    if sw < 0.99:
        l_z = lerp(60.0, -190.0, sw)
        l_x = lerp(0.0, -230.0, sw)
        l_op = clamp01(t / 0.22) * lerp(1.0, 0.40, sw)
        composite_3d_plane(im, ui_l_round, (l_x, 90.0, l_z), 1380, 828, yaw, pitch, roll,
                           opacity=l_op, shadow_offset_z=-80.0, shadow_alpha=0.20, cy=575, cam_z=cam_z)

    if sw > 0.01:
        a_z = lerp(-140.0, 70.0, sw)
        a_x = lerp(210.0, 28.0, sw)
        a_y = lerp(130.0, 90.0, sw)
        composite_3d_plane(im, ui_a_round, (a_x, a_y, a_z), 1380, 828, yaw, pitch, roll,
                           opacity=sw, shadow_offset_z=-90.0, shadow_alpha=0.22, cy=575, cam_z=cam_z)

    # 3D Perspective Title aligned in the EXACT same 3D camera plane (100% safely inside frame!)
    sub_lbl = "JSONSOUND · 实拍听音节拍分析" if sw < 0.5 else "JSONSOUND · 实拍分层编曲与画面卡点"
    t3d = make_3d_title_plane(sub_lbl, "每一拍重音，精准落格", BLUE)
    composite_3d_plane(im, t3d, (0.0, -408.0, 95.0), 1140, 145, yaw, pitch, roll,
                       opacity=clamp01(t / 0.25), shadow_offset_z=-20.0, shadow_alpha=0.05, cy=575, cam_z=cam_z)
    return im


# ---------------- SCENE 6: CHOREOGRAPHED FLOATING CLOSED LOOP (2.8125s = 6 beats) ----------------
def scene_06(t: float, dur: float) -> Image.Image:
    im = LIGHT_BG.copy()
    d = ImageDraw.Draw(im)

    draw_centered_text(d, W / 2, 56, "THE CLOSED CREATIVE LOOP  ·  双向创作闭环", F_CN_XS, BLUE)
    draw_centered_text(d, W / 2, 100, "以乐剪画，以画配乐", F_CN_LG, INK)

    nodes = [
        (280, 505, "AGY / Claude", "写代码 & 改 JSON", INK),
        (730, 505, "project.json", "单一真相源协议", BLUE),
        (1190, 385, "JsonCut", "可视化微调 & 出片", RED),
        (1190, 625, "JsonSound", "听音卡点 & 原创编曲", GREEN),
        (1640, 505, "MP4 / CapCut", "一键母带或精修", INK),
    ]
    edges = [
        ((412, 505), (598, 505), BLUE),
        ((862, 472), (1056, 400), RED),
        ((862, 538), (1056, 610), GREEN),
        ((1190, 456), (1190, 554), BLUE),
        ((1324, 400), (1508, 480), INK),
        ((1324, 610), (1508, 530), GREEN),
    ]

    # STRICT 3-STAGE CHOREOGRAPHY:
    # Stage 1 (0.00 - 0.55s): All floating nodes spring into place first!
    # Stage 2 (0.55 - 0.95s): Precision rails draw cleanly from node to node!
    # Stage 3 (0.95s+): ONLY AFTER every node & rail is complete do luminous pulses launch!
    rail_prog = ease_out_expo((t - 0.55) / 0.40)
    if t >= 0.55:
        for p0, p1, col in edges:
            ex = lerp(p0[0], p1[0], rail_prog)
            ey = lerp(p0[1], p1[1], rail_prog)
            d.line((p0[0], p0[1], ex, ey), fill=LINE, width=4)

    if t >= 0.95:
        flow_t = t - 0.95
        for idx, (p0, p1, col) in enumerate(edges):
            prog = (flow_t * 1.45 - idx * 0.12)
            if prog >= 0:
                u = prog % 1.0
                px = lerp(p0[0], p1[0], u)
                py = lerp(p0[1], p1[1], u)
                d.ellipse((px - 10, py - 10, px + 10, py + 10), fill=blend_rgb(BG_LIGHT, col, 0.35))
                d.ellipse((px - 6, py - 6, px + 6, py + 6), fill=col)

    # Render floating elevated nodes
    for idx, (cx, cy, title, sub, accent) in enumerate(nodes):
        np_in = ease_out_back((t - idx * 0.06) / 0.36, 1.35)
        a = clamp01((t - idx * 0.06) / 0.20)
        if a <= 0.01:
            continue
        dy = int(lerp(56, 0, np_in))
        box = (cx - 132, cy - 66 + dy, cx + 132, cy + 66 + dy)
        draw_floating_pill(im, box, 22, WHITE, accent if idx in (1, 2, 3) else LINE, 20)
        d = ImageDraw.Draw(im)
        d.rounded_rectangle((box[0] + 22, box[1] + 18, box[0] + 48, box[1] + 25), radius=3, fill=accent)
        draw_centered_text(d, cx, box[1] + 38, title, F_EN_SM, INK)
        draw_centered_text(d, cx, box[1] + 76, sub, F_CN_XS, MUTED)

    p_bot = ease_out_expo((t - 1.10) / 0.45)
    if p_bot > 0.01:
        draw_centered_text(d, W / 2, int(lerp(875, 832, p_bot)), "Music cuts video.  Video scores music.", F_EN_MD, blend_rgb(BG_LIGHT, INK2, p_bot))

    return im


# ---------------- SCENE 7: SAMBA RAPID-FIRE OBSIDIAN CLIMAX (1.875s = 1 bar, 4 rapid 0.46875s hits!) ----------------
def scene_07(t: float, dur: float) -> Image.Image:
    im = DARK_BG_IM.copy()
    d = ImageDraw.Draw(im)

    beats = [
        ("JSON-NATIVE", "一切皆可编程、可版本化、可协作", BLUE),
        ("REAL-TIME", "毫秒级热同步 · 滤镜代理所见即所得", RED),
        ("ZERO BLOAT", "54KB 原生外壳 · 拒绝臃肿套壳", GREEN),
        ("YOUR FINAL CUT", "母带直出 · 或一键接力 CapCut", WHITE),
    ]
    idx = min(3, int(t / BEAT))
    lt = t - idx * BEAT
    p = ease_out_back(lt / 0.18, 1.45)
    head, sub, accent = beats[idx]

    # Explosive kinetic slash bar
    slash_w = int(lerp(0, 440, clamp01(p)))
    d.line((W // 2 - slash_w, 412, W // 2 + slash_w, 412), fill=accent, width=5)

    y_head = int(lerp(505, 452, p))
    draw_centered_text(d, W / 2, y_head, head, F_EN_HERO, WHITE)
    draw_centered_text(d, W / 2, y_head + 154, sub, F_CN_MD, blend_rgb(DARK_BG, (215, 224, 238), clamp01(lt / 0.14)))

    if idx == 3:
        draw_spark(d, W / 2, 332, lerp(6, 42, clamp01(p)), BLUE)

    for b in range(4):
        bx = W // 2 - 84 + b * 48
        d.rounded_rectangle((bx, 845, bx + 32, 852), radius=3, fill=accent if b == idx else (51, 65, 85))

    return im


# ---------------- SCENE 8: LUMINOUS WHITE OUTRO LOCKUP (2.8125s = 6 beats) ----------------
def scene_08(t: float, dur: float) -> Image.Image:
    im = LIGHT_BG.copy()
    d = ImageDraw.Draw(im)

    p = ease_out_back(t / 0.58, 1.15)
    fade_out = 1.0 - clamp01((t - (dur - 0.45)) / 0.45)

    ic_cut = ICON_CUT_ORIG.resize((208, 208), Image.Resampling.LANCZOS)
    ic_snd = ICON_SOUND_ORIG.resize((208, 208), Image.Resampling.LANCZOS)
    paste_icon_with_shadow(im, ic_cut, W // 2 - 130, 366, scale=lerp(0.84, 1.0, clamp01(p)), alpha=clamp01(t / 0.25) * fade_out)
    paste_icon_with_shadow(im, ic_snd, W // 2 + 130, 366, scale=lerp(0.84, 1.0, clamp01(p)), alpha=clamp01(t / 0.25) * fade_out)

    d = ImageDraw.Draw(im)
    a = clamp01((t - 0.12) / 0.28) * fade_out
    draw_centered_text(d, W / 2, int(lerp(560, 520, clamp01(p))), "JsonCut  ·  JsonSound", F_EN_LG, blend_rgb(BG_LIGHT, INK, a))
    draw_centered_text(d, W / 2, int(lerp(668, 622, clamp01(p))), "AI 写代码，你定质感。", F_CN_LG, blend_rgb(BG_LIGHT, BLUE, a))
    draw_centered_text(d, W / 2, 725, "AI EDITS THE CODE.  YOU CRAFT THE CUT.", F_EYE, blend_rgb(BG_LIGHT, MUTED, a))

    return im


if __name__ == "__main__":
    import shutil, sys
    only = None
    if "--only" in sys.argv:
        only = set(int(x) for x in sys.argv[sys.argv.index("--only") + 1].split(","))

    # Exact 128 BPM Samba bar-locked durations (total = 24.375s = 13 bars!)
    scenes = [
        (1, "01_hook.mp4", 3.75, scene_01),          # 2.0 bars (0.000 -> 3.750)
        (2, "02_twins.mp4", 2.8125, scene_02),       # 1.5 bars (3.750 -> 6.5625)
        (3, "03_livesync.mp4", 3.75, scene_03),      # 2.0 bars (6.5625 -> 10.3125)
        (4, "04_control.mp4", 3.75, scene_04),       # 2.0 bars (10.3125 -> 14.0625)
        (5, "05_jsonsound.mp4", 2.8125, scene_05),   # 1.5 bars (14.0625 -> 16.875)
        (6, "06_loop.mp4", 2.8125, scene_06),        # 1.5 bars (16.875 -> 19.6875)
        (7, "07_climax.mp4", 1.875, scene_07),       # 1.0 bar  (19.6875 -> 21.5625)
        (8, "08_outro.mp4", 2.8125, scene_08),       # 1.5 bars (21.5625 -> 24.375)
    ]
    v2_dir = ROOT / "projects" / "JsonTwins_Launch" / "media" / "v2"
    for idx, name, secs, fn in scenes:
        if only is None or idx in only:
            render_clip(name, secs, fn)
        else:
            src_v2 = v2_dir / name
            dst_v3 = OUT_DIR / name
            if src_v2.exists() and not dst_v3.exists():
                shutil.copy2(src_v2, dst_v3)
                print(f"Copied unchanged v2 -> v3/{name}")
    print("ALL_V3_REAL_UI_SCENES_RENDERED_OK")

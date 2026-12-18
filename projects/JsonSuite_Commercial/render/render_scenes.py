"""Deterministic 60fps 1080p Playwright -> FFmpeg Renderer for JsonCut x JsonSound Commercial."""
import argparse
import base64
import json
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = Path(r"C:\Users\39173\Desktop\jsoncut\projects\JsonSuite_Commercial")
RENDER_DIR = BASE / "render"
MEDIA_DIR = BASE / "media"
PREVIEW_DIR = RENDER_DIR / "previews"
FFMPEG = Path(r"C:\Users\39173\Desktop\JsonSound\环境\ffmpeg\ffmpeg.exe")
CHROME_EXE = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
EDGE_EXE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")

FPS = 60

# Exact 128 BPM bar-locked scene intervals (integer frames at 60fps!)
SCENES = [
    {"id": "s01_hook",      "start": 0,    "end": 225,  "label": "S01 破局钩子"},
    {"id": "s02_reveal",    "start": 225,  "end": 450,  "label": "S02 双星亮相"},
    {"id": "s03_hotreload", "start": 450,  "end": 900,  "label": "S03 JsonCut 热更新"},
    {"id": "s04_annotate",  "start": 900,  "end": 1125, "label": "S04 画布锚点批注"},
    {"id": "s05_stems",     "start": 1125, "end": 1575, "label": "S05 JsonSound 拆层认拍"},
    {"id": "s06_composer",  "start": 1575, "end": 1800, "label": "S06 分层编曲矩阵"},
    {"id": "s07_climax",    "start": 1800, "end": 2250, "label": "S07 音画合一高潮"},
    {"id": "s08_outro",     "start": 2250, "end": 2580, "label": "S08 品牌终章定版"},
]


def get_browser_exe():
    if CHROME_EXE.exists():
        return str(CHROME_EXE)
    if EDGE_EXE.exists():
        return str(EDGE_EXE)
    return None


def launch_stage(p):
    exe = get_browser_exe()
    launch_kwargs = {
        "headless": True,
        "args": [
            "--disable-gpu-sandbox",
            "--force-device-scale-factor=1",
            "--font-render-hinting=none",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--autoplay-policy=no-user-gesture-required",
        ],
    }
    if exe:
        launch_kwargs["executable_path"] = exe
    browser = p.chromium.launch(**launch_kwargs)
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    page = ctx.new_page()
    stage_url = (RENDER_DIR / "stage.html").resolve().as_uri()
    page.goto(stage_url, wait_until="load")
    env_data = json.loads((RENDER_DIR / "audio_env.json").read_text(encoding="utf-8"))
    page.evaluate("(d) => window.setAudioEnv(d)", env_data)
    cdp = ctx.new_cdp_session(page)
    return browser, page, cdp


def render_preview():
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    # Key highlight frames across all 8 scenes
    shots = [
        ("01_s01_hero.png",     165),   # 2.75s: Braces open + Hero Title
        ("02_s02_twins.png",    340),   # 5.67s: JsonCut x JsonSound Cards + Bridge
        ("03_s03_reload.png",   790),   # 13.17s: Hot Reload + Filter + Subtitle active
        ("04_s04_pin.png",      985),   # 16.42s: Red Pin dropped + Bubble
        ("05_s04_fixed.png",   1070),   # 17.83s: AI Resolved + Green Ruler + Diff Toast
        ("06_s05_stems.png",   1420),   # 23.67s: Master Spectrum + 4 Stems + .谱.json
        ("07_s06_matrix.png",  1725),   # 28.75s: 5-Step Pipeline + Arrangement Matrix
        ("08_s06_breath.png",  1785),   # 29.75s: Bar 16.4 Dramatic Breath Pause
        ("09_s07_climax.png",  2140),   # 35.67s: Drop Magnetic Timeline + 4 Bento Cards
        ("10_s08_outro.png",   2440),   # 40.67s: Grand Outro + Dogfooding Badge
    ]
    with sync_playwright() as p:
        browser, page, cdp = launch_stage(p)
        for fname, fidx in shots:
            page.evaluate("(f) => window.renderFrame(f)", fidx)
            res = cdp.send("Page.captureScreenshot", {"format": "png"})
            out_p = PREVIEW_DIR / fname
            out_p.write_bytes(base64.b64decode(res["data"]))
            print(f"Saved preview: {fname} (frame {fidx}, t={fidx/FPS:.2f}s)")
        browser.close()


def render_one_scene(scene):
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    out_mp4 = MEDIA_DIR / f"{scene['id']}.mp4"
    err_log = RENDER_DIR / f"{scene['id']}.ffmpeg.log"
    t0 = time.time()
    n_frames = scene["end"] - scene["start"]

    cmd = [
        str(FFMPEG), "-y",
        "-loglevel", "error",
        "-f", "image2pipe",
        "-vcodec", "mjpeg",
        "-framerate", str(FPS),
        "-i", "-",
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "16",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        str(out_mp4),
    ]
    with open(err_log, "wb") as lf:
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=lf)

        with sync_playwright() as p:
            browser, page, cdp = launch_stage(p)
            try:
                for idx, f in enumerate(range(scene["start"], scene["end"]), 1):
                    page.evaluate("(f) => window.renderFrame(f)", f)
                    res = cdp.send("Page.captureScreenshot", {
                        "format": "jpeg",
                        "quality": 96,
                        "optimizeForSpeed": True,
                    })
                    proc.stdin.write(base64.b64decode(res["data"]))
                    if idx % 75 == 0 or idx == n_frames:
                        print(f"    {scene['id']}: {idx}/{n_frames} frames ({time.time()-t0:.1f}s)", flush=True)
            finally:
                browser.close()

        proc.stdin.close()
        ret = proc.wait()
    if ret != 0:
        err_txt = err_log.read_text(encoding="utf-8", errors="ignore")
        raise RuntimeError(f"FFmpeg failed for {scene['id']}: {err_txt[-400:]}")
    err_log.unlink(missing_ok=True)
    dt = time.time() - t0
    return scene["id"], n_frames, dt, out_mp4.stat().st_size


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true", help="Render 10 key highlight PNGs for visual inspection")
    parser.add_argument("--workers", type=int, default=4, help="Parallel Chromium workers")
    parser.add_argument("--only", type=str, default="", help="Comma-separated scene ids to render")
    args = parser.parse_args()

    if args.preview:
        render_preview()
        return

    targets = SCENES
    if args.only:
        want = set(x.strip() for x in args.only.split(",") if x.strip())
        targets = [s for s in SCENES if s["id"] in want]

    t_all = time.time()
    print(f"Rendering {len(targets)} scenes at 1920x1080 @ {FPS}fps with {args.workers} workers...")
    with ProcessPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(render_one_scene, s): s for s in targets}
        for fut in as_completed(futs):
            sid, nf, dt, sz = fut.result()
            print(f"  [OK] {sid}: {nf} frames ({nf/FPS:.2f}s) in {dt:.1f}s -> {sz/1024/1024:.2f} MB")
    print(f"All scenes done in {time.time() - t_all:.1f}s!")


if __name__ == "__main__":
    main()

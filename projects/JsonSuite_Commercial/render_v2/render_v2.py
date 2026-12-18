"""White Studio Real-Capture 60fps 1080p Renderer for JsonCut x JsonSound Commercial v2."""
import argparse
import base64
import json
import subprocess
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = Path(r"C:\Users\39173\Desktop\jsoncut\projects\JsonSuite_Commercial")
V2 = BASE / "render_v2"
MEDIA_V2 = BASE / "media_v2"
PREVIEW_DIR = V2 / "previews"
FFMPEG = Path(r"C:\Users\39173\Desktop\JsonSound\环境\ffmpeg\ffmpeg.exe")
CHROME_EXE = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
EDGE_EXE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")

FPS = 60

# Exact 128 BPM 30.00s (1800 frames) bar-locked scene cuts!
SCENES = [
    {"id": "v2_s01_hook",      "start": 0,    "end": 113},   # 0.000 - 1.883s (Bar 1)
    {"id": "v2_s02_twins",     "start": 113,  "end": 225},   # 1.883 - 3.750s (Bar 2)
    {"id": "v2_s03_hotreload", "start": 225,  "end": 563},   # 3.750 - 9.383s (Bar 3-5)
    {"id": "v2_s04_annotate",  "start": 563,  "end": 788},   # 9.383 - 13.133s (Bar 6-7)
    {"id": "v2_s05_listen",    "start": 788,  "end": 1125},  # 13.133 - 18.750s (Bar 8-10)
    {"id": "v2_s06_arrange",   "start": 1125, "end": 1350},  # 18.750 - 22.500s (Bar 11-12)
    {"id": "v2_s07_climax",    "start": 1350, "end": 1575},  # 22.500 - 26.250s (Bar 13-14)
    {"id": "v2_s08_outro",     "start": 1575, "end": 1800},  # 26.250 - 30.000s (Bar 15 + tail)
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
            "--mute-audio",
        ],
    }
    if exe:
        launch_kwargs["executable_path"] = exe
    browser = p.chromium.launch(**launch_kwargs)
    ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
    page = ctx.new_page()
    stage_url = (V2 / "stage_v2.html").resolve().as_uri()
    page.goto(stage_url, wait_until="load")
    # Ensure all 10 high-res real capture PNGs are completely decoded
    page.evaluate("""() => Promise.all(
      Array.from(document.querySelectorAll('#img-bank img')).map(img =>
        img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r; })
      )
    )""")
    env_data = json.loads((V2 / "audio_env_v2.json").read_text(encoding="utf-8"))
    page.evaluate("(d) => window.setAudioEnv(d)", env_data)
    cdp = ctx.new_cdp_session(page)
    return browser, page, cdp


def render_preview():
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    shots = [
        ("01_s01_white_hook.png",    65),
        ("02_s02_twins.png",        170),
        ("03_s03_jc_macro.png",     410),
        ("04_s04_jc_pin.png",       620),
        ("05_s04_jc_resolved.png",  750),
        ("06_s05_js_stems.png",     850),
        ("07_s05_js_beats.png",     965),
        ("08_s06_js_solo.png",     1235),
        ("09_s06_breath.png",      1338),
        ("10_s07_beatsnap.png",    1405),
        ("11_s07_keynote_cut.png", 1480),
        ("12_s08_white_outro.png", 1710),
    ]
    with sync_playwright() as p:
        browser, page, cdp = launch_stage(p)
        for fname, fidx in shots:
            page.evaluate("(f) => window.renderFrame(f)", fidx)
            res = cdp.send("Page.captureScreenshot", {"format": "png"})
            (PREVIEW_DIR / fname).write_bytes(base64.b64decode(res["data"]))
            print(f"Saved preview: {fname} (frame {fidx}, t={fidx/FPS:.2f}s)")
        browser.close()


def render_one_scene(scene):
    MEDIA_V2.mkdir(parents=True, exist_ok=True)
    out_mp4 = MEDIA_V2 / f"{scene['id']}.mp4"
    err_log = V2 / f"{scene['id']}.ffmpeg.log"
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
        "-crf", "15",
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
                        print(f"    {scene['id']}: {idx}/{n_frames} ({time.time()-t0:.1f}s)", flush=True)
            finally:
                browser.close()
        proc.stdin.close()
        ret = proc.wait()
    if ret != 0:
        err_txt = err_log.read_text(encoding="utf-8", errors="ignore")
        raise RuntimeError(f"FFmpeg failed for {scene['id']}: {err_txt[-400:]}")
    err_log.unlink(missing_ok=True)
    return scene["id"], n_frames, time.time() - t0, out_mp4.stat().st_size


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--only", type=str, default="")
    args = parser.parse_args()

    if args.preview:
        render_preview()
        return

    targets = SCENES
    if args.only:
        want = set(x.strip() for x in args.only.split(",") if x.strip())
        targets = [s for s in SCENES if s["id"] in want]

    t_all = time.time()
    print(f"Rendering {len(targets)} v2 white-studio real-capture scenes @ 1080p60 with {args.workers} workers...")
    with ProcessPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(render_one_scene, s): s for s in targets}
        for fut in as_completed(futs):
            sid, nf, dt, sz = fut.result()
            print(f"  [OK] {sid}: {nf} frames ({nf/FPS:.2f}s) in {dt:.1f}s -> {sz/1024/1024:.2f} MB", flush=True)
    print(f"ALL V2 SCENES DONE in {time.time() - t_all:.1f}s!")


if __name__ == "__main__":
    main()

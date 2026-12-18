"""Silently capture 100% authentic, Retina-grade screenshots of real JsonCut & JsonSound apps."""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

PROJ = Path(r"C:\Users\39173\Desktop\jsoncut\projects\JsonSuite_Commercial")
V2 = PROJ / "render_v2"
CAP_DIR = V2 / "real_captures"
SANDBOX = V2 / "sandbox"

CHROME_EXE = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
EDGE_EXE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
JSONCUT_SERVER = Path(r"C:\Users\39173\Desktop\jsoncut\dist-server\index.mjs")
PY_LISTEN = Path(r"C:\Users\39173\Desktop\JsonSound\环境\听音\.venv\Scripts\python.exe")
PY_ARRANGE = Path(r"C:\Users\39173\Desktop\JsonSound\环境\配乐\.venv\Scripts\python.exe")
LISTEN_UI = Path(r"C:\Users\39173\Desktop\JsonSound\听音\界面.py")
ARRANGE_UI = Path(r"C:\Users\39173\Desktop\JsonSound\编曲\界面.py")

SCORE_V2_JSON = PROJ / "score_v2" / "编曲.json"
SCORE_V2_WAV = PROJ / "score_v2" / "出" / "成品.wav"
SCORE_V2_SHEET = PROJ / "score_v2" / "出" / "成品.谱.json"
DEMO_SONG = Path(r"C:\Users\39173\Downloads\After Hours - The Weeknd.mp3")
FALLBACK_SONG = Path(r"C:\Users\39173\Downloads\Despacito - Remix - Luis Fonsi.mp3")


def get_browser_exe():
    if CHROME_EXE.exists():
        return str(CHROME_EXE)
    if EDGE_EXE.exists():
        return str(EDGE_EXE)
    return None


def wait_url_from_proc(proc, pattern, timeout=35):
    t0 = time.time()
    buf = ""
    while time.time() - t0 < timeout:
        line = proc.stdout.readline()
        if not line:
            if proc.poll() is not None:
                break
            time.sleep(0.05)
            continue
        buf += line
        m = re.search(pattern, line)
        if m:
            return m.group(1).strip()
    raise RuntimeError(f"Timeout waiting for URL. Output:\n{buf[-600:]}")


def make_sandbox_project():
    SANDBOX.mkdir(parents=True, exist_ok=True)
    # Use our own crisp rendered studio clips so even the video-inside-JsonCut looks commercial grade!
    src1 = str(PROJ / "media" / "s02_reveal.mp4")
    src2 = str(PROJ / "media" / "s07_climax.mp4")

    proj_data = {
        "version": "1.0",
        "meta": {
            "title": "JsonCut × JsonSound 商业宣传片",
            "width": 1280,
            "height": 720,
            "fps": 30,
            "background": "#F8FAFC"
        },
        "assets": {
            "clip_open": {"type": "video", "src": src1, "duration": 4.0},
            "clip_main": {"type": "video", "src": src2, "duration": 4.0},
            "bgm_score": {
                "type": "audio",
                "src": str(SCORE_V2_WAV),
                "sheetSrc": str(SCORE_V2_SHEET),
                "scoreSrc": str(SCORE_V2_JSON),
                "duration": 30.0
            }
        },
        "tracks": [
            {
                "id": "track_v1",
                "type": "video",
                "name": "主视频轨",
                "clips": [
                    {
                        "id": "v_01",
                        "name": "01 开场主视觉",
                        "assetId": "clip_open",
                        "start": 0,
                        "duration": 3.75,
                        "trimStart": 0,
                        "speed": 1,
                        "volume": 0,
                        "fadeIn": 0.2,
                        "fadeOut": 0,
                        "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0, "opacity": 1},
                        "ffmpegFilter": ""
                    },
                    {
                        "id": "v_02",
                        "name": "02 产品特写镜头",
                        "assetId": "clip_main",
                        "start": 3.75,
                        "duration": 3.75,
                        "trimStart": 0,
                        "speed": 1,
                        "volume": 0,
                        "fadeIn": 0,
                        "fadeOut": 0.2,
                        "transform": {"x": 0, "y": 0, "scale": 1, "rotation": 0, "opacity": 1},
                        "ffmpegFilter": ""
                    }
                ]
            },
            {
                "id": "track_t1",
                "type": "text",
                "name": "主标题字幕",
                "clips": [
                    {
                        "id": "t_01",
                        "name": "主标题",
                        "text": "JSON 驱动 · 100ms 热更新",
                        "start": 0.2,
                        "duration": 3.55,
                        "transform": {"x": -120, "y": 150, "scale": 1, "opacity": 1},
                        "style": {
                            "fontSize": 38,
                            "fontWeight": 700,
                            "color": "#111827",
                            "backgroundColor": "rgba(255,255,255,0.92)",
                            "strokeColor": "#000000",
                            "strokeWidth": 0,
                            "padding": 16,
                            "borderRadius": 12,
                            "align": "center"
                        }
                    }
                ]
            },
            {
                "id": "track_a1",
                "type": "audio",
                "name": "JsonSound 原创配乐 (128 BPM)",
                "clips": [
                    {
                        "id": "a_01",
                        "name": "JsonSound 商业配乐 (-14 LUFS)",
                        "assetId": "bgm_score",
                        "start": 0,
                        "duration": 11.25,
                        "trimStart": 0,
                        "volume": 0.85,
                        "fadeIn": 0,
                        "fadeOut": 0.4
                    }
                ]
            }
        ],
        "annotations": []
    }
    pfile = SANDBOX / "project.json"
    pfile.write_text(json.dumps(proj_data, ensure_ascii=False, indent=2), encoding="utf-8")
    return pfile, proj_data


def capture_jsoncut(browser):
    print("[1/3] Capturing REAL JsonCut UI...")
    pfile, data = make_sandbox_project()
    proc = subprocess.Popen(
        ["node", str(JSONCUT_SERVER), "--port", "0", "--project", str(pfile)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        url = wait_url_from_proc(proc, r"JSONCUT_READY\s+(http://[^\s]+)")
        print("  JsonCut server:", url)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1.5)
        page = ctx.new_page()
        page.goto(f"{url}/?time=1.88&tab=notes", wait_until="domcontentloaded")
        page.wait_for_timeout(2000)
        page.screenshot(path=str(CAP_DIR / "jc_01_base.png"))
        print("  Saved jc_01_base.png")

        # Trigger REAL 100ms external hot-reload edit on project.json!
        data["tracks"][1]["clips"][0]["text"] = "保存即渲染 · 所见即所得"
        data["tracks"][1]["clips"][0]["style"]["color"] = "#FFFFFF"
        data["tracks"][1]["clips"][0]["style"]["backgroundColor"] = "rgba(37,99,235,0.94)"
        data["tracks"][1]["clips"].append({
            "id": "t_02",
            "name": "卡点副标题",
            "text": "蓝色节拍刻度 · 精准磁吸对齐",
            "start": 3.75,
            "duration": 3.5,
            "transform": {"x": 0, "y": 210, "scale": 1, "opacity": 1},
            "style": {
                "fontSize": 36,
                "fontWeight": 700,
                "color": "#FFFFFF",
                "backgroundColor": "rgba(37,99,235,0.92)",
                "strokeColor": "#000000",
                "strokeWidth": 0,
                "padding": 14,
                "borderRadius": 10,
                "align": "center"
            }
        })
        pfile.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        page.wait_for_timeout(1000)
        page.screenshot(path=str(CAP_DIR / "jc_02_hotreload.png"))
        print("  Saved jc_02_hotreload.png")

        # Real Canvas Pin Annotation dropped!
        data["annotations"] = [
            {
                "id": "pin_demo_1",
                "time": 1.88,
                "clipId": "t_01",
                "x": -120,
                "y": 150,
                "text": "字幕居中对齐，字号再放大 6px",
                "resolved": False
            }
        ]
        pfile.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        page.wait_for_timeout(1000)
        page.screenshot(path=str(CAP_DIR / "jc_03_pin_dropped.png"))
        print("  Saved jc_03_pin_dropped.png")

        # AI resolves pin & centers title!
        data["tracks"][1]["clips"][0]["transform"]["x"] = 0
        data["tracks"][1]["clips"][0]["style"]["fontSize"] = 44
        data["annotations"][0]["resolved"] = True
        pfile.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        page.wait_for_timeout(1000)
        page.screenshot(path=str(CAP_DIR / "jc_04_pin_resolved.png"))
        print("  Saved jc_04_pin_resolved.png")

        # Seek to 4.2s to show beat-snapped second clip + blue beat ticks cleanly
        page.goto(f"{url}/?time=4.2&select=v_02&tab=inspector", wait_until="domcontentloaded")
        page.wait_for_timeout(1800)
        page.screenshot(path=str(CAP_DIR / "jc_05_beatsnap.png"))
        print("  Saved jc_05_beatsnap.png")
        ctx.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def capture_jsonsound_listen(browser):
    print("[2/3] Capturing REAL JsonSound 听音 UI...")
    song = DEMO_SONG if DEMO_SONG.exists() else (FALLBACK_SONG if FALLBACK_SONG.exists() else SCORE_V2_WAV)
    env = {**os.environ, "PYTHONUTF8": "1"}
    proc = subprocess.Popen(
        [str(PY_LISTEN), str(LISTEN_UI), str(song)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
        env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        url = wait_url_from_proc(proc, r"(http://127\.0\.0\.1:\d+/[^\s]+)")
        print("  JsonSound 听音 server:", url)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1.5)
        page = ctx.new_page()
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_timeout(2800)
        page.screenshot(path=str(CAP_DIR / "js_listen_01_main.png"))
        print("  Saved js_listen_01_main.png")

        # Click "把声音拆开" if present (instant because stem cache already exists!)
        split_btn = page.locator("button:has-text('拆'), button:has-text('把声音拆开')").first
        if split_btn.count() > 0 and split_btn.is_visible():
            try:
                split_btn.click(timeout=2000)
                page.wait_for_timeout(1800)
            except Exception as e:
                print("  split click note:", e)
        page.screenshot(path=str(CAP_DIR / "js_listen_02_stems.png"))
        print("  Saved js_listen_02_stems.png")

        # Try clicking a stem label (e.g. 鼓) to highlight solo state without playing sound
        drum_btn = page.locator("button:has-text('鼓'), .stem-name:has-text('鼓'), [data-stem]").first
        if drum_btn.count() > 0 and drum_btn.is_visible():
            try:
                drum_btn.click(timeout=1500)
                page.wait_for_timeout(700)
            except Exception:
                pass
        page.screenshot(path=str(CAP_DIR / "js_listen_03_solo.png"))
        print("  Saved js_listen_03_solo.png")
        ctx.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def capture_jsonsound_arrange(browser):
    print("[3/3] Capturing REAL JsonSound 编曲 UI...")
    env = {**os.environ, "PYTHONUTF8": "1"}
    proc = subprocess.Popen(
        [str(PY_ARRANGE), str(ARRANGE_UI), str(SCORE_V2_JSON)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
        env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        url = wait_url_from_proc(proc, r"(http://127\.0\.0\.1:\d+/[^\s]+)")
        print("  JsonSound 编曲 server:", url)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1.5)
        page = ctx.new_page()
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_timeout(2500)
        page.screenshot(path=str(CAP_DIR / "js_arrange_01_main.png"))
        print("  Saved js_arrange_01_main.png")

        # Click step 5 / solo a layer (e.g. 鼓 or 钢琴) to show real interactive focus state (muted, no audio playback!)
        layer_btn = page.locator("button:has-text('鼓'), .layer-name:has-text('鼓')").first
        if layer_btn.count() > 0 and layer_btn.is_visible():
            try:
                layer_btn.click(timeout=1500)
                page.wait_for_timeout(700)
            except Exception:
                pass
        page.screenshot(path=str(CAP_DIR / "js_arrange_02_solo.png"))
        print("  Saved js_arrange_02_solo.png")

        # Also click a second layer (橡皮低音) to show multi-solo selection
        bass_btn = page.locator("button:has-text('橡皮低音'), .layer-name:has-text('橡皮低音')").first
        if bass_btn.count() > 0 and bass_btn.is_visible():
            try:
                bass_btn.click(timeout=1500)
                page.wait_for_timeout(700)
            except Exception:
                pass
        page.screenshot(path=str(CAP_DIR / "js_arrange_03_multi.png"))
        print("  Saved js_arrange_03_multi.png")
        ctx.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def main():
    CAP_DIR.mkdir(parents=True, exist_ok=True)
    exe = get_browser_exe()
    launch_kwargs = {
        "headless": True,
        "args": [
            "--mute-audio",
            "--disable-gpu-sandbox",
            "--font-render-hinting=none",
        ],
    }
    if exe:
        launch_kwargs["executable_path"] = exe

    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_kwargs)
        try:
            capture_jsoncut(browser)
            capture_jsonsound_listen(browser)
            capture_jsonsound_arrange(browser)
        finally:
            browser.close()
    print("ALL REAL CAPTURES DONE!")


if __name__ == "__main__":
    main()

import os, re, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

CAP_DIR = Path(r"C:\Users\39173\Desktop\jsoncut\projects\JsonSuite_Commercial\render_v2\real_captures")
PY_L = r"C:\Users\39173\Desktop\JsonSound\环境\听音\.venv\Scripts\python.exe"
PY_A = r"C:\Users\39173\Desktop\JsonSound\环境\配乐\.venv\Scripts\python.exe"
UI_L = r"C:\Users\39173\Desktop\JsonSound\听音\界面.py"
UI_A = r"C:\Users\39173\Desktop\JsonSound\编曲\界面.py"
SONG = r"C:\Users\39173\Downloads\After Hours - The Weeknd.mp3"
SCORE = r"C:\Users\39173\Desktop\jsoncut\projects\JsonSuite_Commercial\score_v2\编曲.json"
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
env = {**os.environ, "PYTHONUTF8": "1"}


def wait_url(proc):
    t0 = time.time()
    while time.time() - t0 < 30:
        line = proc.stdout.readline()
        m = re.search(r"(http://127\.0\.0\.1:\d+/[^\s]+)", line or "")
        if m:
            return m.group(1).strip()
    raise RuntimeError("no url")


with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path=CHROME, args=["--mute-audio", "--disable-gpu-sandbox"])
    # 1) JsonSound 听音 at dense chorus (~48% along seek bar)
    pl = subprocess.Popen(
        [PY_L, UI_L, SONG], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", env=env,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        u = wait_url(pl)
        ctx = b.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1.5)
        pg = ctx.new_page()
        pg.goto(u, wait_until="domcontentloaded")
        pg.wait_for_timeout(2600)
        # Click ~50% on top timeline bar to jump directly into full chorus!
        pg.mouse.click(560, 45)
        pg.wait_for_timeout(1200)
        pg.screenshot(path=str(CAP_DIR / "js_listen_chorus.png"))
        print("Saved js_listen_chorus.png")
        # Click '鼓' stem row on left
        pg.mouse.click(50, 175)
        pg.wait_for_timeout(800)
        pg.screenshot(path=str(CAP_DIR / "js_listen_chorus_solo.png"))
        print("Saved js_listen_chorus_solo.png")
        ctx.close()
    finally:
        pl.terminate()

    # 2) JsonSound 编曲 with real S (Solo) button clicked & playhead at S07 Drop
    pa = subprocess.Popen(
        [PY_A, UI_A, SCORE], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", env=env,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        u = wait_url(pa)
        ctx = b.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1.5)
        pg = ctx.new_page()
        pg.goto(u, wait_until="domcontentloaded")
        pg.wait_for_timeout(2400)
        chip13 = pg.locator('button:has-text("13.1")').first
        if chip13.count() > 0:
            chip13.click()
        pg.wait_for_timeout(600)
        pg.screenshot(path=str(CAP_DIR / "js_arrange_drop.png"))
        print("Saved js_arrange_drop.png")
        s_btns = pg.locator('button:text-is("S")')
        if s_btns.count() >= 2:
            s_btns.nth(0).click()
            pg.wait_for_timeout(350)
            s_btns.nth(1).click()
            pg.wait_for_timeout(600)
        pg.screenshot(path=str(CAP_DIR / "js_arrange_solo_real.png"))
        print("Saved js_arrange_solo_real.png")
        ctx.close()
    finally:
        pa.terminate()
    b.close()

// JsonCut.exe — 白色极简 AI 视频剪辑可视化微调台（Win11 无边框融合标题栏 + WebView2 原生外壳）
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class JsonCutWindow : Form {
    static readonly string AppName = "JsonCut";
    static readonly string AppDir = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string ProjectRoot = Path.GetFullPath(Path.Combine(AppDir, ".."));
    static readonly string DataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "JsonCut");
    static readonly string PlaceFile = Path.Combine(DataDir, "window.txt");
    static readonly Color Surface = Color.FromArgb(0xFF, 0xFF, 0xFF);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1 << 24 };

    const int WM_NCCALCSIZE = 0x0083;
    const int WM_NCHITTEST = 0x0084;
    const int WM_NCLBUTTONDOWN = 0x00A1;
    const int HTCAPTION = 2;
    const int HTLEFT = 10;
    const int HTRIGHT = 11;
    const int HTTOP = 12;
    const int HTTOPLEFT = 13;
    const int HTTOPRIGHT = 14;
    const int HTBOTTOM = 15;
    const int HTBOTTOMLEFT = 16;
    const int HTBOTTOMRIGHT = 17;
    const int SM_CXFRAME = 32;
    const int SM_CXPADDEDBORDER = 92;

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct NCCALCSIZE_PARAMS {
        public RECT rgrc0, rgrc1, rgrc2;
        public IntPtr lppos;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MARGINS { public int Left, Right, Top, Bottom; }

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr how);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int how);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int val, int size);
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr h, ref MARGINS pMarInset);

    readonly WebView2 web = new WebView2();
    readonly Label splash = new Label();
    readonly float scale;
    readonly string initialProjectArg;
    Process serverProc;
    bool lastMaximized;

    [STAThread]
    static void Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        if (args.Length == 0) {
            foreach (var p in Process.GetProcessesByName(AppName)
                .Where(p => p.Id != Process.GetCurrentProcess().Id && p.MainWindowHandle != IntPtr.Zero)) {
                if (IsIconic(p.MainWindowHandle)) ShowWindow(p.MainWindowHandle, 9);
                SetForegroundWindow(p.MainWindowHandle);
                return;
            }
        }

        Directory.CreateDirectory(DataDir);
        Application.Run(new JsonCutWindow(args.Length > 0 ? args[0] : null));
    }

    JsonCutWindow(string initialArg) {
        initialProjectArg = initialArg;
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96f;

        Text = AppName;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Surface;
        MinimumSize = new Size(S(1024), S(680));
        RestoreBoundsOrCenter();
        SyncResizePadding();

        splash.Dock = DockStyle.Fill;
        splash.TextAlign = ContentAlignment.MiddleCenter;
        splash.Font = new Font("Microsoft YaHei UI", 11);
        splash.ForeColor = Color.FromArgb(0x52, 0x5B, 0x66);
        splash.BackColor = Color.FromArgb(0xF5, 0xF6, 0xF8);
        splash.Text = "正在启动 JsonCut...";

        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = Color.FromArgb(0xF5, 0xF6, 0xF8);
        web.Visible = false;

        Controls.Add(splash);
        Controls.Add(web);

        SizeChanged += (s, e) => {
            SyncResizePadding();
            var isMax = WindowState == FormWindowState.Maximized;
            if (isMax != lastMaximized) {
                lastMaximized = isMax;
                PostToWeb(new { type = "window-state", maximized = isMax });
            }
        };

        Shown += async (s, e) => await StartAsync();
        FormClosing += (s, e) => {
            SaveBounds();
            StopServer();
        };
    }

    int S(int x) { return (int)(x * scale); }

    void SyncResizePadding() {
        // 3px invisible white border when Normal lets native Windows WM_NCHITTEST handle all 8 resize edges smoothly
        Padding = WindowState == FormWindowState.Maximized
            ? Padding.Empty
            : new Padding(S(3), S(2), S(3), S(3));
    }

    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        // Enable native Win11 rounded corners + subtle DWM drop shadow on frameless window
        int lightMode = 0;
        DwmSetWindowAttribute(Handle, 20, ref lightMode, 4);
        int roundCorners = 2; // DWMWCP_ROUND
        DwmSetWindowAttribute(Handle, 33, ref roundCorners, 4);
        var margins = new MARGINS { Left = 0, Right = 0, Top = 0, Bottom = 1 };
        DwmExtendFrameIntoClientArea(Handle, ref margins);
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero) {
            if (IsZoomed(Handle)) {
                var ncc = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
                int pad = GetSystemMetrics(SM_CXFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
                ncc.rgrc0.Left += pad;
                ncc.rgrc0.Top += pad;
                ncc.rgrc0.Right -= pad;
                ncc.rgrc0.Bottom -= pad;
                Marshal.StructureToPtr(ncc, m.LParam, false);
            }
            m.Result = IntPtr.Zero;
            return;
        }

        if (m.Msg == WM_NCHITTEST && WindowState != FormWindowState.Maximized) {
            base.WndProc(ref m);
            if (m.Result == (IntPtr)1 /* HTCLIENT */) {
                var pt = PointToClient(new Point((short)(m.LParam.ToInt64() & 0xFFFF), (short)((m.LParam.ToInt64() >> 16) & 0xFFFF)));
                int grip = S(6);
                bool left = pt.X <= grip;
                bool right = pt.X >= ClientSize.Width - grip;
                bool top = pt.Y <= grip;
                bool bottom = pt.Y >= ClientSize.Height - grip;

                if (top && left) { m.Result = (IntPtr)HTTOPLEFT; return; }
                if (top && right) { m.Result = (IntPtr)HTTOPRIGHT; return; }
                if (bottom && left) { m.Result = (IntPtr)HTBOTTOMLEFT; return; }
                if (bottom && right) { m.Result = (IntPtr)HTBOTTOMRIGHT; return; }
                if (top) { m.Result = (IntPtr)HTTOP; return; }
                if (bottom) { m.Result = (IntPtr)HTBOTTOM; return; }
                if (left) { m.Result = (IntPtr)HTLEFT; return; }
                if (right) { m.Result = (IntPtr)HTRIGHT; return; }
            }
            return;
        }

        base.WndProc(ref m);
    }

    void RestoreBoundsOrCenter() {
        StartPosition = FormStartPosition.Manual;
        try {
            var v = File.ReadAllText(PlaceFile).Split(' ').Select(int.Parse).ToArray();
            var b = new Rectangle(v[0], v[1], v[2], v[3]);
            if (Screen.AllScreens.Any(sc => sc.WorkingArea.IntersectsWith(Rectangle.Inflate(b, -S(80), -S(80))))) {
                Bounds = b;
                if (v.Length > 4 && v[4] == 1) {
                    WindowState = FormWindowState.Maximized;
                    lastMaximized = true;
                }
                return;
            }
        } catch { }
        var a = Screen.PrimaryScreen.WorkingArea;
        int w = Math.Min(S(1380), a.Width - S(60));
        int h = Math.Min(S(860), a.Height - S(40));
        Bounds = new Rectangle(a.X + (a.Width - w) / 2, a.Y + (a.Height - h) / 2, w, h);
    }

    void SaveBounds() {
        try {
            var b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            File.WriteAllText(PlaceFile, string.Join(" ", b.X, b.Y, b.Width, b.Height, WindowState == FormWindowState.Maximized ? 1 : 0));
        } catch { }
    }

    string FindNodeExe() {
        var candidates = new[] {
            @"C:\Program Files\nodejs\node.exe",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"nodejs\node.exe"),
            "node.exe"
        };
        foreach (var c in candidates) {
            if (c == "node.exe" || File.Exists(c)) return c;
        }
        return "node.exe";
    }

    Task<string> StartBridgeServerAsync() {
        var tcs = new TaskCompletionSource<string>();
        var serverScript = Path.Combine(ProjectRoot, "dist-server", "index.mjs");
        if (!File.Exists(serverScript)) {
            tcs.SetException(new FileNotFoundException("找不到服务端文件: " + serverScript));
            return tcs.Task;
        }

        var args = "\"" + serverScript + "\" --port 0";
        if (!string.IsNullOrEmpty(initialProjectArg) && File.Exists(initialProjectArg)) {
            args += " --project \"" + Path.GetFullPath(initialProjectArg) + "\"";
        }

        var proc = new Process { EnableRaisingEvents = true };
        proc.StartInfo = new ProcessStartInfo(FindNodeExe(), args) {
            WorkingDirectory = ProjectRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };

        var errBuf = new StringBuilder();
        proc.OutputDataReceived += (s, e) => {
            if (e.Data == null) return;
            if (e.Data.StartsWith("JSONCUT_READY ")) {
                tcs.TrySetResult(e.Data.Substring("JSONCUT_READY ".Length).Trim());
            }
        };
        proc.ErrorDataReceived += (s, e) => {
            if (e.Data != null) lock (errBuf) errBuf.AppendLine(e.Data);
        };
        proc.Exited += (s, e) => {
            string err;
            lock (errBuf) err = errBuf.ToString();
            tcs.TrySetException(new Exception("本地服务提前退出:\n" + err));
        };

        serverProc = proc;
        proc.Start();
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        return tcs.Task;
    }

    void StopServer() {
        try {
            if (serverProc != null && !serverProc.HasExited) {
                serverProc.Kill();
            }
        } catch { }
    }

    async Task StartAsync() {
        try {
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(DataDir, "webview-cache"));
            await web.EnsureCoreWebView2Async(env);
        } catch (Exception ex) {
            splash.Text = "初始化桌面界面失败（需要 Microsoft Edge WebView2）\n\n" + ex.Message;
            return;
        }

        var settings = web.CoreWebView2.Settings;
        settings.AreDefaultContextMenusEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.IsZoomControlEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.AreDevToolsEnabled = false;

        web.CoreWebView2.NewWindowRequested += (s, e) => e.Handled = true;
        web.CoreWebView2.NavigationCompleted += (s, e) => {
            web.Visible = true;
            splash.Visible = false;
            web.Focus();
            PostToWeb(new { type = "window-state", maximized = WindowState == FormWindowState.Maximized });
        };

        web.CoreWebView2.WebMessageReceived += (s, e) => {
            try {
                var parsed = Json.DeserializeObject(e.WebMessageAsJson);
                var str = parsed as string;
                var dict = parsed as Dictionary<string, object>;

                if (dict != null && dict.ContainsKey("type")) {
                    var kind = Convert.ToString(dict["type"]);
                    if (kind == "pick-json") {
                        BeginInvoke((Action)PickProjectJson);
                    } else if (kind == "pick-media") {
                        BeginInvoke((Action)PickMediaFiles);
                    } else if (kind == "window-drag") {
                        BeginInvoke((Action)(() => {
                            ReleaseCapture();
                            SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
                        }));
                    } else if (kind == "window-minimize") {
                        BeginInvoke((Action)(() => WindowState = FormWindowState.Minimized));
                    } else if (kind == "window-maximize") {
                        BeginInvoke((Action)(() => {
                            WindowState = WindowState == FormWindowState.Maximized
                                ? FormWindowState.Normal
                                : FormWindowState.Maximized;
                        }));
                    } else if (kind == "window-close") {
                        BeginInvoke((Action)Close);
                    }
                } else if (str == "drop") {
                    var dropped = e.AdditionalObjects.OfType<CoreWebView2File>().FirstOrDefault();
                    if (dropped != null && !string.IsNullOrEmpty(dropped.Path)) {
                        var p = dropped.Path;
                        BeginInvoke((Action)(() => HandleDroppedFile(p)));
                    }
                }
            } catch { }
        };

        try {
            var url = await StartBridgeServerAsync();
            web.CoreWebView2.Navigate(url);
        } catch (Exception ex) {
            splash.Text = "启动 JsonCut 后台服务失败：\n\n" + ex.Message;
        }
    }

    void PickProjectJson() {
        using (var dlg = new OpenFileDialog()) {
            dlg.Title = "打开 JsonCut 工程文件";
            dlg.Filter = "JsonCut 工程 (*.json)|*.json|所有文件 (*.*)|*.*";
            if (dlg.ShowDialog(this) == DialogResult.OK) {
                PostToWeb(new { type = "open-project", path = dlg.FileName });
            }
        }
    }

    void PickMediaFiles() {
        using (var dlg = new OpenFileDialog()) {
            dlg.Title = "导入本地视频 / 图片 / 音频素材";
            dlg.Multiselect = true;
            dlg.Filter = "媒体素材|*.mp4;*.mov;*.webm;*.mkv;*.png;*.jpg;*.jpeg;*.webp;*.mp3;*.wav;*.m4a;*.aac;*.flac|所有文件|*.*";
            if (dlg.ShowDialog(this) == DialogResult.OK) {
                foreach (var file in dlg.FileNames) {
                    HandleDroppedFile(file);
                }
            }
        }
    }

    void HandleDroppedFile(string filePath) {
        var name = Path.GetFileName(filePath).ToLowerInvariant();
        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        if (ext == ".json" && name != "编曲.json" && !name.EndsWith(".谱.json")) {
            PostToWeb(new { type = "open-project", path = filePath });
        } else if (name == "编曲.json" || name.EndsWith(".谱.json") || ext == ".mp3" || ext == ".wav" || ext == ".m4a" || ext == ".aac" || ext == ".flac" || ext == ".ogg") {
            PostToWeb(new { type = "import-jsonsound", path = filePath });
        } else if (ext == ".mp4" || ext == ".mov" || ext == ".webm" || ext == ".mkv" || ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp") {
            PostToWeb(new { type = "import-media", path = filePath });
        }
    }

    void PostToWeb(object payload) {
        try {
            if (web.CoreWebView2 != null) {
                web.CoreWebView2.PostWebMessageAsJson(Json.Serialize(payload));
            }
        } catch { }
    }
}

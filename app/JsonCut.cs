// JsonCut.exe — 白色极简 AI 视频剪辑可视化微调台（Win11 无边框融合标题栏 + WebView2 原生外壳）
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class JsonCutWindow : Form {
    static readonly string AppName = "JsonCut";
    const string SingleInstanceMutexName = @"Local\JsonCut_SingleInstance_Mutex_v1";
    const string SingleInstancePipeName = "JsonCut_SingleInstance_Pipe_v1";
    const int SW_RESTORE = 9;
    const int ASFW_ANY = -1;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const int JobObjectExtendedLimitInformation = 9;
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

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr how);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int dwProcessId);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int how);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int val, int size);
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr h, ref MARGINS pMarInset);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr hObject);

    readonly WebView2 web = new WebView2();
    readonly Label splash = new Label();
    readonly float scale;
    readonly object ipcLock = new object();
    string initialProjectArg;
    string pendingExternalProject;
    bool pendingActivate;
    bool serverStartRequested;
    bool webReady;
    volatile bool closing;
    Process serverProc;
    IntPtr serverJobHandle = IntPtr.Zero;
    bool lastMaximized;

    [STAThread]
    static void Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        var projectArg = ExtractProjectArg(args);

        bool createdNew;
        using (var mutex = new Mutex(true, SingleInstanceMutexName, out createdNew)) {
            if (!createdNew) {
                AllowSetForegroundWindow(ASFW_ANY);
                SendToRunningInstance(projectArg);
                return;
            }

            Directory.CreateDirectory(DataDir);
            using (var stopPipeEvent = new ManualResetEvent(false)) {
                var window = new JsonCutWindow(projectArg);
                var pipeThread = StartSingleInstancePipeServer(window, stopPipeEvent);
                try {
                    Application.Run(window);
                } finally {
                    stopPipeEvent.Set();
                    try { pipeThread.Join(500); } catch { }
                    window.StopServer();
                }
            }
        }
    }

    static string ExtractProjectArg(string[] args) {
        if (args == null || args.Length == 0) return "";
        string raw = null;
        for (int i = 0; i < args.Length; i++) {
            if (string.IsNullOrWhiteSpace(args[i])) continue;
            if (args[i] == "--project" && i + 1 < args.Length) {
                raw = args[++i];
                break;
            }
            if (!args[i].StartsWith("-")) {
                raw = args[i];
                break;
            }
        }
        if (string.IsNullOrWhiteSpace(raw)) return "";
        var cleaned = raw.Trim().Trim('"');
        try {
            return Path.GetFullPath(cleaned);
        } catch {
            return cleaned;
        }
    }

    static string NormalizeExternalProjectPath(string rawPath) {
        if (string.IsNullOrWhiteSpace(rawPath)) return null;
        var trimmed = rawPath.Trim().Trim('"');
        if (!trimmed.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) return null;
        try {
            return Path.GetFullPath(trimmed);
        } catch {
            return trimmed;
        }
    }

    static void SendToRunningInstance(string payload) {
        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < 4000) {
            try {
                using (var client = new NamedPipeClientStream(".", SingleInstancePipeName, PipeDirection.InOut)) {
                    int remaining = Math.Max(200, 4000 - (int)sw.ElapsedMilliseconds);
                    client.Connect(remaining);
                    using (var writer = new StreamWriter(client, new UTF8Encoding(false), 1024, true))
                    using (var reader = new StreamReader(client, Encoding.UTF8, false, 1024, true)) {
                        writer.WriteLine(payload ?? "");
                        writer.Flush();
                        reader.ReadLine();
                    }
                    return;
                }
            } catch (TimeoutException) {
                return;
            } catch (IOException) {
                Thread.Sleep(50);
            } catch {
                return;
            }
        }
    }

    static Thread StartSingleInstancePipeServer(JsonCutWindow window, ManualResetEvent stopEvent) {
        var thread = new Thread(() => {
            while (!stopEvent.WaitOne(0)) {
                NamedPipeServerStream server = null;
                try {
                    server = new NamedPipeServerStream(
                        SingleInstancePipeName,
                        PipeDirection.InOut,
                        4,
                        PipeTransmissionMode.Byte,
                        PipeOptions.Asynchronous);

                    var ar = server.BeginWaitForConnection(null, null);
                    int signaled = WaitHandle.WaitAny(new WaitHandle[] { ar.AsyncWaitHandle, stopEvent });
                    if (signaled != 0) break;

                    server.EndWaitForConnection(ar);

                    string line;
                    using (var reader = new StreamReader(server, Encoding.UTF8, false, 1024, true))
                    using (var writer = new StreamWriter(server, new UTF8Encoding(false), 1024, true)) {
                        line = reader.ReadLine();
                        writer.WriteLine("OK");
                        writer.Flush();
                    }

                    window.EnqueueExternalActivation(line ?? "");
                } catch {
                    if (stopEvent.WaitOne(0)) break;
                    Thread.Sleep(50);
                } finally {
                    if (server != null) {
                        try { server.Dispose(); } catch { }
                    }
                }
            }
        });
        thread.IsBackground = true;
        thread.Start();
        return thread;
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

        Shown += async (s, e) => {
            ProcessPendingIpc();
            await StartAsync();
        };
        FormClosing += (s, e) => {
            closing = true;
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
        AssignServerToKillOnCloseJob(proc);
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        return tcs.Task;
    }

    void AssignServerToKillOnCloseJob(Process proc) {
        try {
            var job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return;

            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
                BasicLimitInformation = new JOBOBJECT_BASIC_LIMIT_INFORMATION {
                    LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                }
            };
            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            bool ok;
            try {
                Marshal.StructureToPtr(info, ptr, false);
                ok = SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr, (uint)length);
            } finally {
                Marshal.FreeHGlobal(ptr);
            }

            if (!ok || !AssignProcessToJobObject(job, proc.Handle)) {
                CloseHandle(job);
                return;
            }

            var prev = Interlocked.Exchange(ref serverJobHandle, job);
            if (prev != IntPtr.Zero) {
                try { CloseHandle(prev); } catch { }
            }
        } catch { }
    }

    public void StopServer() {
        var proc = Interlocked.Exchange(ref serverProc, null);
        if (proc != null) {
            try {
                if (!proc.HasExited) {
                    KillProcessTree(proc.Id);
                    if (!proc.HasExited) {
                        proc.Kill();
                    }
                }
            } catch { }
            try { proc.Dispose(); } catch { }
        }
        var job = Interlocked.Exchange(ref serverJobHandle, IntPtr.Zero);
        if (job != IntPtr.Zero) {
            try { CloseHandle(job); } catch { }
        }
    }

    static void KillProcessTree(int pid) {
        try {
            using (var killer = Process.Start(new ProcessStartInfo("taskkill", "/T /F /PID " + pid) {
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            })) {
                if (killer != null) {
                    killer.WaitForExit(2500);
                }
            }
        } catch { }
    }

    public void EnqueueExternalActivation(string rawPath) {
        var cleanPath = NormalizeExternalProjectPath(rawPath);
        lock (ipcLock) {
            pendingActivate = true;
            if (!string.IsNullOrEmpty(cleanPath)) {
                pendingExternalProject = cleanPath;
            }
        }
        try {
            if (!IsDisposed && IsHandleCreated && !closing) {
                BeginInvoke((Action)ProcessPendingIpc);
            }
        } catch { }
    }

    void MarkWebReady() {
        webReady = true;
        ProcessPendingIpc();
    }

    void BringToFrontFromExternal() {
        if (IsDisposed || closing) return;
        if (WindowState == FormWindowState.Minimized || IsIconic(Handle)) {
            ShowWindow(Handle, SW_RESTORE);
        }
        if (!Visible) Show();
        Activate();
        SetForegroundWindow(Handle);
        if (GetForegroundWindow() != Handle && Visible) {
            bool prevTop = TopMost;
            try {
                TopMost = true;
                SetForegroundWindow(Handle);
            } finally {
                TopMost = prevTop;
            }
        }
    }

    void ProcessPendingIpc() {
        if (IsDisposed || closing) return;
        bool shouldActivate = false;
        string projectToOpen = null;
        lock (ipcLock) {
            if (pendingActivate) {
                shouldActivate = true;
                pendingActivate = false;
            }
            if (!string.IsNullOrEmpty(pendingExternalProject)) {
                if (!serverStartRequested) {
                    initialProjectArg = pendingExternalProject;
                    pendingExternalProject = null;
                } else if (webReady) {
                    projectToOpen = pendingExternalProject;
                    pendingExternalProject = null;
                }
            }
        }
        if (shouldActivate) {
            BringToFrontFromExternal();
        }
        if (!string.IsNullOrEmpty(projectToOpen)) {
            PostToWeb(new { type = "open-project", path = projectToOpen });
        }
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
            if (e.IsSuccess && !webReady) {
                var fallbackTimer = new System.Windows.Forms.Timer { Interval = 1000 };
                fallbackTimer.Tick += (ts, te) => {
                    fallbackTimer.Stop();
                    fallbackTimer.Dispose();
                    if (!webReady && !IsDisposed && !closing) MarkWebReady();
                };
                fallbackTimer.Start();
            }
        };

        web.CoreWebView2.WebMessageReceived += (s, e) => {
            try {
                var parsed = Json.DeserializeObject(e.WebMessageAsJson);
                var str = parsed as string;
                var dict = parsed as Dictionary<string, object>;

                if (dict != null && dict.ContainsKey("type")) {
                    var kind = Convert.ToString(dict["type"]);
                    if (kind == "web-ready") {
                        BeginInvoke((Action)MarkWebReady);
                    } else if (kind == "pick-json") {
                        BeginInvoke((Action)PickProjectJson);
                    } else if (kind == "pick-media") {
                        BeginInvoke((Action)PickMediaFiles);
                    } else if (kind == "window-drag") {
                        BeginInvoke((Action)(() => {
                            ReleaseCapture();
                            SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
                        }));
                    } else if (kind == "window-minimize") {
                        BeginInvoke((Action)(() => {
                            // 趁自己还在前台，允许录屏器把被录窗口切到前台
                            AllowSetForegroundWindow(ASFW_ANY);
                            WindowState = FormWindowState.Minimized;
                        }));
                    } else if (kind == "window-maximize") {
                        BeginInvoke((Action)(() => {
                            WindowState = WindowState == FormWindowState.Maximized
                                ? FormWindowState.Normal
                                : FormWindowState.Maximized;
                        }));
                    } else if (kind == "window-close") {
                        BeginInvoke((Action)Close);
                    }
                } else if (str == "drop" && e.AdditionalObjects != null) {
                    var paths = e.AdditionalObjects
                        .OfType<CoreWebView2File>()
                        .Select(f => f != null ? f.Path : null)
                        .Where(p => !string.IsNullOrEmpty(p))
                        .ToList();
                    if (paths.Count > 0) {
                        BeginInvoke((Action)(() => HandleDroppedFiles(paths)));
                    }
                }
            } catch { }
        };

        try {
            lock (ipcLock) {
                if (!string.IsNullOrEmpty(pendingExternalProject)) {
                    initialProjectArg = pendingExternalProject;
                    pendingExternalProject = null;
                }
                serverStartRequested = true;
            }
            var url = await StartBridgeServerAsync();
            web.CoreWebView2.Navigate(url);
        } catch (Exception ex) {
            if (!IsDisposed && !closing) {
                splash.Text = "启动 JsonCut 后台服务失败：\n\n" + ex.Message;
            }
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

    static bool IsProjectJsonFile(string filePath) {
        var name = Path.GetFileName(filePath).ToLowerInvariant();
        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        return ext == ".json" && name != "编曲.json" && !name.EndsWith(".谱.json");
    }

    void HandleDroppedFiles(IEnumerable<string> filePaths) {
        var projectFiles = new List<string>();
        var mediaFiles = new List<string>();
        foreach (var filePath in filePaths) {
            if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath)) continue;
            if (IsProjectJsonFile(filePath)) {
                projectFiles.Add(filePath);
            } else {
                mediaFiles.Add(filePath);
            }
        }

        if (projectFiles.Count > 0) {
            PostToWeb(new { type = "open-project", path = projectFiles[projectFiles.Count - 1] });
        }
        foreach (var mediaPath in mediaFiles) {
            HandleDroppedFile(mediaPath);
        }
    }

    void HandleDroppedFile(string filePath) {
        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath)) return;
        var name = Path.GetFileName(filePath).ToLowerInvariant();
        var ext = Path.GetExtension(filePath).ToLowerInvariant();
        if (IsProjectJsonFile(filePath)) {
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

// JsonCut 指定窗口录屏器。必须能被 Windows 自带的 .NET Framework 4 csc.exe（C# 5）编译。
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class JsonCutRec
{
    // ---------------- Win32 ----------------
    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; public int Width { get { return Right - Left; } } public int Height { get { return Bottom - Top; } } }
    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    struct WINDOWPLACEMENT { public int length, flags, showCmd; public POINT min, max; public RECT normal; }
    [StructLayout(LayoutKind.Sequential)]
    struct CURSORINFO { public int cbSize, flags; public IntPtr hCursor; public POINT pt; }
    [StructLayout(LayoutKind.Sequential)]
    struct ICONINFO { public bool fIcon; public int xHotspot, yHotspot; public IntPtr hbmMask, hbmColor; }
    [StructLayout(LayoutKind.Sequential)]
    struct BITMAPINFOHEADER { public int biSize, biWidth, biHeight; public short biPlanes, biBitCount; public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant; }
    [StructLayout(LayoutKind.Sequential)]
    struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public POINT pt; }

    delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLengthW(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int max);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int index);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO ci);
    [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr icon, out ICONINFO info);
    [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr icon, int cx, int cy, int step, IntPtr brush, int flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
    [DllImport("user32.dll")] static extern int GetMessageW(out MSG msg, IntPtr h, uint min, uint max);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int v);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowAttributeInt(IntPtr h, int attr, out int v, int size);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int rop);
    [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int sw, int sh, int rop);
    [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] static extern bool GdiFlush();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool MoveFileExW(string from, string to, uint flags);
    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);

    const int SRCCOPY = 0x00CC0020, CAPTUREBLT = 0x40000000, BLACKNESS = 0x00000042;
    // CAPTUREBLT 会让真实鼠标指针不停闪烁；Win8 起桌面必经 DWM 合成，不加它也能抓到分层窗口
    static readonly int SCREEN_ROP = Environment.OSVersion.Version >= new Version(6, 2) ? SRCCOPY : SRCCOPY | CAPTUREBLT;

    // ---------------- 画布 ----------------
    /// 顶朝下 32bpp DIB：Bits 里直接就是 FFmpeg 要的 BGRA。
    sealed class Canvas : IDisposable
    {
        public readonly int Width, Height;
        public IntPtr Dc, Bits;
        IntPtr bmp, old;

        public Canvas(int w, int h)
        {
            Width = w; Height = h;
            Dc = CreateCompatibleDC(IntPtr.Zero);
            BITMAPINFOHEADER bi = new BITMAPINFOHEADER();
            bi.biSize = Marshal.SizeOf(typeof(BITMAPINFOHEADER));
            bi.biWidth = w; bi.biHeight = -h; bi.biPlanes = 1; bi.biBitCount = 32;
            bmp = CreateDIBSection(Dc, ref bi, 0, out Bits, IntPtr.Zero, 0);
            if (bmp == IntPtr.Zero) { DeleteDC(Dc); throw new Exception("无法分配 " + w + "x" + h + " 的画面缓冲区"); }
            old = SelectObject(Dc, bmp);
        }

        public void Clear() { BitBlt(Dc, 0, 0, Width, Height, IntPtr.Zero, 0, 0, BLACKNESS); }

        public void Dispose()
        {
            if (Dc == IntPtr.Zero) return;
            SelectObject(Dc, old);
            DeleteObject(bmp);
            DeleteDC(Dc);
            Dc = IntPtr.Zero;
        }
    }

    static bool IsUniform(Canvas c, int x, int y, int w, int h)
    {
        GdiFlush();
        if (w <= 0 || h <= 0) return true;
        int first = Marshal.ReadInt32(c.Bits, (y * c.Width + x) * 4) & 0xFFFFFF;
        int[] row = new int[w];
        for (int j = y; j < y + h; j++)
        {
            Marshal.Copy(new IntPtr(c.Bits.ToInt64() + (long)(j * c.Width + x) * 4), row, 0, w);
            for (int i = 0; i < w; i++) if ((row[i] & 0xFFFFFF) != first) return false;
        }
        return true;
    }

    // ---------------- 窗口 ----------------
    class Win
    {
        public IntPtr Handle;
        public string Title, ProcessName;
        public int Pid, Width, Height;
        public bool Minimized;
    }

    static string TitleOf(IntPtr h)
    {
        int len = GetWindowTextLengthW(h);
        if (len <= 0) return "";
        StringBuilder sb = new StringBuilder(len + 2);
        GetWindowTextW(h, sb, sb.Capacity);
        return sb.ToString();
    }

    /// 去掉 Win10 起不可见的阴影边框后的可见矩形
    static RECT VisibleRect(IntPtr h, RECT window)
    {
        RECT r;
        try
        {
            if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) == 0
                && r.Width > 0 && r.Height > 0
                && r.Left >= window.Left && r.Top >= window.Top && r.Right <= window.Right && r.Bottom <= window.Bottom)
                return r;
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
        return window;
    }

    static bool IsCloaked(IntPtr h)
    {
        int v;
        try { return DwmGetWindowAttributeInt(h, 14, out v, 4) == 0 && v != 0; }
        catch (DllNotFoundException) { return false; }
        catch (EntryPointNotFoundException) { return false; }
    }

    static List<Win> ListWindows()
    {
        List<Win> result = new List<Win>();
        int self = Process.GetCurrentProcess().Id;
        EnumWindowsProc cb = delegate(IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h) || IsCloaked(h)) return true;
            if ((GetWindowLongW(h, -20) & 0x80) != 0) return true;          // WS_EX_TOOLWINDOW
            if (GetWindow(h, 4) != IntPtr.Zero) return true;                 // GW_OWNER
            string title = TitleOf(h);
            if (title.Trim().Length == 0 || title == "Program Manager") return true;
            StringBuilder cls = new StringBuilder(256);
            GetClassNameW(h, cls, cls.Capacity);
            string c = cls.ToString();
            if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (pid == self) return true;

            bool min = IsIconic(h);
            RECT r;
            if (min)
            {
                WINDOWPLACEMENT p = new WINDOWPLACEMENT();
                p.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
                if (!GetWindowPlacement(h, ref p)) return true;
                r = p.normal;
            }
            else
            {
                if (!GetWindowRect(h, out r)) return true;
                r = VisibleRect(h, r);
            }
            // 最小化窗口不按尺寸过滤：个别环境给出的还原矩形是图标大小
            if (!min && (r.Width <= 80 || r.Height <= 60)) return true;

            Win w = new Win();
            w.Handle = h; w.Title = title; w.Pid = (int)pid; w.Width = r.Width; w.Height = r.Height; w.Minimized = min;
            try { using (Process proc = Process.GetProcessById((int)pid)) w.ProcessName = proc.ProcessName; }
            catch (Exception) { w.ProcessName = ""; }
            result.Add(w);
            return true;
        };
        EnumWindows(cb, IntPtr.Zero);
        GC.KeepAlive(cb);
        return result;
    }

    static string Json(string s)
    {
        StringBuilder sb = new StringBuilder("\"");
        foreach (char c in s ?? "")
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < 0x20 || c == 0x2028 || c == 0x2029 || char.IsSurrogate(c))
                sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.Append('"').ToString();
    }

    static void Print(string text)
    {
        // winexe 没有控制台，Console.OutputEncoding 会抛异常，直接写字节
        byte[] bytes = new UTF8Encoding(false).GetBytes(text + "\n");
        using (Stream o = Console.OpenStandardOutput()) o.Write(bytes, 0, bytes.Length);
    }

    static void PrintErr(string text)
    {
        byte[] bytes = new UTF8Encoding(false).GetBytes(text + "\n");
        using (Stream o = Console.OpenStandardError()) o.Write(bytes, 0, bytes.Length);
    }

    static void Focus(IntPtr h)
    {
        // 后台进程直接 SetForegroundWindow 常被系统拒绝，借用当前前台线程的输入队列
        uint pid;
        uint fg = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        uint me = GetCurrentThreadId();
        bool attached = fg != 0 && fg != me && AttachThreadInput(me, fg, true);
        BringWindowToTop(h);
        SetForegroundWindow(h);
        if (attached) AttachThreadInput(me, fg, false);
    }

    // ---------------- 抓帧 ----------------
    static void DrawCursor(IntPtr dc, int originX, int originY, RECT bounds, IntPtr onlyWindow)
    {
        CURSORINFO ci = new CURSORINFO();
        ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
        if (!GetCursorInfo(ref ci) || (ci.flags & 1) == 0 || ci.hCursor == IntPtr.Zero) return;
        if (ci.pt.X < bounds.Left || ci.pt.X >= bounds.Right || ci.pt.Y < bounds.Top || ci.pt.Y >= bounds.Bottom) return;
        if (onlyWindow != IntPtr.Zero && GetAncestor(WindowFromPoint(ci.pt), 2) != onlyWindow) return;
        ICONINFO ii;
        if (!GetIconInfo(ci.hCursor, out ii)) return;
        DrawIconEx(dc, ci.pt.X - originX - ii.xHotspot, ci.pt.Y - originY - ii.yHotspot, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
        if (ii.hbmMask != IntPtr.Zero) DeleteObject(ii.hbmMask);
        if (ii.hbmColor != IntPtr.Zero) DeleteObject(ii.hbmColor);
    }

    sealed class Grabber : IDisposable
    {
        public IntPtr Target;          // Zero = 整屏
        public bool FromScreen;        // PrintWindow 不可用时改从屏幕拷贝
        public bool Cursor = true;
        Canvas temp;

        Canvas Temp(int w, int h)
        {
            if (temp == null || temp.Width != w || temp.Height != h)
            {
                if (temp != null) temp.Dispose();
                temp = new Canvas(w, h);
            }
            return temp;
        }

        /// 抓一帧到 temp，返回有效区域在 temp 内的位置；拿不到返回 null
        public Canvas Grab(out Rectangle area)
        {
            area = Rectangle.Empty;
            RECT wr, vr;
            if (Target == IntPtr.Zero)
            {
                wr = new RECT();
                wr.Right = GetSystemMetrics(0); wr.Bottom = GetSystemMetrics(1);
                vr = wr;
            }
            else
            {
                if (IsIconic(Target) || !GetWindowRect(Target, out wr)) return null;
                vr = VisibleRect(Target, wr);
            }
            if (vr.Width <= 0 || vr.Height <= 0) return null;

            bool screen = Target == IntPtr.Zero || FromScreen;
            Canvas c = screen ? Temp(vr.Width, vr.Height) : Temp(wr.Width, wr.Height);
            if (screen)
            {
                IntPtr desk = GetDC(IntPtr.Zero);
                bool ok = BitBlt(c.Dc, 0, 0, vr.Width, vr.Height, desk, vr.Left, vr.Top, SCREEN_ROP);
                ReleaseDC(IntPtr.Zero, desk);
                if (!ok) return null;   // 锁屏或 UAC 安全桌面
                area = new Rectangle(0, 0, vr.Width, vr.Height);
                if (Cursor) DrawCursor(c.Dc, vr.Left, vr.Top, vr, Target);
            }
            else
            {
                if (!PrintWindow(Target, c.Dc, 2)) return null;   // PW_RENDERFULLCONTENT
                area = new Rectangle(vr.Left - wr.Left, vr.Top - wr.Top, vr.Width, vr.Height);
                if (Cursor) DrawCursor(c.Dc, wr.Left, wr.Top, vr, Target);
            }
            return c;
        }

        /// 开录前判断 PrintWindow 能否拿到画面
        public void ChooseEngine()
        {
            if (Target == IntPtr.Zero) return;
            for (int i = 0; i < 5; i++)
            {
                Rectangle a;
                Canvas c = Grab(out a);
                if (c != null && !IsUniform(c, a.X, a.Y, a.Width, a.Height)) return;
                Thread.Sleep(100);
            }
            FromScreen = true;
            Rectangle area;
            Canvas s = Grab(out area);
            if (s == null || IsUniform(s, area.X, area.Y, area.Width, area.Height)) FromScreen = false;
        }

        public void Dispose() { if (temp != null) temp.Dispose(); temp = null; }
    }

    /// 等比缩放居中放进固定尺寸的画布
    static void Compose(Canvas src, Rectangle a, Canvas dst)
    {
        // 起始尺寸被裁成偶数会差 1 像素，这时直接拷贝避免整幅重采样发虚
        if (a.Width - dst.Width >= 0 && a.Width - dst.Width <= 1 && a.Height - dst.Height >= 0 && a.Height - dst.Height <= 1)
        {
            BitBlt(dst.Dc, 0, 0, dst.Width, dst.Height, src.Dc, a.X, a.Y, SRCCOPY);
        }
        else
        {
            double s = Math.Min((double)dst.Width / a.Width, (double)dst.Height / a.Height);
            int w = Math.Max(1, (int)Math.Round(a.Width * s)), h = Math.Max(1, (int)Math.Round(a.Height * s));
            dst.Clear();
            SetStretchBltMode(dst.Dc, 4);   // HALFTONE
            StretchBlt(dst.Dc, (dst.Width - w) / 2, (dst.Height - h) / 2, w, h, src.Dc, a.X, a.Y, a.Width, a.Height, SRCCOPY);
        }
        GdiFlush();
    }

    // ---------------- 状态文件 ----------------
    class Status
    {
        public string Path, State = "starting", Title = "", Engine = "", Error, Output = "";
        public int Width, Height, Fps = 30;
        public long Frames;
        public double Elapsed;
        readonly object gate = new object();

        public void Write()
        {
            if (Path == null) return;
            lock (gate)
            {
                CultureInfo inv = CultureInfo.InvariantCulture;
                StringBuilder sb = new StringBuilder("{");
                sb.Append("\"status\":").Append(Json(State));
                sb.Append(",\"elapsedSec\":").Append(Elapsed.ToString("0.###", inv));
                if (State == "done") sb.Append(",\"durationSec\":").Append(((double)Frames / Fps).ToString("0.###", inv));
                sb.Append(",\"targetTitle\":").Append(Json(Title));
                sb.Append(",\"outputPath\":").Append(Json(Output));
                sb.Append(",\"width\":").Append(Width).Append(",\"height\":").Append(Height);
                sb.Append(",\"engine\":").Append(Json(Engine));
                if (Error != null) sb.Append(",\"error\":").Append(Json(Error));
                sb.Append(",\"pid\":").Append(Process.GetCurrentProcess().Id).Append('}');
                try
                {
                    string tmp = Path + ".tmp";
                    File.WriteAllText(tmp, sb.ToString(), new UTF8Encoding(false));
                    // 读方正打开着文件时替换会失败，稍等重试
                    for (int i = 0; i < 20 && !MoveFileExW(tmp, Path, 1); i++) Thread.Sleep(10);
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }

    // ---------------- FFmpeg ----------------
    static string Quote(string a)
    {
        if (a.Length > 0 && a.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) return a;
        StringBuilder sb = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in a)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') sb.Append('\\', slashes * 2 + 1);
            else sb.Append('\\', slashes);
            slashes = 0;
            sb.Append(c);
        }
        return sb.Append('\\', slashes * 2).Append('"').ToString();
    }

    class Ffmpeg
    {
        public Process Process;
        readonly Queue<string> tail = new Queue<string>();

        public Ffmpeg(string exe, bool stdin, params string[] args)
        {
            StringBuilder sb = new StringBuilder();
            foreach (string a in args) sb.Append(Quote(a)).Append(' ');
            ProcessStartInfo si = new ProcessStartInfo(exe, sb.ToString());
            si.UseShellExecute = false;
            si.CreateNoWindow = true;
            si.RedirectStandardInput = stdin;
            si.RedirectStandardError = true;
            si.StandardErrorEncoding = Encoding.UTF8;
            Process = Process.Start(si);
            Process.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
            {
                if (e.Data == null) return;
                lock (tail) { tail.Enqueue(e.Data); while (tail.Count > 12) tail.Dequeue(); }
            };
            Process.BeginErrorReadLine();
        }

        public string Tail() { lock (tail) return string.Join("\n", tail.ToArray()); }

        public bool Wait()
        {
            if (!Process.WaitForExit(600000)) { try { Process.Kill(); } catch (Exception) { } return false; }
            Process.WaitForExit();
            return Process.ExitCode == 0;
        }
    }

    // ---------------- 命令 ----------------
    static Dictionary<string, string> ParseArgs(string[] args)
    {
        Dictionary<string, string> d = new Dictionary<string, string>();
        for (int i = 1; i < args.Length; i++)
        {
            if (!args[i].StartsWith("--")) continue;
            string key = args[i].Substring(2);
            if (key == "screen" || key == "no-cursor" || key == "no-focus") d[key] = "1";
            else if (i + 1 < args.Length) d[key] = args[++i];
        }
        return d;
    }

    static string Get(Dictionary<string, string> d, string key)
    {
        string v;
        return d.TryGetValue(key, out v) ? v : null;
    }

    static IntPtr ParseHwnd(string s) { return new IntPtr(long.Parse(s, CultureInfo.InvariantCulture)); }

    static int RunList()
    {
        StringBuilder sb = new StringBuilder("[");
        foreach (Win w in ListWindows())
        {
            if (sb.Length > 1) sb.Append(',');
            sb.Append("{\"id\":\"").Append(w.Handle.ToInt64()).Append("\",\"title\":").Append(Json(w.Title))
              .Append(",\"process\":").Append(Json(w.ProcessName)).Append(",\"pid\":").Append(w.Pid)
              .Append(",\"width\":").Append(w.Width).Append(",\"height\":").Append(w.Height)
              .Append(",\"minimized\":").Append(w.Minimized ? "true" : "false").Append('}');
        }
        Print(sb.Append(']').ToString());
        return 0;
    }

    static int RunThumb(Dictionary<string, string> o)
    {
        IntPtr h = ParseHwnd(Get(o, "hwnd"));
        int max = Get(o, "max") == null ? 360 : Math.Max(32, int.Parse(Get(o, "max")));
        if (!IsWindow(h) || IsIconic(h)) return 2;
        using (Grabber g = new Grabber())
        {
            g.Target = h;
            g.Cursor = false;
            Rectangle a;
            Canvas c = g.Grab(out a);
            if (c == null || IsUniform(c, a.X, a.Y, a.Width, a.Height))
            {
                g.FromScreen = true;
                c = g.Grab(out a);
                if (c == null) return 2;
            }
            GdiFlush();
            double s = Math.Min(1.0, (double)max / Math.Max(a.Width, a.Height));
            int w = Math.Max(1, (int)(a.Width * s)), ht = Math.Max(1, (int)(a.Height * s));
            using (Bitmap full = new Bitmap(c.Width, c.Height, c.Width * 4, PixelFormat.Format32bppRgb, c.Bits))
            using (Bitmap small = new Bitmap(w, ht, PixelFormat.Format24bppRgb))
            {
                using (Graphics gr = Graphics.FromImage(small))
                {
                    gr.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    gr.DrawImage(full, new Rectangle(0, 0, w, ht), a, GraphicsUnit.Pixel);
                }
                small.Save(Get(o, "out"), ImageFormat.Jpeg);
            }
        }
        return 0;
    }

    static volatile bool stopRequested;

    static void StartHotkey()
    {
        Thread t = new Thread(delegate()
        {
            // Ctrl+Shift+F9；热键消息只投递给注册它的线程
            if (!RegisterHotKey(IntPtr.Zero, 1, 0x4000 | 0x2 | 0x4, 0x78)) return;
            MSG msg;
            while (GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0)
                if (msg.message == 0x0312) stopRequested = true;
        });
        t.IsBackground = true;
        t.Start();
    }

    static int RunRecord(Dictionary<string, string> o)
    {
        Status st = new Status();
        st.Path = Get(o, "status-file");
        try
        {
            return Record(o, st);
        }
        catch (Exception e)
        {
            st.Error = e is Win32Exception ? "无法启动 FFmpeg：" + e.Message : e.Message;
            st.State = "error";
            st.Write();
            PrintErr(st.Error);
            return 1;
        }
    }

    static int Record(Dictionary<string, string> o, Status st)
    {
        CultureInfo inv = CultureInfo.InvariantCulture;
        string output = Path.GetFullPath(Get(o, "out"));
        string ffmpeg = Get(o, "ffmpeg") ?? "ffmpeg";
        string stopFile = Get(o, "stop-file");
        int fps = Get(o, "fps") == null ? 30 : Math.Max(1, Math.Min(60, int.Parse(Get(o, "fps"), inv)));
        double duration = Get(o, "duration") == null ? 0 : double.Parse(Get(o, "duration"), inv);
        st.Output = output;
        st.Fps = fps;

        IntPtr target = IntPtr.Zero;
        if (o.ContainsKey("screen"))
        {
            st.Title = "整个屏幕";
        }
        else if (o.ContainsKey("hwnd"))
        {
            target = ParseHwnd(Get(o, "hwnd"));
            if (!IsWindow(target)) throw new Exception("窗口不存在，可能已经关闭；请重新选择");
            st.Title = TitleOf(target);
        }
        else
        {
            string want = Get(o, "title") ?? "";
            List<Win> all = ListWindows();
            Win found = all.Find(delegate(Win w) { return w.Title.IndexOf(want, StringComparison.OrdinalIgnoreCase) >= 0; });
            if (want.Length == 0 || found == null)
                throw new Exception("找不到标题包含「" + want + "」的窗口。当前可录：" +
                    string.Join("；", all.ConvertAll<string>(delegate(Win w) { return w.Title; }).ToArray()));
            target = found.Handle;
            st.Title = found.Title;
        }

        if (target != IntPtr.Zero)
        {
            bool restored = IsIconic(target);
            if (restored)
            {
                // 进程里第一次 ShowWindow 可能被启动参数（windowsHide）顶替，再调一次才可靠
                ShowWindow(target, 4);   // SW_SHOWNOACTIVATE
                ShowWindow(target, 4);
            }
            if (!o.ContainsKey("no-focus")) Focus(target);
            if (restored || !o.ContainsKey("no-focus")) Thread.Sleep(350);
        }

        using (Grabber grab = new Grabber())
        {
            grab.Target = target;
            grab.Cursor = !o.ContainsKey("no-cursor");
            grab.ChooseEngine();
            Rectangle area;
            Canvas first = grab.Grab(out area);
            if (first == null) throw new Exception("拿不到窗口画面（窗口已最小化、被关闭，或屏幕处于锁定状态）");

            st.Width = Math.Max(2, area.Width & ~1);
            st.Height = Math.Max(2, area.Height & ~1);
            st.Engine = target == IntPtr.Zero ? "screen" : grab.FromScreen ? "screen-region" : "printwindow";

            using (Canvas canvas = new Canvas(st.Width, st.Height))
            {
                Compose(first, area, canvas);
                byte[] frame = new byte[st.Width * st.Height * 4];
                Marshal.Copy(canvas.Bits, frame, 0, frame.Length);

                // 边录边写分片 MP4：进程被强杀时已录部分仍能抢救出来，正常收尾再转 faststart
                string part = output + ".part.mp4";
                Directory.CreateDirectory(Path.GetDirectoryName(output));
                Ffmpeg enc = new Ffmpeg(ffmpeg, true,
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "rawvideo", "-pix_fmt", "bgra", "-s", st.Width + "x" + st.Height, "-r", fps.ToString(inv), "-i", "-",
                    "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                    "-g", (fps * 2).ToString(inv), "-movflags", "+frag_keyframe+empty_moov", "-f", "mp4", part);

                StartHotkey();
                timeBeginPeriod(1);
                st.State = "recording";
                st.Write();

                Stopwatch clock = Stopwatch.StartNew();
                Thread heartbeat = new Thread(delegate()
                {
                    while (st.State == "recording" || st.State == "finishing")
                    {
                        if (st.State == "recording") st.Elapsed = clock.Elapsed.TotalSeconds;
                        st.Write();
                        Thread.Sleep(400);
                    }
                });
                heartbeat.IsBackground = true;
                heartbeat.Start();

                long maxFrames = duration > 0 ? Math.Max(1, (long)Math.Round(duration * fps)) : long.MaxValue;
                bool broken = false;
                int failures = 0;
                Stream pipe = enc.Process.StandardInput.BaseStream;
                try
                {
                    pipe.Write(frame, 0, frame.Length);
                    st.Frames = 1;
                    while (st.Frames < maxFrames)
                    {
                        if (stopRequested || (stopFile != null && File.Exists(stopFile))) break;
                        if (target != IntPtr.Zero && !IsWindow(target)) break;
                        if (enc.Process.HasExited) { broken = true; break; }

                        double now = clock.Elapsed.TotalSeconds;
                        long due = Math.Min(maxFrames, (long)(now * fps) + 1);
                        if (st.Frames >= due)
                        {
                            Thread.Sleep(Math.Max(1, Math.Min(50, (int)((st.Frames / (double)fps - now) * 1000))));
                            continue;
                        }

                        Canvas c = grab.Grab(out area);
                        if (c != null)
                        {
                            Compose(c, area, canvas);
                            Marshal.Copy(canvas.Bits, frame, 0, frame.Length);
                            failures = 0;
                        }
                        else if (target != IntPtr.Zero && !IsIconic(target) && !grab.FromScreen && ++failures > fps)
                        {
                            grab.FromScreen = true;
                            st.Engine = "screen-region";
                        }

                        // 抓得慢就用同一帧补齐时间槽，保证成片时长等于实际时长
                        due = Math.Min(maxFrames, (long)(clock.Elapsed.TotalSeconds * fps) + 1);
                        for (int burst = 0; st.Frames < due && burst < fps; burst++)
                        {
                            pipe.Write(frame, 0, frame.Length);
                            st.Frames++;
                        }
                    }
                    long end = duration > 0 && st.Frames >= maxFrames ? maxFrames
                        : Math.Min(maxFrames, (long)Math.Round(clock.Elapsed.TotalSeconds * fps));
                    st.Elapsed = clock.Elapsed.TotalSeconds;
                    st.State = "finishing";
                    st.Write();
                    while (!broken && st.Frames < end)
                    {
                        pipe.Write(frame, 0, frame.Length);
                        st.Frames++;
                    }
                }
                catch (IOException) { broken = true; }
                st.State = "finishing";

                try { enc.Process.StandardInput.Close(); }
                catch (IOException) { broken = true; }
                bool ok = enc.Wait() && !broken;

                if (File.Exists(part) && new FileInfo(part).Length > 0)
                {
                    Ffmpeg mux = new Ffmpeg(ffmpeg, false, "-y", "-hide_banner", "-loglevel", "error",
                        "-i", part, "-c", "copy", "-movflags", "+faststart", output);
                    if (mux.Wait()) File.Delete(part);
                    else if (ok) { File.Delete(output); File.Move(part, output); }
                }

                st.Elapsed = (double)st.Frames / fps;
                if (ok && File.Exists(output))
                {
                    st.State = "done";
                }
                else
                {
                    st.Error = "FFmpeg 编码失败：" + enc.Tail();
                    st.State = "error";
                }
                heartbeat.Join(2000);
                st.Write();
                return st.State == "done" ? 0 : 1;
            }
        }
    }

    static void SetDpiAware()
    {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; }
        catch (EntryPointNotFoundException) { }
        try { if (SetProcessDpiAwareness(2) == 0) return; }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
        SetProcessDPIAware();
    }

    static int Main(string[] args)
    {
        SetDpiAware();
        try
        {
            string cmd = args.Length > 0 ? args[0] : "";
            if (cmd == "list") return RunList();
            if (cmd == "thumb") return RunThumb(ParseArgs(args));
            if (cmd == "record") return RunRecord(ParseArgs(args));
            PrintErr("用法: JsonCutRec list | thumb --hwnd N --out x.jpg [--max 360] | record (--hwnd N|--title 子串|--screen) --out x.mp4 --ffmpeg 路径 --stop-file 路径 --status-file 路径 [--fps 30] [--duration 秒] [--no-cursor] [--no-focus]");
            return 64;
        }
        catch (Exception e)
        {
            PrintErr(e.Message);
            return 1;
        }
    }
}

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
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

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
    struct SIZE { public int W, H; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct BLENDFUNCTION { public byte Op, Flags, Alpha, Format; }
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct WAVEFORMATEX { public ushort Tag, Channels; public uint Rate, BytesPerSec; public ushort Align, Bits, Extra; }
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
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h, uint affinity);
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref POINT pos, ref SIZE size, IntPtr src, ref POINT srcPos, int key, ref BLENDFUNCTION blend, int flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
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
    [DllImport("kernel32.dll")] static extern void RtlMoveMemory(IntPtr dst, IntPtr src, IntPtr bytes);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(SafeFileHandle file, IntPtr data, int bytes, out int written, IntPtr overlapped);
    [DllImport("combase.dll")] static extern int RoInitialize(int type);
    [DllImport("combase.dll", CharSet = CharSet.Unicode)] static extern int WindowsCreateString(string s, int length, out IntPtr hstring);
    [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr hstring);
    [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr className, ref Guid iid, out IntPtr factory);
    [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int driver, IntPtr software, uint flags, IntPtr levels, uint levelCount, uint sdk, out IntPtr device, out int level, out IntPtr context);
    [DllImport("d3d11.dll")] static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi, out IntPtr device);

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

    static bool IsForeground(IntPtr h)
    {
        IntPtr f = GetForegroundWindow();
        return f == h || (f != IntPtr.Zero && GetAncestor(f, 3) == h);   // GA_ROOTOWNER：弹窗在前也算
    }

    /// 切到前台并确认生效，返回试了几次，-1 表示没切成。已经在前台就什么都不做，以免打乱它正在处理的输入
    static int Focus(IntPtr h)
    {
        for (int i = 0; i < 12; i++)
        {
            if (IsForeground(h)) return i;
            uint pid;
            uint fg = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
            uint me = GetCurrentThreadId();
            // 后台进程直接切换常被系统拒绝，隔次借用当前前台线程的输入队列
            bool attached = i % 2 == 1 && fg != 0 && fg != me && AttachThreadInput(me, fg, true);
            BringWindowToTop(h);
            SetForegroundWindow(h);
            if (attached) AttachThreadInput(me, fg, false);
            Thread.Sleep(60);
        }
        return IsForeground(h) ? 12 : -1;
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

    // ---------------- Windows.Graphics.Capture ----------------
    /// 由显卡把窗口画面送过来，大窗口、游戏也能跟上帧率（Win10 1903 起）。
    /// C# 5 没有 WinRT 投影，这里按接口的函数表序号直接调用。
    sealed class GpuCapture : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        struct TEXTURE { public int Width, Height, Mips, Array, Format, Samples, Quality, Usage, Bind, Cpu, Misc; }
        [StructLayout(LayoutKind.Sequential)]
        struct MAPPED { public IntPtr Data; public int Pitch, Depth; }

        delegate int Call(IntPtr self);
        delegate int Query(IntPtr self, ref Guid iid, out IntPtr result);
        delegate int GetObject(IntPtr self, out IntPtr result);
        delegate int GetSize(IntPtr self, out SIZE size);
        delegate int GetTime(IntPtr self, out long hns);
        delegate int SetBool(IntPtr self, byte value);
        delegate int CreateItem(IntPtr self, IntPtr target, ref Guid iid, out IntPtr item);
        delegate int CreatePool(IntPtr self, IntPtr device, int format, int buffers, SIZE size, out IntPtr pool);
        delegate int RecreatePool(IntPtr self, IntPtr device, int format, int buffers, SIZE size);
        delegate int CreateSession(IntPtr self, IntPtr item, out IntPtr session);
        delegate int CreateTexture(IntPtr self, ref TEXTURE desc, IntPtr data, out IntPtr texture);
        delegate int MapTexture(IntPtr self, IntPtr texture, int sub, int mode, int flags, out MAPPED mapped);
        delegate void UnmapTexture(IntPtr self, IntPtr texture, int sub);
        delegate void CopyTexture(IntPtr self, IntPtr dst, IntPtr src);

        const int BGRA = 87, BUFFERS = 3;

        IntPtr device, context, winrtDevice, item, pool, session, staging, latest;
        SIZE poolSize;
        public SIZE Content;            // 最近一帧里有效画面的大小
        public bool DrawsCursor;        // 老系统关不掉系统自己画的指针
        public double Latency;          // 画面合成后多少秒才交到我们手里

        static T Method<T>(IntPtr o, int slot) where T : class
        {
            return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(o), slot * IntPtr.Size), typeof(T));
        }
        static void Check(int hr, string step) { if (hr < 0) throw new Exception(step + " 0x" + hr.ToString("X8")); }
        static IntPtr As(IntPtr o, string iid)
        {
            Guid id = new Guid(iid);
            IntPtr r;
            return Method<Query>(o, 0)(o, ref id, out r) < 0 ? IntPtr.Zero : r;
        }
        static void Free(ref IntPtr o) { if (o != IntPtr.Zero) Marshal.Release(o); o = IntPtr.Zero; }
        static void CloseAndFree(ref IntPtr o)
        {
            if (o == IntPtr.Zero) return;
            IntPtr closable = As(o, "30D5A829-7FA4-4026-83BB-D75BAE4EA99E");
            if (closable != IntPtr.Zero) { Method<Call>(closable, 6)(closable); Free(ref closable); }
            Free(ref o);
        }
        static IntPtr Factory(string name, string iid)
        {
            IntPtr text, factory;
            Guid id = new Guid(iid);
            Check(WindowsCreateString(name, name.Length, out text), name);
            int hr = RoGetActivationFactory(text, ref id, out factory);
            WindowsDeleteString(text);
            Check(hr, name);
            return factory;
        }

        /// target 为 Zero 时抓主显示器
        public GpuCapture(IntPtr target)
        {
            try
            {
                RoInitialize(1);
                int level;
                // 先用显卡；没有显卡的机器（虚拟机）用软件设备
                if (D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out device, out level, out context) < 0)
                    Check(D3D11CreateDevice(IntPtr.Zero, 5, IntPtr.Zero, 0x20, IntPtr.Zero, 0, 7, out device, out level, out context), "D3D11");
                IntPtr dxgi = As(device, "54EC77FA-1377-44E6-8C32-88FD5F44C84C"), inspectable;
                int hr = CreateDirect3D11DeviceFromDXGIDevice(dxgi, out inspectable);
                Free(ref dxgi);
                Check(hr, "Direct3DDevice");
                winrtDevice = As(inspectable, "A37624AB-8D5F-4650-9D3E-9EAE3D9BC670");
                Free(ref inspectable);

                IntPtr factory = Factory("Windows.Graphics.Capture.GraphicsCaptureItem", "3628E81B-3CAC-4C60-B7F4-23CE0E0C3356");
                Guid itemId = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
                hr = Method<CreateItem>(factory, target == IntPtr.Zero ? 4 : 3)(factory, target == IntPtr.Zero ? MonitorFromWindow(IntPtr.Zero, 1) : target, ref itemId, out item);
                Free(ref factory);
                Check(hr, "CaptureItem");
                Check(Method<GetSize>(item, 7)(item, out poolSize), "Size");
                poolSize.W = Math.Max(1, poolSize.W); poolSize.H = Math.Max(1, poolSize.H);

                factory = Factory("Windows.Graphics.Capture.Direct3D11CaptureFramePool", "589B103F-6BBC-5DF5-A991-02E28B3B66D5");
                hr = Method<CreatePool>(factory, 6)(factory, winrtDevice, BGRA, BUFFERS, poolSize, out pool);
                Free(ref factory);
                Check(hr, "FramePool");
                Check(Method<CreateSession>(pool, 10)(pool, item, out session), "Session");

                IntPtr s2 = As(session, "2C39AE40-7D2E-5044-804E-8B6799D4CF9E");       // 指针由我们自己画
                DrawsCursor = s2 == IntPtr.Zero || Method<SetBool>(s2, 7)(s2, 0) < 0;
                Free(ref s2);
                IntPtr s3 = As(session, "F2CDD966-22AE-5EA1-9596-3A289344C3BE");       // Win11 起可以去掉窗口四周的提示边框
                if (s3 != IntPtr.Zero) Method<SetBool>(s3, 7)(s3, 0);
                Free(ref s3);
                Check(Method<Call>(session, 6)(session), "StartCapture");
            }
            catch (Exception) { Dispose(); throw; }
        }

        /// 只留最新的一帧，旧的还给系统；要经常调用，否则缓冲区占满后拿到的是旧画面
        public void Poll()
        {
            bool got = false;
            while (true)
            {
                IntPtr frame;
                Check(Method<GetObject>(pool, 7)(pool, out frame), "NextFrame");
                if (frame == IntPtr.Zero) break;
                got = true;
                CloseAndFree(ref latest);
                latest = frame;
            }
            long hns;
            if (!got || Method<GetTime>(latest, 7)(latest, out hns) < 0) return;
            double lag = (RecClock.NowHns() - hns) / 1e7;
            if (lag <= 0 || lag > 0.25) return;
            // 取得晚也会让它变大，所以变小时跟得快，变大时跟得慢
            Latency = Latency == 0 ? lag : Latency + (lag - Latency) * (lag < Latency ? 0.3 : 0.03);
        }

        /// 把最新一帧拷到内存可读的纹理；没有新画面返回 false
        public bool Take()
        {
            Poll();
            if (latest == IntPtr.Zero) return false;
            IntPtr surface = IntPtr.Zero, access = IntPtr.Zero, texture = IntPtr.Zero;
            try
            {
                SIZE size;
                Check(Method<GetSize>(latest, 8)(latest, out size), "ContentSize");
                Check(Method<GetObject>(latest, 6)(latest, out surface), "Surface");
                access = As(surface, "A9B3D012-3DF2-4EE3-B8D1-8695F457D3C1");
                Guid id = new Guid("6F15AAF2-D208-4E89-9AB4-489535D34F9C");
                Check(Method<Query>(access, 3)(access, ref id, out texture), "Texture");
                if (staging == IntPtr.Zero)
                {
                    TEXTURE d = new TEXTURE();
                    d.Width = poolSize.W; d.Height = poolSize.H; d.Mips = 1; d.Array = 1; d.Format = BGRA; d.Samples = 1;
                    d.Usage = 3; d.Cpu = 0x20000;   // STAGING，CPU 可读
                    Check(Method<CreateTexture>(device, 5)(device, ref d, IntPtr.Zero, out staging), "Staging");
                }
                Method<CopyTexture>(context, 47)(context, staging, texture);
                Content.W = Math.Min(size.W, poolSize.W); Content.H = Math.Min(size.H, poolSize.H);
                Free(ref texture);
                Free(ref access);
                Free(ref surface);
                CloseAndFree(ref latest);
                if ((size.W != poolSize.W || size.H != poolSize.H) && size.W > 0 && size.H > 0)
                {
                    // 窗口改了大小：这一帧先用，之后按新尺寸收
                    resized = true;
                    nextSize = size;
                }
                return true;
            }
            finally { Free(ref texture); Free(ref access); Free(ref surface); }
        }
        bool resized;
        SIZE nextSize;

        /// 把 Take 到的画面左上角 dst 大小的部分拷出来
        public void CopyTo(Canvas dst)
        {
            MAPPED m;
            Check(Method<MapTexture>(context, 14)(context, staging, 0, 1, 0, out m), "Map");
            try
            {
                int row = Math.Min(dst.Width, poolSize.W) * 4, rows = Math.Min(dst.Height, poolSize.H);
                if (m.Pitch == row && dst.Width * 4 == row) RtlMoveMemory(dst.Bits, m.Data, new IntPtr((long)row * rows));
                else for (int y = 0; y < rows; y++)
                    RtlMoveMemory(new IntPtr(dst.Bits.ToInt64() + (long)y * dst.Width * 4), new IntPtr(m.Data.ToInt64() + (long)y * m.Pitch), new IntPtr(row));
            }
            finally { Method<UnmapTexture>(context, 15)(context, staging, 0); }
            if (!resized) return;
            resized = false;
            poolSize = nextSize;
            Free(ref staging);
            Check(Method<RecreatePool>(pool, 6)(pool, winrtDevice, BGRA, BUFFERS, poolSize), "Recreate");
        }
        public bool Readable { get { return staging != IntPtr.Zero; } }

        public void Dispose()
        {
            CloseAndFree(ref latest);
            CloseAndFree(ref session);
            CloseAndFree(ref pool);
            Free(ref item); Free(ref staging); Free(ref winrtDevice); Free(ref context); Free(ref device);
        }
    }

    sealed class Grabber : IDisposable
    {
        public IntPtr Target;          // Zero = 整屏
        public bool FromScreen;        // PrintWindow 不可用时改从屏幕拷贝
        public bool Cursor = true;
        public string Force = "";      // 指定抓图方式：wgc / printwindow，检验用
        public string GpuError = "";
        GpuCapture gpu;
        CURSORINFO drawn;              // 上一帧画的指针
        Canvas temp;

        public string Engine
        {
            get { return gpu != null ? "wgc" : Target == IntPtr.Zero ? "screen" : FromScreen ? "screen-region" : "printwindow"; }
        }
        public double Latency { get { return gpu != null ? gpu.Latency : 0; } }
        public bool ReadsScreen { get { return Target == IntPtr.Zero || (gpu == null && FromScreen); } }

        void DropGpu(string why)
        {
            if (GpuError.Length == 0) GpuError = why;
            if (gpu != null) gpu.Dispose();
            gpu = null;
        }

        /// 等下一帧的空档里调用
        public void Idle()
        {
            if (gpu == null) return;
            try { gpu.Poll(); } catch (Exception e) { DropGpu(e.Message); }
        }

        /// 抓一帧放进 dst。返回 1 画好了，0 和上一帧一样（dst 没动），-1 抓不到
        public int Fill(Canvas dst)
        {
            if (gpu != null)
            {
                try { return FillFromGpu(dst); }
                catch (Exception e) { DropGpu(e.Message); }    // 显卡重置、驱动更新：改用老办法继续录
            }
            Rectangle area;
            Canvas c = Grab(out area);
            if (c == null) return -1;
            Compose(c, area, dst);
            return 1;
        }

        int FillFromGpu(Canvas dst)
        {
            RECT wr = new RECT(), vr;
            if (Target == IntPtr.Zero) { wr.Right = GetSystemMetrics(0); wr.Bottom = GetSystemMetrics(1); vr = wr; }
            else
            {
                if (IsIconic(Target) || !GetWindowRect(Target, out wr)) return -1;
                vr = VisibleRect(Target, wr);
            }
            bool fresh = gpu.Take();
            CURSORINFO ci = new CURSORINFO();
            ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
            bool cursor = Cursor && !gpu.DrawsCursor;
            if (cursor) GetCursorInfo(ref ci);
            if (!fresh && (!gpu.Readable || (drawn.cbSize != 0 && ci.hCursor == drawn.hCursor && ci.flags == drawn.flags && ci.pt.X == drawn.pt.X && ci.pt.Y == drawn.pt.Y))) return 0;
            drawn = ci;

            int w = gpu.Content.W, h = gpu.Content.H;
            bool direct = w - dst.Width >= 0 && w - dst.Width <= 1 && h - dst.Height >= 0 && h - dst.Height <= 1;
            Canvas c = direct ? dst : Temp(w, h);
            gpu.CopyTo(c);
            if (cursor) DrawCursor(c.Dc, vr.Left, vr.Top, vr, Target);
            if (direct) GdiFlush();
            else Compose(c, new Rectangle(0, 0, w, h), dst);
            return 1;
        }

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
        /// 返回画面尺寸，拿不到时为空
        public Size ChooseEngine()
        {
            if (Force != "printwindow")
            {
                try
                {
                    gpu = new GpuCapture(Target);
                    Stopwatch wait = Stopwatch.StartNew();
                    while (!gpu.Take() && wait.ElapsedMilliseconds < 1500) Thread.Sleep(5);
                    if (!gpu.Readable) throw new Exception("没有等到画面");
                    Size size = new Size(gpu.Content.W, gpu.Content.H);
                    Canvas c = Temp(size.Width, size.Height);
                    gpu.CopyTo(c);
                    if (Force == "wgc" || !IsUniform(c, 0, 0, c.Width, c.Height)) return size;
                    // 一片纯色：可能本来就是，也可能是没抓到，看看老办法有没有内容
                    GpuCapture kept = gpu;
                    gpu = null;
                    ChooseOldEngine();
                    Rectangle a;
                    Canvas old = Grab(out a);
                    if (old == null || IsUniform(old, a.X, a.Y, a.Width, a.Height)) { gpu = kept; FromScreen = false; return size; }
                    kept.Dispose();
                    GpuError = "画面是空的";
                    return a.Size;
                }
                catch (Exception e)
                {
                    DropGpu(e.Message);
                    if (Force == "wgc") throw;
                }
            }
            ChooseOldEngine();
            Rectangle area;
            return Grab(out area) == null ? Size.Empty : area.Size;
        }

        void ChooseOldEngine()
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

        public void Dispose()
        {
            if (temp != null) temp.Dispose();
            temp = null;
            if (gpu != null) gpu.Dispose();
            gpu = null;
        }
    }

    // ---------------- 写画面 ----------------
    /// 单独一个线程把画面送进 FFmpeg，编码再慢也不耽误抓下一帧。
    /// 用最简单的 Matroska 流包一层，给每张画面标上它在成片里是第几帧：中间缺的由 FFmpeg 重复上一帧，不用再传一遍
    sealed class FrameWriter
    {
        readonly SafeFileHandle pipe;
        readonly int width, height, fps;
        readonly Queue<Canvas> free = new Queue<Canvas>();
        readonly Queue<KeyValuePair<Canvas, long>> ready = new Queue<KeyValuePair<Canvas, long>>();
        readonly List<Canvas> all = new List<Canvas>();
        readonly object gate = new object();
        readonly Thread thread;
        bool done;
        long ticks, written;
        public volatile bool Broken;

        public FrameWriter(SafeFileHandle pipe, int width, int height, int fps)
        {
            this.pipe = pipe; this.width = width; this.height = height; this.fps = fps;
            for (int i = 0; i < 4; i++) { Canvas c = new Canvas(width, height); all.Add(c); free.Enqueue(c); }
            thread = new Thread(Run);
            thread.IsBackground = true;
            thread.Priority = ThreadPriority.Highest;
            thread.Start();
        }

        public double AverageMs { get { lock (gate) return written == 0 ? 0 : ticks * 1000.0 / Stopwatch.Frequency / written; } }

        /// 要一块空画布，编码跟不上时最多等 ms 毫秒
        public Canvas Take(int ms)
        {
            lock (gate)
            {
                if (free.Count == 0) Monitor.Wait(gate, ms);
                return free.Count > 0 ? free.Dequeue() : null;
            }
        }

        /// 这张画面从第 index 帧开始显示；canvas 为 null 表示仍是上一张
        public void Put(Canvas canvas, long index)
        {
            lock (gate) { ready.Enqueue(new KeyValuePair<Canvas, long>(canvas, index)); Monitor.PulseAll(gate); }
        }

        static byte[] Number(long n)
        {
            int size = 1;
            while (size < 8 && n >> (size * 8) != 0) size++;
            byte[] b = new byte[size];
            for (int i = 0; i < size; i++) b[size - 1 - i] = (byte)(n >> (i * 8));
            return b;
        }
        static byte[] Head(string id, long size)
        {
            byte[] b = new byte[id.Length / 2 + 8];
            for (int i = 0; i < id.Length / 2; i++) b[i] = Convert.ToByte(id.Substring(i * 2, 2), 16);
            b[id.Length / 2] = 1;
            for (int i = 0; i < 7; i++) b[b.Length - 1 - i] = (byte)(size >> (i * 8));
            return b;
        }
        static byte[] Join(params byte[][] parts)
        {
            MemoryStream m = new MemoryStream();
            foreach (byte[] p in parts) m.Write(p, 0, p.Length);
            return m.ToArray();
        }
        static byte[] Element(string id, params byte[][] parts)
        {
            byte[] body = Join(parts);
            return Join(Head(id, body.Length), body);
        }

        byte[] Header()
        {
            byte[] one = Number(1), tick = Number(1000000000L / fps), name = Encoding.ASCII.GetBytes("JsonCut");
            return Join(
                Element("1A45DFA3", Element("4286", one), Element("42F7", one), Element("42F2", Number(4)), Element("42F3", Number(8)),
                    Element("4282", Encoding.ASCII.GetBytes("matroska")), Element("4287", Number(2)), Element("4285", Number(2))),
                Head("18538067", 0xFFFFFFFFFFFFFF),     // 长度未知，一直写到结束
                Element("1549A966", Element("2AD7B1", tick), Element("4D80", name), Element("5741", name)),     // 时间单位就是一帧
                Element("1654AE6B", Element("AE", Element("D7", one), Element("73C5", one), Element("83", one), Element("9C", Number(0)),
                    Element("23E383", tick), Element("86", Encoding.ASCII.GetBytes("V_UNCOMPRESSED")),
                    Element("E0", Element("B0", Number(width)), Element("BA", Number(height)), Element("2EB524", Encoding.ASCII.GetBytes("BGRA"))))));
        }

        void Send(IntPtr data, int size)
        {
            int sent = 0, n;
            while (sent < size && !Broken)
            {
                if (WriteFile(pipe, new IntPtr(data.ToInt64() + sent), size - sent, out n, IntPtr.Zero)) sent += n;
                else Broken = true;
            }
        }
        void Send(byte[] data)
        {
            GCHandle pin = GCHandle.Alloc(data, GCHandleType.Pinned);
            try { Send(pin.AddrOfPinnedObject(), data.Length); } finally { pin.Free(); }
        }

        void Run()
        {
            Canvas last = null;
            Send(Header());
            while (true)
            {
                KeyValuePair<Canvas, long> job;
                lock (gate)
                {
                    while (ready.Count == 0 && !done) Monitor.Wait(gate);
                    if (ready.Count == 0) return;
                    job = ready.Dequeue();
                    if (job.Key != null && last != null) { free.Enqueue(last); Monitor.PulseAll(gate); }
                }
                if (job.Key != null) last = job.Key;
                if (last == null) continue;
                long from = Stopwatch.GetTimestamp();
                int size = width * height * 4;
                byte[] time = Element("E7", Number(job.Value)), block = Join(Head("A3", size + 4), new byte[] { 0x81, 0, 0, 0x80 });
                Send(Join(Head("1F43B675", time.Length + block.Length + (long)size), time, block));
                Send(last.Bits, size);
                lock (gate) { ticks += Stopwatch.GetTimestamp() - from; written++; }
            }
        }

        /// 等排队的画面写完
        public void Finish()
        {
            lock (gate) { done = true; Monitor.PulseAll(gate); }
            thread.Join();
            foreach (Canvas c in all) c.Dispose();
        }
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
        public string Path, State = "starting", Title = "", Engine = "", EngineNote = "", Error, Output = "", Note = "", Audio = "", Focus = "";
        public bool Paused, Mic;
        public long Fresh, Repeated;    // 抓到的新画面数；没赶上、用上一帧补的帧数
        public double GrabMs, WriteMs, LagMs;
        public int Width, Height, Fps = 30;
        public long Frames;
        public double Elapsed;
        readonly object gate = new object();

        public void AddNote(string text)
        {
            if (!string.IsNullOrEmpty(text)) Note = Note.Length > 0 ? Note + "；" + text : text;
        }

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
                if (EngineNote.Length > 0) sb.Append(",\"engineNote\":").Append(Json(EngineNote));
                sb.Append(",\"paused\":").Append(Paused ? "true" : "false");
                sb.Append(",\"audio\":").Append(Json(Audio));
                sb.Append(",\"mic\":").Append(Mic ? "true" : "false");
                sb.Append(",\"fps\":").Append(Fps).Append(",\"frames\":").Append(Frames);
                sb.Append(",\"freshFrames\":").Append(Fresh).Append(",\"repeatedFrames\":").Append(Repeated);
                sb.Append(",\"grabMs\":").Append(GrabMs.ToString("0.0", inv)).Append(",\"writeMs\":").Append(WriteMs.ToString("0.0", inv)).Append(",\"lagMs\":").Append(LagMs.ToString("0", inv));
                if (Focus.Length > 0) sb.Append(",\"focus\":").Append(Json(Focus));
                if (Note.Length > 0) sb.Append(",\"note\":").Append(Json(Note));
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

    // ---------------- 录制时钟 ----------------
    /// 只在录制中走动。画面和声音都按它定位，所以暂停的那段两边同时不写，恢复后仍然对得上
    sealed class RecClock
    {
        readonly List<long> starts = new List<long>(), ends = new List<long>();
        readonly object gate = new object();
        double banked;          // 已结束的各段合计秒数

        public bool Paused { get { lock (gate) return starts.Count == ends.Count; } }

        public double Elapsed
        {
            get
            {
                lock (gate)
                    return starts.Count == ends.Count ? banked
                        : banked + Seconds(Stopwatch.GetTimestamp() - starts[starts.Count - 1]);
            }
        }

        static double Seconds(long ticks) { return (double)ticks / Stopwatch.Frequency; }

        public void Resume()
        {
            lock (gate) if (starts.Count == ends.Count) starts.Add(Stopwatch.GetTimestamp());
        }

        public void Pause()
        {
            lock (gate)
            {
                if (starts.Count == ends.Count) return;
                ends.Add(Stopwatch.GetTimestamp());
                banked += Seconds(ends[ends.Count - 1] - starts[starts.Count - 1]);
            }
        }

        /// 系统计时器时刻（100 纳秒）对应成片的第几秒；落在暂停期间返回 -1
        public double At(long hns)
        {
            long ticks = (long)(hns / 1e7 * Stopwatch.Frequency);
            lock (gate)
            {
                double before = banked;
                for (int i = starts.Count - 1; i >= 0; i--)
                {
                    bool open = i >= ends.Count;
                    if (!open) before -= Seconds(ends[i] - starts[i]);
                    if (ticks >= starts[i]) return open || ticks < ends[i] ? before + Seconds(ticks - starts[i]) : -1;
                }
                return -1;
            }
        }

        public static long NowHns() { return (long)(Stopwatch.GetTimestamp() * 1e7 / Stopwatch.Frequency); }
    }

    // ---------------- 声音（WASAPI） ----------------
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int context, IntPtr args, [MarshalAs(UnmanagedType.IUnknown)] out object result);
        [PreserveSig] int OpenPropertyStore(int access, out IntPtr store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, uint flags, long buffer, long period, ref WAVEFORMATEX format, IntPtr session);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint frames);
        [PreserveSig] int IsFormatSupported(int shareMode, ref WAVEFORMATEX format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long normal, out long min);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object result);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out long devicePos, out long hns);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }

    /// 一路声音：系统正在播放的（回环）或麦克风
    sealed class AudioSource
    {
        const int FADE = AudioRecorder.RATE / 100;      // 断口两边渐出渐入的长度，10 毫秒
        readonly bool loopback;
        readonly AudioRecorder sink;
        IAudioClient client;
        IAudioCaptureClient capture;
        string deviceId;
        long next = -1;                 // 下一段预期落在成片的第几个采样
        int late;                       // 连续几段和时间戳对不上
        double drift;                   // 时间戳平均比落点晚几个采样
        int risen;                      // 渐入了几个采样，到 FADE 为止
        short[] buffer = new short[9600], last = new short[9600], spare = new short[9600];
        long lastAt;                    // 上一段（last）放在哪、多长，断开时要给它收尾
        int lastFrames;
        long done;                      // 时间戳往回退过：到这里为止已经有声音了

        readonly Stopwatch sinceData = new Stopwatch();

        public string Error = "";
        /// 多久没收到数据了。麦克风开着就会一直有数据，安静也有；系统声音在没有播放时没有数据
        public double QuietSec { get { return sinceData.Elapsed.TotalSeconds; } }
        public bool Active { get { return capture != null; } }
        /// 打开之后收到过数据
        public bool HasData;

        public AudioSource(bool loopback, AudioRecorder sink) { this.loopback = loopback; this.sink = sink; }

        static IMMDevice DefaultDevice(IMMDeviceEnumerator devices, bool loopback, out string id)
        {
            IMMDevice dev;
            id = null;
            if (devices.GetDefaultAudioEndpoint(loopback ? 0 : 1, 0, out dev) != 0 || dev == null) return null;
            dev.GetId(out id);
            return dev;
        }

        public void Open(IMMDeviceEnumerator devices)
        {
            Close();
            string name = loopback ? "系统声音" : "麦克风";
            IMMDevice dev = DefaultDevice(devices, loopback, out deviceId);
            if (dev == null) { Error = loopback ? "没有播放设备，录不到系统声音" : "没有找到麦克风"; return; }

            Guid iid = typeof(IAudioClient).GUID;
            object o;
            int hr = dev.Activate(ref iid, 23, IntPtr.Zero, out o);
            if (hr >= 0)
            {
                client = (IAudioClient)o;
                WAVEFORMATEX f = new WAVEFORMATEX();
                f.Tag = 1; f.Channels = 2; f.Rate = AudioRecorder.RATE; f.Bits = 16; f.Align = 4; f.BytesPerSec = f.Rate * 4;
                // AUTOCONVERTPCM | SRC_DEFAULT_QUALITY：不管设备是什么格式，都由系统转成 48k 立体声
                hr = client.Initialize(0, (loopback ? 0x00020000u : 0u) | 0x80000000u | 0x08000000u, 10000000, 0, ref f, IntPtr.Zero);
            }
            if (hr >= 0)
            {
                iid = typeof(IAudioCaptureClient).GUID;
                hr = client.GetService(ref iid, out o);
            }
            if (hr >= 0) { capture = (IAudioCaptureClient)o; hr = client.Start(); }
            sinceData.Restart();
            HasData = false;
            if (hr >= 0) { Error = ""; return; }
            Close();
            Error = hr == unchecked((int)0x80070005) && !loopback
                ? "麦克风没有权限（Windows 设置 › 隐私 › 麦克风 › 允许桌面应用访问）"
                : name + "打不开（0x" + hr.ToString("X8") + "）";
        }

        /// 拔插耳机、切换输出设备后，跟到新的默认设备
        public void FollowDefault(IMMDeviceEnumerator devices)
        {
            string id;
            DefaultDevice(devices, loopback, out id);
            // 默认设备没了就关掉，等它回来再开
            if (id == null) { if (Active) Close(); }
            else if (id != deviceId || !Active) Open(devices);
        }

        public void Pump(RecClock clock)
        {
            uint size;
            while (capture != null)
            {
                if (capture.GetNextPacketSize(out size) < 0) { Close(); return; }
                if (size == 0) return;
                sinceData.Restart();
                HasData = true;
                IntPtr data;
                uint frames, flags;
                long pos, hns;
                if (capture.GetBuffer(out data, out frames, out flags, out pos, out hns) < 0) { Close(); return; }
                bool silent = (flags & 2) != 0;
                if (!silent)
                {
                    if (buffer.Length < frames * 2) buffer = new short[frames * 2];
                    Marshal.Copy(data, buffer, 0, (int)frames * 2);
                }
                capture.ReleaseBuffer(frames);

                long now = RecClock.NowHns();
                bool guess = (flags & 4) != 0 || Math.Abs(now - hns) > 20000000;
                if (guess) hns = now - (long)frames * 10000000 / AudioRecorder.RATE;
                double t = clock.At(hns);
                if (t < 0) { Break(); continue; }
                Place((long)(t * AudioRecorder.RATE), (int)frames, silent, (flags & 1) != 0, guess);
            }
        }

        /// 把 buffer 里的一段放进成片。at：按时间戳该落在第几个采样；cut：系统说它和上一段接不上；guess：时间戳是估的
        void Place(long at, int frames, bool silent, bool cut, bool guess)
        {
            // 平时首尾相接，时间戳的零星抖动不管
            long off = next < 0 ? 0 : at - next;
            bool gap = off > AudioRecorder.RATE * 60 / 1000;
            if (guess && !cut && !(loopback && gap)) off = 0;
            late = Math.Abs(off) > AudioRecorder.RATE * 15 / 1000 ? late + 1 : 0;
            // 真断过才重新对齐：没有声音播放时系统不给数据，再来的那段马上归位；
            // 麦克风一直有数据，只有一段的时间戳不对多半是时间戳错了，要系统说断过，或连着三段都不对才算
            if (next < 0 || late >= 3 || (late > 0 && (cut || (loopback && gap))))
            {
                if (off < 0) done = next;
                Break();
                late = 0;
                if (at < done) return;      // 放得太靠后了：丢掉几段等它追上，叠上去会重音
                next = at;
            }
            else if (late == 0) drift += (off - drift) / 50;

            // 声卡的采样钟和电脑的总差一点，几分钟就差出十几毫秒。攒到 1 毫秒就把一段拉长或缩短一个采样，听不出来；
            // 等差多了再跳过去，会「咔」一声
            int step = frames < 100 ? 0 : drift > AudioRecorder.RATE / 1000 ? 1 : drift < -AudioRecorder.RATE / 1000 ? -1 : 0;
            if (step != 0)
            {
                if (!silent) Stretch(frames, frames + step);
                frames += step;
                drift -= step;
            }
            for (int i = 0; i < frames && risen < FADE; i++, risen++)
            {
                if (silent) continue;
                buffer[i * 2] = (short)(buffer[i * 2] * Ramp(risen));
                buffer[i * 2 + 1] = (short)(buffer[i * 2 + 1] * Ramp(risen));
            }
            lastFrames = 0;
            if (!silent)
            {
                sink.Add(next, buffer, frames);
                short[] swap = last; last = buffer; buffer = swap;
                lastAt = next;
                lastFrames = frames;
            }
            next += frames;
        }

        static double Ramp(int i) { double v = Math.Sin(Math.PI / 2 * i / FADE); return v * v; }

        /// 声音在这里断开。麦克风的上一段补一个渐出、下一段渐入，断口才不会「咔」；系统声音保持原样，起音不能变软
        void Break()
        {
            if (!loopback)
            {
                // 上一段已经混进去了，减掉渐出该减的那部分
                int n = Math.Min(lastFrames, FADE), from = lastFrames - n;
                short[] undo = new short[n * 2];
                for (int i = 0; i < n * 2; i++) undo[i] = (short)-(last[from * 2 + i] * (1 - Ramp(n - 1 - i / 2)));
                sink.Add(lastAt + from, undo, n);
            }
            lastFrames = 0;
            risen = loopback ? FADE : 0;
            drift = 0;
            next = -1;
        }

        /// 把 buffer 里的 from 个采样重新取成 to 个（三次插值）
        void Stretch(int from, int to)
        {
            if (spare.Length < to * 2) spare = new short[to * 2];
            for (int i = 0; i < to; i++)
            {
                double x = (double)i * from / to;
                int k = (int)x;
                double f = x - k;
                for (int c = 0; c < 2; c++)
                {
                    double p0 = buffer[Math.Max(0, k - 1) * 2 + c], p1 = buffer[k * 2 + c];
                    double p2 = buffer[Math.Min(from - 1, k + 1) * 2 + c], p3 = buffer[Math.Min(from - 1, k + 2) * 2 + c];
                    double v = p1 + f / 2 * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
                    spare[i * 2 + c] = (short)Math.Max(-32768, Math.Min(32767, Math.Round(v)));
                }
            }
            short[] swap = buffer; buffer = spare; spare = swap;
        }

        public void Close()
        {
            if (client != null) client.Stop();
            if (capture != null) Marshal.ReleaseComObject(capture);
            if (client != null) Marshal.ReleaseComObject(client);
            capture = null;
            client = null;
            Break();
        }
    }

    /// 把各路声音按录制时钟混成一条音轨，边录边编码成 ADTS AAC（中途被杀也能救回）
    sealed class AudioRecorder
    {
        public const int RATE = 48000;
        const int RING = RATE * 8;

        readonly RecClock clock;
        readonly string ffmpeg, path;
        readonly float[] ring = new float[RING * 2];
        readonly ManualResetEvent ready = new ManualResetEvent(false), stop = new ManualResetEvent(false);
        readonly bool system, live;
        AudioSource voice;
        volatile bool micWanted, micOn, systemUsed, micUsed;
        // AAC 编码器会在开头垫 1024 个采样，少送这么多，声音才不会整体晚 21 毫秒
        long flushed = 1024;
        double total;
        volatile bool failed;
        Ffmpeg enc;
        Thread thread;

        public string Note = "";
        /// 录制中麦克风打不开或断开时调用
        public Action<string> MicFailed;

        /// live：录制中可能随时打开麦克风，一开始没有任何声音来源也要保持待命
        public AudioRecorder(RecClock clock, string ffmpeg, string path, bool system, bool mic, bool live)
        {
            this.clock = clock; this.ffmpeg = ffmpeg; this.path = path; this.system = system; this.micWanted = mic; this.live = live;
        }

        /// 此刻是否真的在收麦克风
        public bool MicOn { get { return micOn; } }
        /// 录到过的声音：system、mic、system+mic，都没有时为空
        public string Recorded { get { return systemUsed ? micUsed ? "system+mic" : "system" : micUsed ? "mic" : ""; } }
        public void ToggleMic() { micWanted = !micWanted; }

        /// 按开关打开或关闭麦克风；关掉就释放设备，系统的「正在使用麦克风」也会消失
        void SyncMic(IMMDeviceEnumerator devices)
        {
            if (voice.Active && voice.QuietSec > 3)
            {
                voice.Close();
                micWanted = micOn = false;
                if (MicFailed != null) MicFailed("麦克风没有反应，已停止收音");
                return;
            }
            if (micWanted && !voice.Active)
            {
                bool lost = micOn;
                voice.Open(devices);
                if (!voice.Active)
                {
                    micWanted = micOn = false;
                    string why = lost ? "麦克风断开了，已停止收音" : voice.Error;
                    if (!ready.WaitOne(0)) Note += (Note.Length > 0 ? "；" : "") + why;
                    else if (MicFailed != null) MicFailed(why);
                    return;
                }
                micUsed = true;
            }
            else if (!micWanted && voice.Active)
            {
                voice.Pump(clock);
                voice.Close();
            }
            micOn = voice.Active && voice.HasData;     // 真收到声音才算
        }

        /// 返回能不能录；一路声音都打不开又不需要待命时为 false，原因在 Note 里
        public bool Open()
        {
            thread = new Thread(Run);
            thread.IsBackground = true;
            thread.Priority = ThreadPriority.Highest;
            thread.SetApartmentState(ApartmentState.MTA);
            thread.Start();
            if (!ready.WaitOne(8000)) { failed = true; Note = "声音设备没有响应，这次录不到声音"; }
            return !failed;
        }

        void Run()
        {
            try
            {
                IMMDeviceEnumerator devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                AudioSource playing = new AudioSource(true, this);
                voice = new AudioSource(false, this);
                if (system)
                {
                    playing.Open(devices);
                    systemUsed = playing.Active;
                    if (!playing.Active) Note = playing.Error;
                }
                SyncMic(devices);
                if (!playing.Active && !voice.Active && !live) { failed = true; return; }
                enc = new Ffmpeg(ffmpeg, true, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "s16le", "-ar", RATE.ToString(), "-ac", "2", "-i", "-", "-c:a", "aac", "-b:a", "192k", "-f", "adts", path);
                ready.Set();

                Stream pipe = enc.Process.StandardInput.BaseStream;
                Stopwatch sinceCheck = Stopwatch.StartNew();
                while (!stop.WaitOne(10))
                {
                    // 留半秒等迟到的数据。先定好写到哪：打开麦克风可能要等很久，那期间的系统声音还没取回来
                    long until = (long)((clock.Elapsed - 0.5) * RATE);
                    playing.Pump(clock);
                    voice.Pump(clock);
                    SyncMic(devices);
                    if (sinceCheck.ElapsedMilliseconds > 1000)
                    {
                        if (system) playing.FollowDefault(devices);
                        systemUsed |= playing.Active;
                        if (voice.Active) voice.FollowDefault(devices);
                        sinceCheck = Stopwatch.StartNew();
                    }
                    Flush(pipe, until);
                }
                playing.Pump(clock);
                voice.Pump(clock);
                playing.Close();
                voice.Close();
                micOn = false;
                Flush(pipe, (long)Math.Round(total * RATE));
                pipe.Close();
            }
            catch (Exception e)
            {
                failed = true;
                if (!ready.WaitOne(0)) Note = "录不到声音：" + e.Message;
            }
            finally { ready.Set(); }
        }

        public void Add(long at, short[] samples, int frames)
        {
            for (int i = 0; i < frames; i++)
            {
                long pos = at + i;
                if (pos < flushed) continue;
                if (pos - flushed >= RING) return;
                int k = (int)(pos % RING) * 2;
                ring[k] += samples[i * 2];
                ring[k + 1] += samples[i * 2 + 1];
            }
        }

        void Flush(Stream pipe, long until)
        {
            byte[] bytes = new byte[RATE / 5 * 4];
            while (flushed < until)
            {
                int n = (int)Math.Min(until - flushed, bytes.Length / 4);
                for (int i = 0; i < n; i++)
                {
                    int k = (int)((flushed + i) % RING) * 2;
                    for (int c = 0; c < 2; c++)
                    {
                        short v = (short)Math.Max(-32768f, Math.Min(32767f, ring[k + c]));
                        ring[k + c] = 0;
                        bytes[i * 4 + c * 2] = (byte)v;
                        bytes[i * 4 + c * 2 + 1] = (byte)(v >> 8);
                    }
                }
                pipe.Write(bytes, 0, n * 4);
                flushed += n;
            }
        }

        /// 收尾并把音轨补齐到和画面一样长；返回声音文件是否可用
        public bool Finish(double seconds)
        {
            total = seconds;
            stop.Set();
            if (!thread.Join(20000) || failed) { try { enc.Process.Kill(); } catch (Exception) { } return false; }
            return enc.Wait() && Recorded.Length > 0 && File.Exists(path) && new FileInfo(path).Length > 0;
        }
    }

    // ---------------- 悬浮球 ----------------
    /// 录制时的置顶小球：点一下暂停 / 继续，移上去露出麦克风开关和停止键，可拖动。不抢焦点，也不进录像
    sealed class Ball : Form
    {
        const int W = 420, H = 128, R = 27, CY = 36, MIC = 50, STOP = 94, TIP = 220;   // 96 DPI 下的尺寸：球心在 (W/2, CY)，麦克风、停止键离它 MIC、STOP
        static readonly IntPtr TOPMOST = new IntPtr(-1);

        readonly RecClock clock;
        readonly float scale;
        readonly Canvas canvas;
        readonly Bitmap surface;
        readonly AudioRecorder audio;
        string tip;                     // 要让用户知道的事，在球下面显示一会儿
        int tipUntil = 48;
        bool hover, dragging, pressed, leftSide, hidden;
        Point grabAt;
        int beat;

        public static Ball Launch(IntPtr target, RecClock clock, AudioRecorder audio, string tip, bool screenCapture)
        {
            Ball ball = null;
            using (ManualResetEvent ready = new ManualResetEvent(false))
            {
                Thread t = new Thread(delegate()
                {
                    try
                    {
                        Ball b = new Ball(target, clock, audio, tip);
                        b.CreateControl();
                        IntPtr h = b.Handle;
                        // WDA_EXCLUDEFROMCAPTURE（Win10 2004+）：屏幕上看得到，任何录屏都录不到
                        b.hidden = !SetWindowDisplayAffinity(h, 0x11) && screenCapture;
                        if (!b.hidden) { b.Show(); b.Draw(); SetWindowPos(h, TOPMOST, 0, 0, 0, 0, 0x1 | 0x2 | 0x10 | 0x40); }
                        ball = b;
                        ready.Set();
                        if (!b.hidden) Application.Run(b);
                    }
                    catch (Exception) { }
                    finally { try { ready.Set(); } catch (ObjectDisposedException) { } }
                });
                t.IsBackground = true;
                t.SetApartmentState(ApartmentState.STA);
                t.Start();
                ready.WaitOne(3000);
            }
            return ball != null && !ball.hidden ? ball : null;
        }

        Ball(IntPtr target, RecClock clock, AudioRecorder audio, string tip)
        {
            this.clock = clock;
            this.audio = audio;
            if (audio != null) audio.MicFailed = delegate(string why) { Post(delegate { this.tip = why; tipUntil = beat + 32; Draw(); }); };
            this.tip = tip;
            uint dpi = 96, dpiY;
            try { if (GetDpiForMonitor(MonitorFromWindow(target, 1), 0, out dpi, out dpiY) != 0) dpi = 96; }
            catch (DllNotFoundException) { }
            catch (EntryPointNotFoundException) { }
            scale = dpi / 96f;

            Text = "JsonCut 录制悬浮球";
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Cursor = Cursors.Hand;
            canvas = new Canvas(S(W), S(H));
            surface = new Bitmap(canvas.Width, canvas.Height, canvas.Width * 4, PixelFormat.Format32bppPArgb, canvas.Bits);

            Rectangle area = target == IntPtr.Zero ? Screen.PrimaryScreen.WorkingArea : Screen.FromHandle(target).WorkingArea;
            Bounds = new Rectangle(area.Right - S(W / 2 + R + 20), area.Top + area.Height / 3, canvas.Width, canvas.Height);

            System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            timer.Interval = 250;
            timer.Tick += delegate
            {
                beat++;
                Draw();
                // 无边框全屏的游戏可能也是置顶窗口，隔一会儿重新排到最上面
                if (beat % 8 == 0) SetWindowPos(Handle, TOPMOST, 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
            };
            timer.Start();
        }

        int S(float v) { return (int)Math.Round(v * scale); }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams p = base.CreateParams;
                p.ExStyle |= 0x00080000 | 0x08000000 | 0x80 | 0x8;   // LAYERED | NOACTIVATE | TOOLWINDOW | TOPMOST
                return p;
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; }   // WM_MOUSEACTIVATE → MA_NOACTIVATE
            base.WndProc(ref m);
        }

        public void Dismiss() { Post(delegate { hidden = true; Close(); }); }

        /// 中途改从屏幕抓图：系统不支持隐身时只能收起来
        public void OnScreenCapture() { Post(delegate { if (!SetWindowDisplayAffinity(Handle, 0x11)) Close(); }); }

        void Post(MethodInvoker action)
        {
            try { if (IsHandleCreated && !IsDisposed) BeginInvoke(action); }
            catch (InvalidOperationException) { }
        }

        bool Within(Point p, float cx, float r)
        {
            double dx = p.X / scale - cx, dy = p.Y / scale - CY;
            return dx * dx + dy * dy <= r * r;
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            // 贴着屏幕右边时，停止键从左边出来
            leftSide = Left + S(W / 2f + STOP + 24) > Screen.FromHandle(Handle).Bounds.Right;
            hover = true;
            Draw();
        }

        protected override void OnMouseLeave(EventArgs e) { if (!pressed) { hover = false; Draw(); } }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            pressed = true; dragging = false; grabAt = e.Location;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            if (!pressed) return;
            if (!dragging && Math.Abs(e.X - grabAt.X) + Math.Abs(e.Y - grabAt.Y) < S(6)) return;
            dragging = true;
            SetWindowPos(Handle, TOPMOST, Left + e.X - grabAt.X, Top + e.Y - grabAt.Y, 0, 0, 0x1 | 0x10);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (!pressed || e.Button != MouseButtons.Left) return;
            pressed = false;
            if (!dragging)
            {
                if (Within(grabAt, W / 2f, R)) TogglePause();
                else if (hover && Within(grabAt, W / 2f + (leftSide ? -STOP : STOP), 22)) stopRequested = true;
                else if (hover && audio != null && Within(grabAt, W / 2f + (leftSide ? -MIC : MIC), 21)) audio.ToggleMic();
            }
            hover = ClientRectangle.Contains(e.Location);
            Draw();
        }

        void Draw()
        {
            if (IsDisposed) return;
            bool paused = PauseWanted(), micOn = audio != null && audio.MicOn;
            using (Graphics g = Graphics.FromImage(surface))
            {
                g.Clear(Color.Transparent);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                g.ScaleTransform(scale, scale);
                float cx = W / 2f, cy = CY;
                Color ring = paused ? Color.FromArgb(245, 158, 11) : Color.FromArgb(239, 68, 68);

                if (hover)
                {
                    float sx = cx + (leftSide ? -STOP : STOP);
                    using (Pen bar = new Pen(Color.FromArgb(235, 17, 24, 39), 44)) g.DrawLine(bar, cx, cy, sx, cy);
                    using (Brush b = new SolidBrush(Color.FromArgb(235, 17, 24, 39))) g.FillEllipse(b, sx - 22, cy - 22, 44, 44);
                    using (Brush b = new SolidBrush(Color.FromArgb(239, 68, 68))) g.FillEllipse(b, sx - 16, cy - 16, 32, 32);
                    g.FillRectangle(Brushes.White, sx - 5, cy - 5, 10, 10);
                    if (audio != null)
                    {
                        float mx = cx + (leftSide ? -MIC : MIC);
                        using (Brush b = new SolidBrush(micOn ? Green : Color.FromArgb(75, 85, 99))) g.FillEllipse(b, mx - 16, cy - 16, 32, 32);
                        DrawMic(g, mx, cy, 1, !micOn);
                    }
                }
                using (Brush b = new SolidBrush(Color.FromArgb(240, 17, 24, 39))) g.FillEllipse(b, cx - R, cy - R, R * 2, R * 2);
                using (Pen p = new Pen(ring, 3)) g.DrawEllipse(p, cx - R + 1.5f, cy - R + 1.5f, R * 2 - 3, R * 2 - 3);

                // 平时显示状态，移上去显示点了会发生什么
                float iy = cy - 8;
                if (paused && hover) g.FillPolygon(Brushes.White, new PointF[] { new PointF(cx - 5, iy - 7), new PointF(cx + 8, iy), new PointF(cx - 5, iy + 7) });
                else if (paused || hover)
                {
                    using (Brush b = new SolidBrush(hover ? Color.White : ring))
                    {
                        g.FillRectangle(b, cx - 6, iy - 7, 4, 14);
                        g.FillRectangle(b, cx + 2, iy - 7, 4, 14);
                    }
                }
                else using (Brush b = new SolidBrush(Color.FromArgb(beat % 4 < 2 ? 255 : 120, ring))) g.FillEllipse(b, cx - 6, iy - 6, 12, 12);

                int sec = (int)clock.Elapsed;
                string text = sec >= 3600 ? (sec / 3600) + ":" + (sec / 60 % 60).ToString("00") + ":" + (sec % 60).ToString("00")
                    : (sec / 60).ToString("00") + ":" + (sec % 60).ToString("00");
                using (Font f = new Font("Segoe UI", sec >= 3600 ? 9 : 11, FontStyle.Bold, GraphicsUnit.Pixel))
                using (StringFormat center = new StringFormat())
                {
                    center.Alignment = StringAlignment.Center;
                    g.DrawString(text, f, Brushes.White, new RectangleF(cx - R, cy + 3, R * 2, 16), center);
                }
                if (micOn && !hover)
                {
                    using (Brush b = new SolidBrush(Color.FromArgb(17, 24, 39))) g.FillEllipse(b, cx + 9, cy - R - 3, 22, 22);
                    using (Brush b = new SolidBrush(Green)) g.FillEllipse(b, cx + 11, cy - R - 1, 18, 18);
                    DrawMic(g, cx + 20, cy - R + 8, 0.62f, false);
                }
                if (tip.Length > 0 && beat < tipUntil) DrawTip(g, cx, cy + R + 7);
            }
            Present();
        }

        static readonly Color Green = Color.FromArgb(22, 163, 74);

        /// 白色话筒，关着时加一道斜杠
        static void DrawMic(Graphics g, float x, float y, float k, bool off)
        {
            using (Pen p = new Pen(Color.White, 2 * k))
            using (Pen body = new Pen(Color.White, 7 * k))
            {
                body.StartCap = body.EndCap = p.StartCap = p.EndCap = LineCap.Round;
                g.DrawLine(body, x, y - 5 * k, x, y - 1 * k);
                g.DrawArc(p, x - 6.5f * k, y - 7.5f * k, 13 * k, 13 * k, 10, 160);
                g.DrawLine(p, x, y + 5.5f * k, x, y + 9 * k);
                if (off) g.DrawLine(p, x - 9 * k, y - 9 * k, x + 9 * k, y + 9 * k);
            }
        }

        void DrawTip(Graphics g, float cx, float y)
        {
            using (Font f = new Font("Microsoft YaHei UI", 12, FontStyle.Regular, GraphicsUnit.Pixel))
            {
                SizeF size = g.MeasureString(tip, f, TIP - 16);
                float w = size.Width + 16, h = size.Height + 10;
                bool right = Left + S(cx) > Screen.FromHandle(Handle).Bounds.Left + Screen.FromHandle(Handle).Bounds.Width / 2;
                float x = right ? cx + R - w : cx - R;
                using (GraphicsPath p = new GraphicsPath())
                using (Brush b = new SolidBrush(Color.FromArgb(240, 17, 24, 39)))
                {
                    const float d = 14;
                    p.AddArc(x, y, d, d, 180, 90);
                    p.AddArc(x + w - d, y, d, d, 270, 90);
                    p.AddArc(x + w - d, y + h - d, d, d, 0, 90);
                    p.AddArc(x, y + h - d, d, d, 90, 90);
                    p.CloseFigure();
                    g.FillPath(b, p);
                }
                g.DrawString(tip, f, Brushes.White, new RectangleF(x + 8, y + 5, size.Width + 1, size.Height + 1));
            }
        }

        void Present()
        {
            GdiFlush();
            POINT pos = new POINT(), zero = new POINT();
            pos.X = Left; pos.Y = Top;
            SIZE size = new SIZE();
            size.W = canvas.Width; size.H = canvas.Height;
            BLENDFUNCTION blend = new BLENDFUNCTION();
            blend.Alpha = 255; blend.Format = 1;
            UpdateLayeredWindow(Handle, IntPtr.Zero, ref pos, ref size, canvas.Dc, ref zero, 0, ref blend, 2);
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
            if (key == "screen" || key == "audio" || key == "mic" || key == "ball" || key == "no-cursor" || key == "no-focus") d[key] = "1";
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

    // 暂停状态以文件是否存在为准，界面、命令行、热键和悬浮球改的是同一个开关
    static string pauseFile;
    static volatile bool pauseFlag;

    static bool PauseWanted() { return pauseFile != null ? File.Exists(pauseFile) : pauseFlag; }

    static void TogglePause()
    {
        if (pauseFile == null) { pauseFlag = !pauseFlag; return; }
        try
        {
            if (File.Exists(pauseFile)) File.Delete(pauseFile);
            else File.WriteAllText(pauseFile, "");
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    static void StartHotkey()
    {
        Thread t = new Thread(delegate()
        {
            // Ctrl+Shift+F9 停止，Ctrl+Shift+F10 暂停 / 继续；热键消息只投递给注册它的线程
            bool any = RegisterHotKey(IntPtr.Zero, 1, 0x4000 | 0x2 | 0x4, 0x78);
            any |= RegisterHotKey(IntPtr.Zero, 2, 0x4000 | 0x2 | 0x4, 0x79);
            if (!any) return;
            MSG msg;
            while (GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                if (msg.message != 0x0312) continue;
                if (msg.wParam.ToInt32() == 1) stopRequested = true;
                else TogglePause();
            }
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
        pauseFile = Get(o, "pause-file");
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
            if (!o.ContainsKey("no-focus"))
            {
                int tries = Focus(target);
                st.Focus = tries < 0 ? "没切成，前台是「" + TitleOf(GetForegroundWindow()) + "」" : tries == 0 ? "本来就在前台" : "切换 " + tries + " 次后在前台";
                if (tries < 0) st.AddNote("没能自动切到要录的窗口，先点一下它再操作");
            }
            if (restored || !o.ContainsKey("no-focus")) Thread.Sleep(350);
        }

        using (Grabber grab = new Grabber())
        {
            grab.Target = target;
            grab.Cursor = !o.ContainsKey("no-cursor");
            grab.Force = Get(o, "engine") ?? "";
            Size area = grab.ChooseEngine();
            if (area.IsEmpty) throw new Exception("拿不到窗口画面（窗口已最小化、被关闭，或屏幕处于锁定状态）");

            st.Width = Math.Max(2, area.Width & ~1);
            st.Height = Math.Max(2, area.Height & ~1);
            st.Engine = grab.Engine;
            st.EngineNote = grab.GpuError;

            // 边录边写分片 MP4：进程被强杀时已录部分仍能抢救出来，正常收尾再转 faststart
            string part = output + ".part.mp4";
            Directory.CreateDirectory(Path.GetDirectoryName(output));
            Ffmpeg enc = new Ffmpeg(ffmpeg, true,
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "matroska", "-probesize", "32", "-analyzeduration", "0", "-i", "-",
                "-an", "-vf", "format=yuv420p,fps=" + fps.ToString(inv), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                "-g", (fps * 2).ToString(inv), "-movflags", "+frag_keyframe+empty_moov", "-f", "mp4", part);
            FrameWriter writer = new FrameWriter(((FileStream)enc.Process.StandardInput.BaseStream).SafeFileHandle, st.Width, st.Height, fps);
            Canvas canvas = writer.Take(1000);
            if (grab.Fill(canvas) != 1) throw new Exception("拿不到窗口画面（窗口已最小化、被关闭，或屏幕处于锁定状态）");

            RecClock clock = new RecClock();
            AudioRecorder audio = null;
            string audioPart = output + ".part.aac";
            if (o.ContainsKey("audio") || o.ContainsKey("mic") || o.ContainsKey("ball"))
            {
                audio = new AudioRecorder(clock, ffmpeg, audioPart, o.ContainsKey("audio"), o.ContainsKey("mic"), o.ContainsKey("ball"));
                if (!audio.Open()) audio = null;
                else { st.Audio = audio.Recorded; st.Mic = audio.MicOn; }
                if (audio != null) st.AddNote(audio.Note);
            }

            StartHotkey();
            timeBeginPeriod(1);
            Ball ball = o.ContainsKey("ball") ? Ball.Launch(target, clock, audio, st.Note, grab.ReadsScreen) : null;
            clock.Resume();
            st.State = "recording";
            st.Write();

            Thread heartbeat = new Thread(delegate()
            {
                while (st.State == "recording" || st.State == "finishing")
                {
                    if (st.State == "recording")
                    {
                        st.Elapsed = clock.Elapsed;
                        st.WriteMs = writer.AverageMs;
                        if (audio != null) { st.Audio = audio.Recorded; st.Mic = audio.MicOn; }
                    }
                    st.Write();
                    Thread.Sleep(400);
                }
            });
            heartbeat.IsBackground = true;
            heartbeat.Start();

            bool watchFocus = target != IntPtr.Zero && IsForeground(target);
            bool readsScreen = grab.ReadsScreen;
            long maxFrames = duration > 0 ? Math.Max(1, (long)Math.Round(duration * fps)) : long.MaxValue;
            bool broken = false;
            int failures = 0;
            long grabTicks = 0, grabs = 0, sent = 0;    // sent：最近一次送去编码的是第几帧
            Thread.CurrentThread.Priority = ThreadPriority.Highest;   // 游戏占满 CPU 时也要按时抓
            writer.Put(canvas, 0);
            canvas = null;
            st.Frames = st.Fresh = 1;
            while (st.Frames < maxFrames)
            {
                if (stopRequested || (stopFile != null && File.Exists(stopFile))) break;
                if (target != IntPtr.Zero && !IsWindow(target)) break;
                if (writer.Broken || enc.Process.HasExited) { broken = true; break; }

                // 记下开录后第一次失去焦点是被谁拿走的，「点不动」时用 jsoncut record status 查
                if (watchFocus && !IsForeground(target))
                {
                    watchFocus = false;
                    st.Focus += "；第 " + clock.Elapsed.ToString("0.0", inv) + " 秒前台换成「" + TitleOf(GetForegroundWindow()) + "」";
                }

                if (PauseWanted() != clock.Paused)
                {
                    if (clock.Paused) clock.Resume(); else clock.Pause();
                    st.Paused = clock.Paused;
                    st.Elapsed = clock.Elapsed;
                    st.Write();
                }
                grab.Idle();
                if (clock.Paused) { Thread.Sleep(20); continue; }

                // 画面从系统合成到交给我们要一小段时间，减掉它，声音才对得上
                double now = clock.Elapsed - grab.Latency;
                long due = Math.Min(maxFrames, (long)(now * fps) + 1);
                if (st.Frames >= due)
                {
                    Thread.Sleep(Math.Max(1, Math.Min(8, (int)((st.Frames / (double)fps - now) * 1000))));
                    continue;
                }

                if (canvas == null) canvas = writer.Take(50);
                if (canvas == null) continue;   // 编码跟不上，等它腾出画布；欠下的帧重复上一张
                due = Math.Min(maxFrames, (long)((clock.Elapsed - grab.Latency) * fps) + 1);
                long from = Stopwatch.GetTimestamp();
                int got = grab.Fill(canvas);
                grabTicks += Stopwatch.GetTimestamp() - from;
                st.GrabMs = grabTicks * 1000.0 / Stopwatch.Frequency / ++grabs;
                if (got == 1) { st.Fresh++; failures = 0; }
                else if (got < 0 && target != IntPtr.Zero && !IsIconic(target) && !grab.FromScreen && ++failures > fps) grab.FromScreen = true;
                st.Engine = grab.Engine;
                st.EngineNote = grab.GpuError;
                st.LagMs = grab.Latency * 1000;
                if (grab.ReadsScreen && !readsScreen)
                {
                    readsScreen = true;
                    if (ball != null) ball.OnScreenCapture();
                }

                // 画面没变就不用送，隔一秒送一次，中途被强杀时少丢一点
                long index = Math.Max(due - 1, st.Frames);
                if (got == 1 || index - sent >= fps)
                {
                    writer.Put(got == 1 ? canvas : null, index);
                    if (got == 1) canvas = null;
                    sent = index;
                }
                st.Repeated += index - st.Frames;
                st.Frames = index + 1;
            }
            clock.Pause();
            if (ball != null) ball.Dismiss();
            long end = Math.Max(st.Frames, Math.Min(maxFrames, (long)Math.Round(clock.Elapsed * fps)));
            st.Elapsed = clock.Elapsed;
            st.Paused = false;
            st.Mic = false;
            st.State = "finishing";
            st.Write();
            if (sent < end - 1) writer.Put(null, end - 1);     // 最后一帧要送到，成片时长才等于实际时长
            st.Frames = end;
            writer.Finish();
            broken |= writer.Broken;
            st.WriteMs = writer.AverageMs;

            try { enc.Process.StandardInput.Close(); }
            catch (IOException) { broken = true; }
            bool ok = enc.Wait() && !broken;
            bool sound = audio != null && audio.Finish((double)st.Frames / fps);
            st.Audio = audio != null ? audio.Recorded : "";
            if (audio != null && !sound)
            {
                if (st.Audio.Length > 0) st.AddNote("声音录制中断，成片没有声音");
                st.Audio = "";
                File.Delete(audioPart);
            }

            if (File.Exists(part) && new FileInfo(part).Length > 0)
            {
                bool muxed = sound && new Ffmpeg(ffmpeg, false, "-y", "-hide_banner", "-loglevel", "error",
                    "-i", part, "-i", audioPart, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-bsf:a", "aac_adtstoasc",
                    "-movflags", "+faststart", output).Wait();
                if (sound && !muxed) { st.AddNote("声音没能合进视频，单独存在 " + audioPart); st.Audio = ""; }
                if (muxed) File.Delete(audioPart);
                if (!muxed) muxed = new Ffmpeg(ffmpeg, false, "-y", "-hide_banner", "-loglevel", "error",
                    "-i", part, "-c", "copy", "-movflags", "+faststart", output).Wait();
                if (muxed) File.Delete(part);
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
            PrintErr("用法: JsonCutRec list | thumb --hwnd N --out x.jpg [--max 360] | record (--hwnd N|--title 子串|--screen) --out x.mp4 --ffmpeg 路径 --stop-file 路径 --status-file 路径 [--pause-file 路径] [--fps 30] [--duration 秒] [--audio] [--mic] [--ball] [--no-cursor] [--no-focus] [--engine wgc|printwindow]");
            return 64;
        }
        catch (Exception e)
        {
            PrintErr(e.Message);
            return 1;
        }
    }
}

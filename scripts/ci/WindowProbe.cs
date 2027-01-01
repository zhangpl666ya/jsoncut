// CI 用的小工具：冒充游戏窗口，并提供系统级的鼠标点击和前台窗口查询。
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Media;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class WindowProbe
{
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public int type; public int pad; public int dx, dy, data, flags, time; public int pad2; public IntPtr extra; }
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class DeviceEnumerator { }
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDevices { int Skip(); [PreserveSig] int GetDefault(int flow, int role, out IDevice device); }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int context, IntPtr args, [MarshalAs(UnmanagedType.IUnknown)] out object o);
        int Skip();
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }
    // 「声音设置」里停用 / 启用设备用的接口，微软没有公开文档
    [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class PolicyConfig { }
    [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPolicyConfig
    {
        int P1(); int P2(); int P3(); int P4(); int P5(); int P6(); int P7(); int P8(); int P9(); int P10(); int P11();
        [PreserveSig] int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string id, int visible);
    }
    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMeter { [PreserveSig] int GetPeak(out float peak); }
    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IClient
    {
        [PreserveSig] int Initialize(int mode, uint flags, long buffer, long period, IntPtr format, IntPtr session);
        int S1(); int S2(); int S3(); int S4(); [PreserveSig] int GetMixFormat(out IntPtr format); int S6();
        [PreserveSig] int Start(); int S7(); int S8(); int S9();
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    }
    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICapture
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out long pos, out long hns);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNext(out uint frames);
    }
    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);

    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int max);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint flags);
    [DllImport("gdi32.dll")] static extern bool GdiFlush();
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, int flags, IntPtr extra);

    static string Describe(IntPtr h)
    {
        StringBuilder t = new StringBuilder(256), c = new StringBuilder(256);
        GetWindowTextW(h, t, 256);
        GetClassNameW(h, c, 256);
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        return h.ToInt64() + "|" + pid + "|" + c + "|" + t + (IsIconic(h) ? "|最小化" : "");
    }

    static void Mouse(int flags)
    {
        INPUT[] i = new INPUT[1];
        i[0].flags = flags;
        SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
    }

    /// 像游戏一样：不停重画；只有自己在前台时点击才算数
    sealed class Game : Form
    {
        readonly string log;
        int hue;
        long flashUntil;
        long armed;            // 闪白的时刻，等着量声音多久后真的响起来
        /// beep=true：每 2 秒整屏闪白 0.3 秒，同时响一声，用来量音画是否同步
        public Game(string title, string logFile, bool beep)
        {
            log = logFile;
            Text = title;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = new Rectangle(60, 60, 800, 560);
            DoubleBuffered = true;
            System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
            t.Interval = 16;
            t.Tick += delegate { hue = (hue + 3) % 256; Invalidate(); };
            t.Start();
            if (!beep) return;
            SoundPlayer player = new SoundPlayer(Tone());
            player.Load();
            System.Windows.Forms.Timer f = new System.Windows.Forms.Timer();
            f.Interval = 2000;
            f.Tick += delegate { flashUntil = Environment.TickCount + 300; Refresh(); Interlocked.Exchange(ref armed, Stopwatch.GetTimestamp()); player.Play(); };
            f.Start();
            Thread m = new Thread(Meter);
            m.IsBackground = true;
            m.SetApartmentState(ApartmentState.MTA);
            m.Start();
        }
        /// 盯着声卡电平，记下每次闪白后隔了多少毫秒才真正出声
        void Meter()
        {
            timeBeginPeriod(1);
            IDevice dev;
            object o;
            Guid iid = typeof(IMeter).GUID;
            if (((IDevices)new DeviceEnumerator()).GetDefault(0, 0, out dev) != 0 || dev.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) return;
            IMeter meter = (IMeter)o;
            // 同时自己接两路回环（系统转成 48k 整数 / 设备原始格式），看时间戳和电平差多少
            Tap converted = new Tap(dev, false), native = new Tap(dev, true);
            double metered = -1;
            long flashAt = 0;
            bool logged = true;
            while (true)
            {
                float peak;
                long from = Interlocked.Read(ref armed);
                if (from != flashAt) { flashAt = from; metered = converted.Stamped = native.Stamped = -1; logged = false; }
                if (metered < 0 && meter.GetPeak(out peak) == 0 && peak > 0.05f) metered = Ms(Stopwatch.GetTimestamp() - flashAt);
                converted.Poll(flashAt);
                native.Poll(flashAt);
                if (!logged && metered >= 0 && converted.Stamped >= 0 && native.Stamped >= 0)
                {
                    Log("beep " + (int)metered + " 时间戳 " + (int)converted.Stamped + " 读到 " + (int)converted.Read
                        + " | 原始格式 时间戳 " + (int)native.Stamped + " 读到 " + (int)native.Read + " " + native.Info);
                    logged = true;
                }
                Thread.Sleep(1);
            }
        }
        sealed class Tap
        {
            readonly ICapture capture;
            readonly bool native;
            readonly int channels = 2, rate = 48000;
            public double Stamped = -1, Read = -1;
            public string Info = "";
            public Tap(IDevice dev, bool native)
            {
                this.native = native;
                object o;
                Guid iid = typeof(IClient).GUID;
                dev.Activate(ref iid, 23, IntPtr.Zero, out o);
                IClient client = (IClient)o;
                IntPtr fmt;
                if (native)
                {
                    client.GetMixFormat(out fmt);
                    channels = Marshal.ReadInt16(fmt, 2);
                    rate = Marshal.ReadInt32(fmt, 4);
                    Info = rate + "Hz×" + channels + "×" + Marshal.ReadInt16(fmt, 14) + "bit";
                }
                else
                {
                    fmt = Marshal.AllocHGlobal(18);
                    Marshal.Copy(new byte[] { 1, 0, 2, 0, 0x80, 0xBB, 0, 0, 0, 0xEE, 2, 0, 4, 0, 16, 0, 0, 0 }, 0, fmt, 18);
                }
                int hr = client.Initialize(0, native ? 0x00020000u : 0x88020000u, 10000000, 0, fmt, IntPtr.Zero);
                if (hr != 0) throw new Exception("Initialize 0x" + hr.ToString("X8"));
                iid = typeof(ICapture).GUID;
                client.GetService(ref iid, out o);
                capture = (ICapture)o;
                client.Start();
            }
            public void Poll(long flashAt)
            {
                uint n;
                while (capture.GetNext(out n) == 0 && n > 0)
                {
                    IntPtr data; uint frames, flags; long pos, hns;
                    if (capture.GetBuffer(out data, out frames, out flags, out pos, out hns) != 0) return;
                    for (int i = 0; Stamped < 0 && (flags & 2) == 0 && i < frames; i++)
                    {
                        double v = native ? BitConverter.ToSingle(BitConverter.GetBytes(Marshal.ReadInt32(data, i * channels * 4)), 0)
                            : Marshal.ReadInt16(data, i * 4) / 32768.0;
                        if (Math.Abs(v) < 0.045) continue;
                        Stamped = (hns - flashAt * 1e7 / Stopwatch.Frequency) / 1e4 + i * 1000.0 / rate;
                        Read = Ms(Stopwatch.GetTimestamp() - flashAt);
                    }
                    capture.ReleaseBuffer(frames);
                }
            }
        }
        static double Ms(long ticks) { return ticks * 1000.0 / Stopwatch.Frequency; }
        /// 音高在 0.3 秒里从 600 滑到 1800 Hz：和晚到几毫秒以上的自己叠在一起，能量总是两份相加。
        /// 用固定音高的话，两份可能正好抵消，也可能正好一样响，看不出叠没叠
        static MemoryStream Tone()
        {
            const int rate = 48000, n = rate * 3 / 10;
            MemoryStream m = new MemoryStream();
            BinaryWriter w = new BinaryWriter(m);
            w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + n * 2); w.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
            w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
            w.Write(Encoding.ASCII.GetBytes("data")); w.Write(n * 2);
            for (int i = 0; i < n; i++) w.Write((short)(12000 * Math.Sin(2 * Math.PI * (600 + 600.0 * i / n) * i / rate)));
            m.Position = 0;
            return m;
        }
        void Log(string s) { lock (this) File.AppendAllText(log, DateTime.Now.ToString("HH:mm:ss.fff") + " " + s + "\n"); }
        protected override void OnActivated(EventArgs e) { base.OnActivated(e); Log("activated"); }
        protected override void OnDeactivate(EventArgs e) { base.OnDeactivate(e); Log("deactivated"); }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            Log("down " + (GetForegroundWindow() == Handle ? "foreground" : "background") + " " + e.X + "," + e.Y);
            base.OnMouseDown(e);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            if (Environment.TickCount < flashUntil) { e.Graphics.Clear(Color.White); return; }
            e.Graphics.Clear(Color.FromArgb(20, 60, 160));
            using (Brush b = new SolidBrush(Color.FromArgb(255, 220, hue))) e.Graphics.FillRectangle(b, hue * 2, 200, 120, 120);
        }
    }

    /// 另接一路麦克风作对照，查录屏器录到的杂音是不是声卡自己给的。输出三种行，时刻都是 1970 年起的毫秒：
    /// 「响 时刻 毫秒数 峰值」（停不到 30 毫秒算同一声）、「断 时刻 空了几毫秒 标记」、「格式 …」
    sealed class MicTap
    {
        readonly ICapture capture;
        readonly bool native;
        readonly int channels = 2, rate = 48000;
        readonly string name;
        readonly StreamWriter log;
        double from = -1, to, end = -1;
        float peak;

        MicTap(IDevice dev, bool native, StreamWriter log)
        {
            this.native = native;
            this.log = log;
            name = native ? "原始" : "转换";
            object o;
            Guid iid = typeof(IClient).GUID;
            dev.Activate(ref iid, 23, IntPtr.Zero, out o);
            IClient client = (IClient)o;
            IntPtr fmt;
            client.GetMixFormat(out fmt);
            if (native)
            {
                channels = Marshal.ReadInt16(fmt, 2);
                rate = Marshal.ReadInt32(fmt, 4);
                log.WriteLine("格式 " + rate + "Hz×" + channels + "×" + Marshal.ReadInt16(fmt, 14) + "bit");
            }
            else
            {
                // 和录屏器一样，让系统转成 48k 整数
                fmt = Marshal.AllocHGlobal(18);
                Marshal.Copy(new byte[] { 1, 0, 2, 0, 0x80, 0xBB, 0, 0, 0, 0xEE, 2, 0, 4, 0, 16, 0, 0, 0 }, 0, fmt, 18);
            }
            int hr = client.Initialize(0, native ? 0u : 0x88000000u, 10000000, 0, fmt, IntPtr.Zero);
            if (hr != 0) throw new Exception("Initialize 0x" + hr.ToString("X8"));
            iid = typeof(ICapture).GUID;
            client.GetService(ref iid, out o);
            capture = (ICapture)o;
            client.Start();
        }
        bool Poll()
        {
            uint n;
            int hr;
            while ((hr = capture.GetNext(out n)) == 0 && n > 0)
            {
                IntPtr data; uint frames, flags; long pos, hns;
                if (capture.GetBuffer(out data, out frames, out flags, out pos, out hns) != 0) return false;
                double at = (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds - (Stopwatch.GetTimestamp() * 1e7 / Stopwatch.Frequency - hns) / 1e4;
                if (end >= 0 && (Math.Abs(at - end) > 3 || (flags & 1) != 0)) log.WriteLine(name + " 断 " + at.ToString("F1") + " " + (at - end).ToString("F1") + " " + flags);
                end = at + frames * 1000.0 / rate;
                for (int i = 0; i < frames; i++)
                {
                    double t = at + i * 1000.0 / rate;
                    float v = (flags & 2) != 0 ? 0 : Math.Abs(native ? BitConverter.ToSingle(BitConverter.GetBytes(Marshal.ReadInt32(data, i * channels * 4)), 0)
                        : Marshal.ReadInt16(data, i * 4) / 32768f);
                    if (v > 1500 / 32768f) { if (from < 0) { from = t; peak = 0; } to = t; peak = Math.Max(peak, v); }
                    else if (from >= 0 && t - to > 30) { log.WriteLine(name + " 响 " + from.ToString("F1") + " " + (to - from).ToString("F2") + " " + (int)(peak * 32768)); from = -1; }
                }
                capture.ReleaseBuffer(frames);
            }
            return hr == 0;
        }
        /// 一直听到被结束，或者设备没了
        public static void Run(string file)
        {
            using (StreamWriter log = new StreamWriter(file, false, new UTF8Encoding(false)))
            {
                log.AutoFlush = true;
                IDevice dev;
                if (((IDevices)new DeviceEnumerator()).GetDefault(1, 0, out dev) != 0) { log.WriteLine("没有麦克风"); return; }
                timeBeginPeriod(1);
                MicTap converted = new MicTap(dev, false, log), native = new MicTap(dev, true, log);
                while (converted.Poll() & native.Poll()) Thread.Sleep(1);
            }
        }
    }

    /// 每秒更新 60 次的运动画面。左上角 12 个色块是帧编号（格雷码，每次只变一块，抓到一半也不会读错）
    sealed class Motion : Form
    {
        readonly int width, height;
        readonly string log;
        public Motion(string title, string logFile, int w, int h)
        {
            Text = title; log = logFile; width = w; height = h;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(20, 60, 160);
        }
        protected override void WndProc(ref Message m)
        {
            base.WndProc(ref m);
            // WM_GETMINMAXINFO：允许窗口比屏幕大，测试机的屏幕没有 2560 宽
            if (m.Msg == 0x24) { Marshal.WriteInt32(m.LParam, 32, 8000); Marshal.WriteInt32(m.LParam, 36, 8000); }
        }
        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            SetWindowPos(Handle, IntPtr.Zero, 0, 0, width, height, 0x4);
            Thread t = new Thread(Loop);
            t.IsBackground = true;
            t.Priority = ThreadPriority.Highest;
            t.Start(Handle);
        }
        void Loop(object handle)
        {
            timeBeginPeriod(1);
            Stopwatch sw = Stopwatch.StartNew();
            int last = -1, drawn = 0, second = 0, oldX = 0;
            using (Graphics g = Graphics.FromHwnd((IntPtr)handle))
            using (Brush back = new SolidBrush(BackColor)) using (Brush bar = new SolidBrush(Color.FromArgb(255, 220, 90)))
            while (true)
            {
                int n = (int)(sw.Elapsed.TotalSeconds * 60);
                if (n == last) { Thread.Sleep(1); continue; }
                last = n;
                int code = n ^ (n >> 1), x = n * 12 % width;
                g.FillRectangle(back, oldX, 100, 160, height - 100);
                g.FillRectangle(bar, x, 100, 160, height - 100);
                oldX = x;
                for (int i = 0; i < 12; i++) g.FillRectangle((code >> i & 1) != 0 ? Brushes.White : Brushes.Black, 40 + i * 40, 40, 40, 40);
                g.Flush(System.Drawing.Drawing2D.FlushIntention.Sync);
                GdiFlush();
                drawn++;
                if ((int)sw.Elapsed.TotalSeconds != second) { File.AppendAllText(log, "draws " + drawn + "\n"); second = (int)sw.Elapsed.TotalSeconds; drawn = 0; }
            }
        }
    }

    [STAThread]
    static int Main(string[] a)
    {
        SetProcessDPIAware();
        Console.OutputEncoding = new UTF8Encoding(false);
        if (a[0] == "window")
        {
            Application.Run(new Game(a[1], a[2], a.Length > 3));
        }
        else if (a[0] == "motion")
        {
            Application.Run(new Motion(a[1], a[2], int.Parse(a[3]), int.Parse(a[4])));
        }
        else if (a[0] == "fg")
        {
            Console.WriteLine(Describe(GetForegroundWindow()));
        }
        else if (a[0] == "watch")
        {
            // 记录前台窗口的每次变化
            Stopwatch sw = Stopwatch.StartNew();
            IntPtr last = new IntPtr(-1);
            while (sw.ElapsedMilliseconds < int.Parse(a[1]))
            {
                IntPtr h = GetForegroundWindow();
                if (h != last) { Console.WriteLine(DateTime.Now.ToString("HH:mm:ss.fff") + " " + Describe(h)); last = h; }
                Thread.Sleep(5);
            }
        }
        else if (a[0] == "click")
        {
            SetCursorPos(int.Parse(a[1]), int.Parse(a[2]));
            Thread.Sleep(60);
            Mouse(2);
            Thread.Sleep(40);
            Mouse(4);
        }
        else if (a[0] == "drag")
        {
            int x = int.Parse(a[1]), y = int.Parse(a[2]), x2 = int.Parse(a[3]), y2 = int.Parse(a[4]);
            SetCursorPos(x, y);
            Thread.Sleep(80);
            Mouse(2);
            for (int i = 1; i <= 20; i++) { Thread.Sleep(15); SetCursorPos(x + (x2 - x) * i / 20, y + (y2 - y) * i / 20); }
            Thread.Sleep(60);
            Mouse(4);
        }
        else if (a[0] == "hotkey")
        {
            // Ctrl+Shift+指定键
            byte vk = byte.Parse(a[1]);
            keybd_event(0x11, 0, 0, IntPtr.Zero); keybd_event(0x10, 0, 0, IntPtr.Zero); keybd_event(vk, 0, 0, IntPtr.Zero);
            Thread.Sleep(50);
            keybd_event(vk, 0, 2, IntPtr.Zero); keybd_event(0x10, 0, 2, IntPtr.Zero); keybd_event(0x11, 0, 2, IntPtr.Zero);
        }
        else if (a[0] == "move")
        {
            SetCursorPos(int.Parse(a[1]), int.Parse(a[2]));
        }
        else if (a[0] == "find")
        {
            // 按标题找可见的顶层窗口，输出 左 上 宽 高
            EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                StringBuilder t = new StringBuilder(256);
                GetWindowTextW(h, t, 256);
                RECT r;
                if (t.ToString() == a[1] && IsWindowVisible(h) && GetWindowRect(h, out r))
                    Console.WriteLine(r.Left + " " + r.Top + " " + (r.Right - r.Left) + " " + (r.Bottom - r.Top));
                return true;
            }, IntPtr.Zero);
        }
        else if (a[0] == "ballshot")
        {
            // 悬浮球不允许被截屏，要看长什么样只能直接取它画好的位图
            Assembly rec = Assembly.LoadFrom(a[1]);
            BindingFlags any = BindingFlags.Instance | BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public;
            Type ballType = rec.GetType("JsonCutRec+Ball"), clockType = rec.GetType("JsonCutRec+RecClock"), audioType = rec.GetType("JsonCutRec+AudioRecorder");
            object clock = Activator.CreateInstance(clockType, true);
            object audio = Activator.CreateInstance(audioType, any, null, new object[] { clock, "", "", true, false, true }, null);
            object ball = Activator.CreateInstance(ballType, any, null, new object[] { IntPtr.Zero, clock, audio, "麦克风没有权限（Windows 设置 › 隐私 › 麦克风 › 允许桌面应用访问）" }, null);
            // 上排录制中：带提示 / 没收音 / 收音 / 收音且移上去；下排暂停中同样四种
            using (Bitmap sheet = new Bitmap(320 * 4, 128 * 2))
            {
                using (Graphics g = Graphics.FromImage(sheet))
                {
                    g.Clear(Color.FromArgb(120, 150, 120));
                    for (int i = 0; i < 8; i++)
                    {
                        rec.GetType("JsonCutRec").GetField("pauseFlag", any).SetValue(null, i >= 4);
                        ballType.GetField("hover", any).SetValue(ball, i % 2 == 1);
                        audioType.GetField("micOn", any).SetValue(audio, i % 4 >= 2);
                        ballType.GetMethod("Draw", any).Invoke(ball, null);
                        g.DrawImage((Image)ballType.GetField("surface", any).GetValue(ball), i % 4 * 320 - 40, i / 4 * 128);
                        if (i == 0) ballType.GetField("beat", any).SetValue(ball, 100);
                    }
                }
                sheet.Save(a[2], System.Drawing.Imaging.ImageFormat.Png);
            }
        }
        else if (a[0] == "mictap")
        {
            MicTap.Run(a[1]);
        }
        else if (a[0] == "mic")
        {
            // mic off：停用默认麦克风，输出它的编号；mic on 编号：重新启用
            IDevice dev;
            string id = a.Length > 2 ? a[2] : null;
            if (id == null && ((IDevices)new DeviceEnumerator()).GetDefault(1, 0, out dev) == 0) dev.GetId(out id);
            int hr = ((IPolicyConfig)new PolicyConfig()).SetEndpointVisibility(id, a[1] == "on" ? 1 : 0);
            if (hr != 0) throw new Exception("SetEndpointVisibility 0x" + hr.ToString("X8"));
            Console.WriteLine(id);
        }
        else if (a[0] == "screen")
        {
            Console.WriteLine(Screen.PrimaryScreen.Bounds.Width + " " + Screen.PrimaryScreen.Bounds.Height);
        }
        else if (a[0] == "minimize")
        {
            ShowWindow(new IntPtr(long.Parse(a[1])), 6);
        }
        else if (a[0] == "webview")
        {
            // 指定进程里网页区域的屏幕坐标，用来把页面坐标换成屏幕坐标
            uint want = uint.Parse(a[1]);
            EnumWindows(delegate(IntPtr top, IntPtr l)
            {
                uint pid;
                GetWindowThreadProcessId(top, out pid);
                if (pid != want || !IsWindowVisible(top)) return true;
                EnumChildWindows(top, delegate(IntPtr h, IntPtr l2)
                {
                    StringBuilder c = new StringBuilder(256);
                    GetClassNameW(h, c, 256);
                    RECT r;
                    if (c.ToString() == "Chrome_RenderWidgetHostHWND" && GetWindowRect(h, out r))
                        Console.WriteLine(r.Left + " " + r.Top + " " + (r.Right - r.Left) + " " + (r.Bottom - r.Top) + " " + top.ToInt64());
                    return true;
                }, IntPtr.Zero);
                return true;
            }, IntPtr.Zero);
        }
        else return 64;
        return 0;
    }
}

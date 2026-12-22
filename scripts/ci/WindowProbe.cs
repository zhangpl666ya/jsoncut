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
    interface IDevice { [PreserveSig] int Activate(ref Guid iid, int context, IntPtr args, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMeter { [PreserveSig] int GetPeak(out float peak); }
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
            while (true)
            {
                float peak;
                long from = Interlocked.Read(ref armed);
                if (from != 0 && meter.GetPeak(out peak) == 0 && peak > 0.05f)
                {
                    Log("beep " + (Stopwatch.GetTimestamp() - from) * 1000 / Stopwatch.Frequency);
                    Interlocked.Exchange(ref armed, 0);
                }
                Thread.Sleep(1);
            }
        }
        static MemoryStream Tone()
        {
            const int rate = 48000, n = rate * 3 / 10;
            MemoryStream m = new MemoryStream();
            BinaryWriter w = new BinaryWriter(m);
            w.Write(Encoding.ASCII.GetBytes("RIFF")); w.Write(36 + n * 2); w.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
            w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
            w.Write(Encoding.ASCII.GetBytes("data")); w.Write(n * 2);
            for (int i = 0; i < n; i++) w.Write((short)(12000 * Math.Sin(2 * Math.PI * 1000 * i / rate)));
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

    [STAThread]
    static int Main(string[] a)
    {
        SetProcessDPIAware();
        Console.OutputEncoding = new UTF8Encoding(false);
        if (a[0] == "window")
        {
            Application.Run(new Game(a[1], a[2], a.Length > 3));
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
            Type ballType = rec.GetType("JsonCutRec+Ball"), clockType = rec.GetType("JsonCutRec+RecClock");
            object clock = Activator.CreateInstance(clockType, true);
            object ball = Activator.CreateInstance(ballType, any, null, new object[] { IntPtr.Zero, clock, "麦克风没有权限（Windows 设置 › 隐私 › 麦克风 › 允许桌面应用访问）" }, null);
            using (Bitmap sheet = new Bitmap(320 * 2, 128 * 2))
            {
                using (Graphics g = Graphics.FromImage(sheet))
                {
                    g.Clear(Color.FromArgb(120, 150, 120));
                    for (int i = 0; i < 4; i++)
                    {
                        rec.GetType("JsonCutRec").GetField("pauseFlag", any).SetValue(null, i >= 2);
                        ballType.GetField("hover", any).SetValue(ball, i % 2 == 1);
                        ballType.GetMethod("Draw", any).Invoke(ball, null);
                        g.DrawImage((Image)ballType.GetField("surface", any).GetValue(ball), i % 2 * 320 - 20, i / 2 * 128);
                        if (i == 1) ballType.GetField("beat", any).SetValue(ball, 100);
                    }
                }
                sheet.Save(a[2], System.Drawing.Imaging.ImageFormat.Png);
            }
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

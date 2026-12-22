// CI 用的小工具：冒充游戏窗口，并提供系统级的鼠标点击和前台窗口查询。
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class WindowProbe
{
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public int type; public int pad; public int dx, dy, data, flags, time; public int pad2; public IntPtr extra; }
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
        public Game(string title, string logFile)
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
        }
        void Log(string s) { File.AppendAllText(log, DateTime.Now.ToString("HH:mm:ss.fff") + " " + s + "\n"); }
        protected override void OnActivated(EventArgs e) { base.OnActivated(e); Log("activated"); }
        protected override void OnDeactivate(EventArgs e) { base.OnDeactivate(e); Log("deactivated"); }
        protected override void OnMouseDown(MouseEventArgs e)
        {
            Log("down " + (GetForegroundWindow() == Handle ? "foreground" : "background") + " " + e.X + "," + e.Y);
            base.OnMouseDown(e);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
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
            Application.Run(new Game(a[1], a[2]));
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

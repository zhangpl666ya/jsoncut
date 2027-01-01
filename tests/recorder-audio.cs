// 录屏器收音的模拟：把 JsonCutRec.cs 原样的 AudioSource / AudioRecorder 接到假声卡上，量成片里有没有断口。
// 由 recorder-audio.test.ts 和 recorder/JsonCutRec.cs 一起编译，结果逐行输出「名字=数值」。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

static partial class JsonCutRec
{
    const BindingFlags ANY = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;

    /// 声卡给的一段数据：时间戳（成片的第几秒）、单声道采样、WASAPI 标记（1 = 和上一段接不上，4 = 时间戳不可信）
    sealed class Packet { public double Stamp; public short[] Data; public uint Flags; }

    sealed class FakeCard : IAudioCaptureClient
    {
        public List<long> ClockStarts;
        public Packet Waiting;
        GCHandle pin;
        public int GetNextPacketSize(out uint frames) { frames = Waiting == null ? 0u : (uint)Waiting.Data.Length; return 0; }
        public int GetBuffer(out IntPtr data, out uint frames, out uint flags, out long pos, out long hns)
        {
            short[] stereo = new short[Waiting.Data.Length * 2];
            for (int i = 0; i < stereo.Length; i++) stereo[i] = Waiting.Data[i / 2];
            pin = GCHandle.Alloc(stereo, GCHandleType.Pinned);
            data = pin.AddrOfPinnedObject();
            frames = (uint)Waiting.Data.Length;
            flags = Waiting.Flags;
            pos = 0;
            hns = RecClock.NowHns();
            // 不用真的等：把录制时钟的起点挪一下，让「现在」正好是这段数据的时间戳
            ClockStarts[0] = (long)(hns / 1e7 * Stopwatch.Frequency) - (long)(Waiting.Stamp * Stopwatch.Frequency);
            Waiting = null;
            return 0;
        }
        public int ReleaseBuffer(uint frames) { pin.Free(); return 0; }
    }

    /// 按顺序收完这些数据，返回成片里的声音；开头 1024 个采样是给编码器让出来的，补成 0
    static short[] Take(bool loopback, double seconds, IEnumerable<Packet> packets)
    {
        RecClock clock = new RecClock();
        clock.Resume();
        AudioRecorder rec = new AudioRecorder(clock, "", "", loopback, !loopback, false);
        AudioSource source = new AudioSource(loopback, rec);
        source.Close();
        FakeCard card = new FakeCard();
        card.ClockStarts = (List<long>)typeof(RecClock).GetField("starts", ANY).GetValue(clock);
        FieldInfo capture = typeof(AudioSource).GetField("capture", ANY);
        capture.SetValue(source, card);
        MethodInfo flush = typeof(AudioRecorder).GetMethod("Flush", ANY);
        MemoryStream pcm = new MemoryStream();
        foreach (Packet p in packets)
        {
            card.Waiting = p;
            source.Pump(clock);
            flush.Invoke(rec, new object[] { pcm, (long)((p.Stamp - 0.5) * 48000) });
        }
        capture.SetValue(source, null);      // 假声卡不是 COM 对象，不能照常释放
        source.Close();
        flush.Invoke(rec, new object[] { pcm, (long)(seconds * 48000) });
        byte[] b = pcm.ToArray();
        short[] o = new short[1024 + b.Length / 4];
        for (int i = 1024; i < o.Length; i++) o[i] = BitConverter.ToInt16(b, (i - 1024) * 4);
        return o;
    }

    delegate double Wave(double t);
    delegate Packet Change(int i, Packet p);

    /// 每 10 毫秒一段。声卡自己的采样钟比电脑快 ppm；时间戳在真实时刻前后抖 jitter 秒
    static IEnumerable<Packet> Card(double from, double to, double ppm, double jitter, Wave wave, Change change)
    {
        Random random = new Random(1);
        double rate = 48000 * (1 + ppm / 1e6);
        for (int i = 0; ; i++)
        {
            double t = from + i * 480 / rate;
            if (t >= to) yield break;
            Packet p = new Packet();
            p.Data = new short[480];
            for (int k = 0; k < 480; k++) p.Data[k] = (short)Math.Round(wave(t + k / rate));
            p.Stamp = Math.Max(0, t + (random.NextDouble() * 2 - 1) * jitter);
            if (change != null) p = change(i, p);
            if (p != null) yield return p;
        }
    }

    static double Hum(double t) { return 8000 * Math.Sin(2 * Math.PI * 200 * t); }

    /// 200 Hz 正弦里的断口：相邻三点弯得比正常（最多 6）厉害得多。返回有几处（0.1 秒内算一处）
    static int Clicks(short[] o, double from, double to)
    {
        int n = 0, last = -99999;
        for (int i = (int)(from * 48000) + 1; i < (int)(to * 48000) - 1; i++)
        {
            if (Math.Abs(o[i + 1] - 2 * o[i] + o[i - 1]) <= 60) continue;
            if (i - last > 4800) n++;
            last = i;
        }
        return n;
    }
    /// 声音比该在的位置最多偏多少毫秒（看 200 Hz 正弦过零的时刻，能量到 ±2.5 毫秒）
    static double Shift(short[] o, double from, double to)
    {
        double worst = 0;
        for (int i = (int)(from * 48000); i < (int)(to * 48000); i++)
            if (o[i] < 0 && o[i + 1] >= 0)
            {
                double t = (i + (double)-o[i] / (o[i + 1] - o[i])) / 48000 * 200;
                worst = Math.Max(worst, Math.Abs(t - Math.Round(t)) * 5);
            }
        return worst;
    }
    static int Peak(short[] o, double from, double to)
    {
        int peak = 0;
        for (int i = (int)(from * 48000); i < (int)(to * 48000); i++) peak = Math.Max(peak, Math.Abs((int)o[i]));
        return peak;
    }
    /// 该一直响着的 200 Hz 里，有多少个周期（5 毫秒）变轻或没了
    static int Dips(short[] o, double from, double to)
    {
        int n = 0;
        for (double t = from; t < to; t += 0.005) if (Peak(o, t, t + 0.005) < 7800) n++;
        return n;
    }
    static void Say(string name, double value) { Console.WriteLine(name + "=" + value.ToString("0.###", CultureInfo.InvariantCulture)); }

    internal static void AudioTest()
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        foreach (int ppm in new int[] { 0, 50, -50, 300, -300 })
        {
            // 十分钟里 300 ppm 会差出 180 毫秒
            short[] o = Take(false, 600, Card(0, 600, ppm, 0.003, Hum, null));
            Say("采样钟偏" + ppm + "断口", Clicks(o, 0.1, 599.5) + Dips(o, 0.1, 599.5));
            Say("采样钟偏" + ppm + "偏移", Shift(o, 0.1, 599.5));
        }
        {
            // 一段的时间戳错了 80 毫秒；有的驱动每段都说「接不上」
            short[] o = Take(false, 10, Card(0, 10, 0, 0.003, Hum, delegate(int i, Packet p) { if (i == 400) p.Stamp += 0.08; if (i == 600) p.Stamp -= 0.08; return p; }));
            Say("时间戳错一次断口", Clicks(o, 0.1, 9.9) + Dips(o, 0.1, 9.9));
            o = Take(false, 10, Card(0, 10, 0, 0.005, Hum, delegate(int i, Packet p) { p.Flags = 1; return p; }));
            Say("每段都标断开断口", Clicks(o, 0.1, 9.9) + Dips(o, 0.1, 9.9));
            o = Take(false, 10, Card(0, 10, 0, 0.005, Hum, delegate(int i, Packet p) { p.Flags = 4; p.Stamp += i % 50 * 0.002; return p; }));
            Say("时间戳不可信断口", Clicks(o, 0.1, 9.9) + Dips(o, 0.1, 9.9));
        }
        foreach (uint flag in new uint[] { 0, 1 })
        {
            // 声卡停了 0.3 秒，系统标或没标「接不上」：后面的声音要回到正确的位置
            short[] o = Take(false, 10, Card(0, 10, 0, 0, Hum, delegate(int i, Packet p) { if (i == 430) p.Flags = flag; return i >= 400 && i < 430 ? null : p; }));
            Say("断流后偏移" + flag, Shift(o, 4.5, 9.9));
            Say("断流中响度" + flag, Peak(o, 4.05, 4.29));
            if (flag == 1) Say("断流两头断口", Clicks(o, 0.1, 9.9));
        }
        {
            // 时间戳一度整体偏后 0.2 秒再回来：不能把两份叠在一起
            short[] o = Take(false, 10, Card(0, 10, 0, 0, Hum, delegate(int i, Packet p) { if (i >= 300 && i < 500) p.Stamp += 0.2; return p; }));
            Say("时间戳退回响度", Peak(o, 0.1, 9.9));
            Say("时间戳退回后偏移", Shift(o, 6, 9.9));
        }
        {
            // 开关麦克风正好切在波峰上
            short[] o = Take(false, 4, Card(1.00125, 2.99, 0, 0, Hum, null));
            Say("开关麦克风断口", Clicks(o, 0.5, 3.5));
            Say("开关麦克风响度", Peak(o, 1.5, 2.5));
        }
        {
            // 声卡断流后先吐出 74 个旧采样再继续：不能多出一声「咔」
            short[] o = Take(false, 4, Card(0, 4, 0, 0, delegate(double t) { return 0; }, delegate(int i, Packet p) {
                if (i >= 200 && i < 230) return null;
                if (i == 230) { p.Flags = 1; for (int k = 0; k < 74; k++) p.Data[k] = (short)(12000 * Math.Sin(2 * Math.PI * k / 48)); }
                return p; }));
            Say("断流后旧采样响度", Peak(o, 0.1, 3.9));
        }
        {
            // 系统声音：没有播放时不给数据。隔 1 秒响一下，每次都要原样、准时，起音不能变软
            short[] o = Take(true, 6, Card(0, 5.6, 0, 0, delegate(double t) { return t % 1 < 0.3 ? 9000 : 0; }, delegate(int i, Packet p) {
                if (i % 100 == 0) p.Flags = 1;
                return i % 100 < 60 ? p : null; }));
            int soft = 0;
            for (int s = 1; s < 5; s++) for (int k = 0; k < 14400; k++) if (o[s * 48000 + k] != 9000) soft++;
            Say("系统声音走样", soft);
            Say("系统声音间隙响度", Peak(o, 1.31, 1.99));
        }
    }
}

static class RecorderAudioTest { static void Main() { JsonCutRec.AudioTest(); } }

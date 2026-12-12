# Long-running helper started by server.js. Reads commands from stdin and drives
# the Windows mouse, keyboard and an on-screen laser dot. One command per line:
#   m <dx> <dy>               move cursor relatively (pixels, fractions allowed); ignored while the laser is off
#   c                         left click
#   d / u                     left button down / up (for pen drawing)
#   k <vk> [<mod> ...]        press a virtual key, with optional modifiers (17=Ctrl, 16=Shift)
#   L 1 / L 0                 show / hide the laser dot at the cursor
#   S <size> <rrggbb> <0|1> [<0|1>]  laser style: size (logical px), colour, hide system cursor while lasering,
#                             start at the centre of the presenting screen on every press
#   p                         print current cursor position (for testing)
#   q                         quit

$src = @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public class LaserForm : Form {
    [StructLayout(LayoutKind.Sequential)] struct PT { public int X, Y; public PT(int x, int y) { X = x; Y = y; } }
    [StructLayout(LayoutKind.Sequential)] struct SZ { public int W, H; public SZ(int w, int h) { W = w; H = h; } }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct BLEND { public byte Op, Flags, Alpha, Format; }
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref PT pDst, ref SZ sz, IntPtr src, ref PT pSrc, int key, ref BLEND b, int flags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);

    public int Size2 = 48;

    public LaserForm() {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
    }

    protected override CreateParams CreateParams {
        get {
            var cp = base.CreateParams;
            // LAYERED | TRANSPARENT (click-through) | TOPMOST | TOOLWINDOW | NOACTIVATE
            cp.ExStyle |= 0x80000 | 0x20 | 0x8 | 0x80 | 0x08000000;
            return cp;
        }
    }
    protected override bool ShowWithoutActivation { get { return true; } }

    public void Render(int size, Color c) {
        Size2 = size;
        using (var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb)) {
            using (var g = Graphics.FromImage(bmp)) {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                using (var path = new GraphicsPath()) {
                    path.AddEllipse(0, 0, size - 1, size - 1);
                    using (var br = new PathGradientBrush(path)) {
                        br.CenterColor = Color.FromArgb(170, c);
                        br.SurroundColors = new[] { Color.FromArgb(0, c) };
                        g.FillPath(br, path);
                    }
                }
                float core = size * 0.34f;
                using (var b = new SolidBrush(Color.FromArgb(255, c)))
                    g.FillEllipse(b, (size - core) / 2, (size - core) / 2, core, core);
                float hot = size * 0.15f;
                using (var b = new SolidBrush(Color.FromArgb(235, 255, 250, 245)))
                    g.FillEllipse(b, (size - hot) / 2, (size - hot) / 2, hot, hot);
            }
            IntPtr screen = GetDC(IntPtr.Zero);
            IntPtr mem = CreateCompatibleDC(screen);
            IntPtr hbmp = bmp.GetHbitmap(Color.FromArgb(0));
            IntPtr old = SelectObject(mem, hbmp);
            var sz = new SZ(size, size);
            var src = new PT(0, 0);
            var dst = new PT(Left, Top);
            var blend = new BLEND { Op = 0, Flags = 0, Alpha = 255, Format = 1 };
            UpdateLayeredWindow(Handle, screen, ref dst, ref sz, mem, ref src, 0, ref blend, 2);
            SelectObject(mem, old);
            DeleteObject(hbmp);
            DeleteDC(mem);
            ReleaseDC(IntPtr.Zero, screen);
        }
    }

    public void MoveCenter(int x, int y, bool show) {
        // HWND_TOPMOST, SWP_NOSIZE | SWP_NOACTIVATE (| SWP_SHOWWINDOW)
        SetWindowPos(Handle, new IntPtr(-1), x - Size2 / 2, y - Size2 / 2, 0, 0, 0x1 | 0x10 | (show ? 0x40u : 0u));
    }
    public void HideDot() { ShowWindow(Handle, 0); }
}

public static class IPhonePointer {
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
    [DllImport("user32.dll")] static extern IntPtr CreateCursor(IntPtr inst, int hx, int hy, int w, int h, byte[] and, byte[] xor);
    [DllImport("user32.dll")] static extern bool SetSystemCursor(IntPtr cur, uint id);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint p, IntPtr pv, uint win);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

    const uint LEFTDOWN = 0x02, LEFTUP = 0x04;
    const uint KEYUP = 0x02, EXTENDED = 0x01;
    static readonly uint[] CursorIds = { 32512, 32513, 32514, 32515, 32516, 32642, 32643, 32644, 32645, 32646, 32648, 32649, 32650 };

    static LaserForm form;
    static bool laserOn = false;
    static bool cursorHidden = false;
    static bool hideCursor = true;
    static bool centerMode = false;
    static int laserSize = 48;
    static Color laserColor = Color.FromArgb(255, 40, 60);
    static float dpiScale = 1f;
    static int movePending = 0;
    // Recent cursor positions, to undo the small jerk the thumb makes when it lets go of the button.
    const int ReleaseRewindMs = 150;
    static readonly System.Collections.Generic.List<long[]> history = new System.Collections.Generic.List<long[]>();

    static bool IsExtended(int vk) { return (vk >= 33 && vk <= 40) || vk == 45 || vk == 46; }

    static void Key(int vk, bool up) {
        uint f = (up ? KEYUP : 0) | (IsExtended(vk) ? EXTENDED : 0);
        keybd_event((byte)vk, 0, f, UIntPtr.Zero);
    }

    static void HideSystemCursor() {
        if (cursorHidden) return;
        var and = new byte[32 * 4]; var xor = new byte[32 * 4];
        for (int i = 0; i < and.Length; i++) and[i] = 0xFF;
        foreach (var id in CursorIds) SetSystemCursor(CreateCursor(IntPtr.Zero, 0, 0, 32, 32, and, xor), id);
        cursorHidden = true;
    }
    static void RestoreSystemCursor() {
        SystemParametersInfo(0x57 /*SPI_SETCURSORS*/, 0, IntPtr.Zero, 0);
        cursorHidden = false;
    }

    static void Ui(Action a) {
        try { form.BeginInvoke(a); } catch { }
    }

    static void RenderLaser() {
        int px = Math.Max(8, (int)Math.Round(laserSize * dpiScale));
        var c = laserColor;
        Ui(() => form.Render(px, c));
    }

    static void FollowCursor(bool show) {
        if (!laserOn) return;
        if (!show && Interlocked.Exchange(ref movePending, 1) == 1) return; // coalesce moves
        Ui(() => {
            Interlocked.Exchange(ref movePending, 0);
            if (!laserOn) return;
            POINT pt; GetCursorPos(out pt);
            form.MoveCenter(pt.X, pt.Y, show);
        });
    }

    static void SetLaser(bool on) {
        if (on == laserOn) return;
        laserOn = on;
        if (on) {
            if (centerMode) {
                // Like a Logitech Spotlight: the dot always starts at the centre of the screen
                // the slideshow is on. On release the mouse stays where the dot was.
                IntPtr fg = GetForegroundWindow();
                Rectangle b = fg != IntPtr.Zero ? Screen.FromHandle(fg).Bounds : Screen.PrimaryScreen.Bounds;
                SetCursorPos(b.Left + b.Width / 2, b.Top + b.Height / 2);
            }
            if (hideCursor) HideSystemCursor();
            FollowCursor(true);
        } else {
            long cutoff = Environment.TickCount - ReleaseRewindMs;
            for (int i = 0; i < history.Count; i++) {
                if (history[i][0] >= cutoff) { SetCursorPos((int)history[i][1], (int)history[i][2]); break; }
            }
            history.Clear();
            Ui(() => form.HideDot());
            if (cursorHidden) RestoreSystemCursor();
        }
    }

    public static void Run() {
        SetProcessDPIAware();
        RestoreSystemCursor(); // in case a previous run was killed while the cursor was hidden
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) dpiScale = g.DpiX / 96f;

        var ready = new ManualResetEvent(false);
        var ui = new Thread(() => {
            form = new LaserForm();
            var h = form.Handle; // create the window without showing it
            form.Render((int)Math.Round(laserSize * dpiScale), laserColor);
            ready.Set();
            Application.Run();
        });
        ui.SetApartmentState(ApartmentState.STA);
        ui.IsBackground = true;
        ui.Start();
        ready.WaitOne();
        Console.Out.WriteLine("ready");
        Console.Out.Flush();

        try { Loop(); }
        finally {
            if (cursorHidden) RestoreSystemCursor();
            mouse_event(LEFTUP, 0, 0, 0, UIntPtr.Zero);
        }
    }

    static void Loop() {
        double carryX = 0, carryY = 0;
        var inv = CultureInfo.InvariantCulture;
        string line;
        while ((line = Console.In.ReadLine()) != null) {
            var p = line.Trim().Split(' ');
            if (p.Length == 0 || p[0].Length == 0) continue;
            try {
                switch (p[0]) {
                    case "m": {
                        if (!laserOn) { carryX = carryY = 0; break; }
                        double dx = double.Parse(p[1], inv) + carryX;
                        double dy = double.Parse(p[2], inv) + carryY;
                        int ix = (int)Math.Truncate(dx), iy = (int)Math.Truncate(dy);
                        carryX = dx - ix; carryY = dy - iy;
                        if (ix == 0 && iy == 0) break;
                        POINT pt; GetCursorPos(out pt);
                        long now = Environment.TickCount;
                        history.Add(new long[] { now, pt.X, pt.Y });
                        while (history.Count > 0 && history[0][0] < now - 1000) history.RemoveAt(0);
                        SetCursorPos(pt.X + ix, pt.Y + iy);
                        FollowCursor(false);
                        break;
                    }
                    case "c":
                        mouse_event(LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
                        mouse_event(LEFTUP, 0, 0, 0, UIntPtr.Zero);
                        break;
                    case "d": mouse_event(LEFTDOWN, 0, 0, 0, UIntPtr.Zero); break;
                    case "u": mouse_event(LEFTUP, 0, 0, 0, UIntPtr.Zero); break;
                    case "k": {
                        int vk = int.Parse(p[1], inv);
                        for (int i = 2; i < p.Length; i++) Key(int.Parse(p[i], inv), false);
                        Key(vk, false);
                        Key(vk, true);
                        for (int i = p.Length - 1; i >= 2; i--) Key(int.Parse(p[i], inv), true);
                        break;
                    }
                    case "L": SetLaser(p[1] == "1"); break;
                    case "S": {
                        laserSize = Math.Max(12, Math.Min(160, int.Parse(p[1], inv)));
                        int rgb = int.Parse(p[2], NumberStyles.HexNumber, inv);
                        laserColor = Color.FromArgb(255, (rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255);
                        bool newHide = p.Length < 4 || p[3] == "1";
                        if (laserOn && cursorHidden && !newHide) RestoreSystemCursor();
                        if (laserOn && !cursorHidden && newHide) HideSystemCursor();
                        hideCursor = newHide;
                        centerMode = p.Length >= 5 && p[4] == "1";
                        RenderLaser();
                        FollowCursor(true);
                        break;
                    }
                    case "p": {
                        POINT pt; GetCursorPos(out pt);
                        Console.Out.WriteLine("pos " + pt.X + " " + pt.Y + " laser " + (laserOn ? 1 : 0) + " hidden " + (cursorHidden ? 1 : 0));
                        Console.Out.Flush();
                        break;
                    }
                    case "q": return;
                }
            } catch (Exception ex) {
                Console.Error.WriteLine("bad command: " + line + " (" + ex.Message + ")");
            }
        }
    }
}
'@

Add-Type -TypeDefinition $src -Language CSharp -ReferencedAssemblies System.Windows.Forms, System.Drawing
[IPhonePointer]::Run()

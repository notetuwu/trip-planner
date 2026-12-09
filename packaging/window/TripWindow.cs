// The Windows app's own window: the planner's page in WebView2 (the web engine that comes with Windows), with none of
// a browser around it. Built by scripts/window-host.mjs with the C# compiler that is part of Windows (C# 5), and started
// by the app (server/window-host.ts) as: "Trip Planner Window.exe" <url> <profile folder>
// Exit code 2: the window couldn't be made (no WebView2), so the app opens a browser window instead.
//
// The window has no Windows title bar. In its place is a thin bar of its own, in the page's colours (the page tells
// them, and tells again when the theme changes): the app's icon and the trip's name on the left, and minimise,
// maximise and close on the right, drawn with Windows' own symbols. The bar is this window's, not the page's, so it
// is there while the page loads and while a dialog covers the page. Windows is told which part is what (title,
// buttons, the edge to resize by), so dragging, snapping to the screen's sides, a double click to maximise, the menu
// on a right click and Windows 11's layouts over the maximise button all work as on any other window.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        Uri url;
        if (args.Length < 2 || !Uri.TryCreate(args[0], UriKind.Absolute, out url) || (url.Scheme != "http" && url.Scheme != "https")) return 1;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try { Application.Run(new TripWindow(url, args[1])); }
        catch (Exception e) { Console.Error.WriteLine(e); return 2; }
        return Environment.ExitCode;
    }
}

class TripWindow : Form
{
    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    [DllImport("user32.dll")]
    static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")]
    static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")]
    static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")]
    static extern bool TrackMouseEvent(ref TRACKMOUSEEVENT track);
    [StructLayout(LayoutKind.Sequential)]
    struct TRACKMOUSEEVENT { public int size; public int flags; public IntPtr window; public int hoverTime; }

    const int WM_NCCALCSIZE = 0x0083, WM_NCHITTEST = 0x0084, WM_NCACTIVATE = 0x0086, WM_NCMOUSEMOVE = 0x00A0, WM_NCLBUTTONDOWN = 0x00A1,
        WM_NCLBUTTONUP = 0x00A2, WM_NCLBUTTONDBLCLK = 0x00A3, WM_NCMOUSELEAVE = 0x02A2, WM_DPICHANGED = 0x02E0;
    const int HTCLIENT = 1, HTCAPTION = 2, HTMINBUTTON = 8, HTMAXBUTTON = 9, HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14, HTCLOSE = 20;
    /// The bar's height, a button's width, and the strip along the top edge that resizes: at 100% scaling.
    const int BAR = 32, BUTTON = 46, EDGE = 4;

    readonly Uri home;
    readonly string profile, boundsFile;
    readonly WebView2 web = new WebView2();
    readonly bool dark = SystemIsDark();
    bool leaving, left;
    // The bar: its colours (the page's background, text and quiet text, and its line colour for the window's border),
    // whether this is the window in front, and the button under the pointer and the one being pressed.
    Color barBack, barInk, barMuted;
    bool inFront = true;
    int hot, pressed;
    float scale = 1f;
    Font titleFont, symbolFont;
    Icon smallIcon;

    public TripWindow(Uri url, string profileFolder)
    {
        home = url;
        profile = profileFolder;
        boundsFile = Path.Combine(profile, "window.txt");
        Text = "Trip Planner";
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }
        // The page's own colours (web/src/styles/base.css), until the page tells them.
        barBack = dark ? Color.FromArgb(0x12, 0x12, 0x12) : Color.FromArgb(0xf4, 0xf4, 0xf2);
        barInk = dark ? Color.FromArgb(0xec, 0xec, 0xea) : Color.FromArgb(0x1c, 0x1b, 0x1a);
        barMuted = dark ? Color.FromArgb(0xa0, 0x9d, 0x98) : Color.FromArgb(0x6b, 0x68, 0x64);
        BackColor = barBack;
        web.DefaultBackgroundColor = BackColor; // no white flash before the page is there
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        Controls.Add(web);
        PlaceWindow();
        Load += delegate { Start(); };
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try { scale = GetDpiForWindow(Handle) / 96f; } catch (Exception) { using (Graphics g = CreateGraphics()) scale = g.DpiX / 96f; }
        MinimumSize = new Size(S(520), S(380));
        MakeFonts();
        TellWindows();
        LayOut();
    }

    int S(int px) { return (int)Math.Round(px * scale); }
    bool Zoomed { get { return IsHandleCreated && IsZoomed(Handle); } }

    /// The bar's fonts and icon at this screen's scaling. The symbols are Windows' own for these three buttons
    /// (Segoe Fluent Icons on Windows 11, Segoe MDL2 Assets on Windows 10).
    void MakeFonts()
    {
        if (titleFont != null) titleFont.Dispose();
        if (symbolFont != null) symbolFont.Dispose();
        if (smallIcon != null) smallIcon.Dispose();
        titleFont = new Font("Segoe UI", S(12), FontStyle.Regular, GraphicsUnit.Pixel);
        symbolFont = new Font("Segoe Fluent Icons", S(10), FontStyle.Regular, GraphicsUnit.Pixel);
        if (symbolFont.Name != "Segoe Fluent Icons") { symbolFont.Dispose(); symbolFont = new Font("Segoe MDL2 Assets", S(10), FontStyle.Regular, GraphicsUnit.Pixel); }
        try { smallIcon = Icon == null ? null : new Icon(Icon, S(16), S(16)); } catch (Exception) { smallIcon = null; }
    }

    /// Windows draws the window's thin border and its shadow: told whether the window is dark, and (Windows 11) the
    /// border's colour, so the frame is the page's.
    void TellWindows()
    {
        if (!IsHandleCreated) return;
        int isDark = barBack.GetBrightness() < 0.5f ? 1 : 0;
        try { DwmSetWindowAttribute(Handle, 20, ref isDark, sizeof(int)); } catch (Exception) { }
        Color edge = Mix(barBack, barInk, 0.14f);
        int colour = edge.R | (edge.G << 8) | (edge.B << 16);
        try { DwmSetWindowAttribute(Handle, 34, ref colour, sizeof(int)); } catch (Exception) { }
    }

    static Color Mix(Color a, Color b, float t)
    {
        return Color.FromArgb((int)(a.R + (b.R - a.R) * t), (int)(a.G + (b.G - a.G) * t), (int)(a.B + (b.B - a.B) * t));
    }

    static bool SystemIsDark()
    {
        object light = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
        return light is int && (int)light == 0;
    }

    /// Where it was last time (if that's still on a screen), else 1500 x 950 in the middle.
    void PlaceWindow()
    {
        try
        {
            string[] p = File.ReadAllText(boundsFile).Split(',');
            Rectangle r = new Rectangle(Int(p[0]), Int(p[1]), Int(p[2]), Int(p[3]));
            Rectangle seen = Rectangle.Intersect(r, Screen.FromRectangle(r).WorkingArea);
            if (r.Width >= 400 && r.Height >= 300 && seen.Width >= 200 && seen.Height >= 100)
            {
                StartPosition = FormStartPosition.Manual;
                Bounds = r;
                if (p[4] == "1") WindowState = FormWindowState.Maximized;
                return;
            }
        }
        catch (Exception) { } // the first start, or a file cut short
        float dpi;
        using (Graphics g = CreateGraphics()) dpi = g.DpiX / 96f;
        Rectangle area = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(Math.Min((int)(1500 * dpi), area.Width), Math.Min((int)(950 * dpi), area.Height));
        StartPosition = FormStartPosition.CenterScreen;
    }

    static int Int(string s) { return int.Parse(s, CultureInfo.InvariantCulture); }

    void KeepPlace()
    {
        Rectangle r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        try { File.WriteAllText(boundsFile, string.Format(CultureInfo.InvariantCulture, "{0},{1},{2},{3},{4}", r.X, r.Y, r.Width, r.Height, WindowState == FormWindowState.Maximized ? 1 : 0)); }
        catch (Exception) { }
    }

    // ---- The bar ----------------------------------------------------------------------------------------------------

    /// The page under the bar.
    void LayOut()
    {
        int h = S(BAR);
        web.Bounds = new Rectangle(0, h, ClientSize.Width, Math.Max(0, ClientSize.Height - h));
        InvalidateBar();
    }

    void InvalidateBar() { Invalidate(new Rectangle(0, 0, ClientSize.Width, S(BAR))); }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        LayOut();
    }

    protected override void OnTextChanged(EventArgs e)
    {
        base.OnTextChanged(e);
        InvalidateBar();
    }

    /// What of the bar is at a point (in the window's own coordinates), in Windows' words; 0 below the bar.
    int BarPart(Point p)
    {
        int w = ClientSize.Width, button = S(BUTTON);
        if (p.Y < 0 || p.Y >= S(BAR) || p.X < 0 || p.X >= w) return 0;
        // Along the top edge the window is resized (not while maximised: the buttons then reach the screen's edge, so
        // the pointer thrown into the corner closes the window).
        if (!Zoomed && p.Y < S(EDGE)) return p.X < S(EDGE * 2) ? HTTOPLEFT : p.X >= w - S(EDGE * 2) ? HTTOPRIGHT : HTTOP;
        if (p.X >= w - button) return HTCLOSE;
        if (p.X >= w - button * 2) return HTMAXBUTTON;
        if (p.X >= w - button * 3) return HTMINBUTTON;
        return HTCAPTION;
    }

    static bool IsButton(int part) { return part == HTMINBUTTON || part == HTMAXBUTTON || part == HTCLOSE; }

    void SetHot(int part)
    {
        part = IsButton(part) ? part : 0;
        if (part == hot) return;
        hot = part;
        InvalidateBar();
    }

    protected override void WndProc(ref Message m)
    {
        switch (m.Msg)
        {
            // The room Windows keeps for its own title bar is given to the window (the bar is drawn in it). The sides
            // and the bottom keep theirs: the unseen edges the window is resized by. A maximised window reaches past
            // the screen by that edge on every side, so there the top is moved down by it.
            case WM_NCCALCSIZE:
                if (m.WParam == IntPtr.Zero) break;
                int top = Marshal.ReadInt32(m.LParam, 4);
                base.WndProc(ref m);
                Marshal.WriteInt32(m.LParam, 4, top + (Zoomed ? GetSystemMetrics(33) + GetSystemMetrics(92) : 0));
                m.Result = IntPtr.Zero;
                return;
            case WM_NCHITTEST:
                base.WndProc(ref m);
                if ((int)m.Result == HTCLIENT)
                {
                    long at = m.LParam.ToInt64();
                    int part = BarPart(PointToClient(new Point((short)(at & 0xFFFF), (short)((at >> 16) & 0xFFFF))));
                    if (part != 0) m.Result = (IntPtr)part;
                }
                return;
            // The window in front or not: the bar's text is quieter behind. (-1: Windows doesn't draw a title bar of
            // its own over the bar.)
            case WM_NCACTIVATE:
                inFront = m.WParam != IntPtr.Zero;
                InvalidateBar();
                m.LParam = new IntPtr(-1);
                base.WndProc(ref m);
                return;
            // The three buttons are this window's to draw and to press: Windows would draw its old ones otherwise.
            case WM_NCMOUSEMOVE:
                SetHot((int)m.WParam);
                TRACKMOUSEEVENT track = new TRACKMOUSEEVENT { size = Marshal.SizeOf(typeof(TRACKMOUSEEVENT)), flags = 0x12, window = Handle }; // leaving the frame
                TrackMouseEvent(ref track);
                if (IsButton((int)m.WParam)) { m.Result = IntPtr.Zero; return; }
                break;
            case WM_NCMOUSELEAVE:
                pressed = 0;
                SetHot(0);
                InvalidateBar();
                break;
            case WM_NCLBUTTONDOWN:
            case WM_NCLBUTTONDBLCLK:
                if (!IsButton((int)m.WParam)) break;
                pressed = (int)m.WParam;
                InvalidateBar();
                m.Result = IntPtr.Zero;
                return;
            case WM_NCLBUTTONUP:
                if (pressed == 0) break;
                int was = pressed;
                pressed = 0;
                InvalidateBar();
                if ((int)m.WParam == was) Press(was);
                m.Result = IntPtr.Zero;
                return;
            // Moved to a screen with another scaling: Windows says the size to take there.
            case WM_DPICHANGED:
                scale = (m.WParam.ToInt64() & 0xFFFF) / 96f;
                MinimumSize = new Size(S(520), S(380));
                MakeFonts();
                Bounds = Rectangle.FromLTRB(Marshal.ReadInt32(m.LParam, 0), Marshal.ReadInt32(m.LParam, 4), Marshal.ReadInt32(m.LParam, 8), Marshal.ReadInt32(m.LParam, 12));
                LayOut();
                m.Result = IntPtr.Zero;
                return;
        }
        base.WndProc(ref m);
    }

    void Press(int part)
    {
        if (part == HTCLOSE) Close();
        else if (part == HTMINBUTTON) WindowState = FormWindowState.Minimized;
        else WindowState = Zoomed ? FormWindowState.Normal : FormWindowState.Maximized;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics;
        int h = S(BAR), w = ClientSize.Width, button = S(BUTTON);
        using (SolidBrush back = new SolidBrush(barBack)) g.FillRectangle(back, 0, 0, w, Math.Max(h, ClientSize.Height));
        if (titleFont == null) return;
        // The icon and the trip's name ("Japan · Trip Planner"), quieter when the window is behind another.
        int x = S(12);
        if (smallIcon != null)
        {
            int size = S(16);
            try { g.DrawIcon(smallIcon, new Rectangle(x, (h - size) / 2, size, size)); } catch (Exception) { }
            x += size + S(9);
        }
        Rectangle title = new Rectangle(x, 0, Math.Max(0, w - button * 3 - x - S(8)), h);
        TextRenderer.DrawText(g, Text, titleFont, title, inFront ? Mix(barBack, barInk, 0.72f) : Mix(barBack, barMuted, 0.7f), barBack,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
        DrawButton(g, HTMINBUTTON, new Rectangle(w - button * 3, 0, button, h), "");
        DrawButton(g, HTMAXBUTTON, new Rectangle(w - button * 2, 0, button, h), Zoomed ? "" : "");
        DrawButton(g, HTCLOSE, new Rectangle(w - button, 0, button, h), "");
    }

    /// One button, as Windows 11 draws its own: a faint tint under the pointer (red for close, with a white symbol),
    /// fainter while pressed, and a quieter symbol when the window is behind another.
    void DrawButton(Graphics g, int part, Rectangle r, string symbol)
    {
        bool over = hot == part && (pressed == 0 || pressed == part), down = pressed == part && hot == part;
        Color back = barBack, ink = inFront ? Mix(barBack, barInk, 0.9f) : Mix(barBack, barMuted, 0.65f);
        if (over && part == HTCLOSE) { back = down ? Color.FromArgb(0xb3, 0x2a, 0x1e) : Color.FromArgb(0xc4, 0x2b, 0x1c); ink = Color.White; }
        else if (over) { back = Mix(barBack, barInk, down ? 0.06f : 0.10f); ink = Mix(barBack, barInk, down ? 0.75f : 1f); }
        if (over) using (SolidBrush b = new SolidBrush(back)) g.FillRectangle(b, r);
        // (Smoothed in grey, as Windows draws these symbols: smoothing for text would give the thin lines coloured edges.)
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        using (SolidBrush b = new SolidBrush(ink))
        using (StringFormat middle = new StringFormat(StringFormat.GenericTypographic) { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            g.DrawString(symbol, symbolFont, b, new RectangleF(r.X, r.Y, r.Width, r.Height), middle);
    }

    /// The page's colours for the bar, as it sends them: "frame|rgb(18, 18, 18)|rgb(…)|rgb(…)" (background, text, quiet
    /// text). Anything else is left alone.
    void TakeColours(string message)
    {
        if (message == null || !message.StartsWith("frame|", StringComparison.Ordinal)) return;
        string[] parts = message.Split('|');
        if (parts.Length < 4) return;
        Color back, ink, muted;
        if (!Colour(parts[1], out back) || !Colour(parts[2], out ink) || !Colour(parts[3], out muted)) return;
        if (back == barBack && ink == barInk && muted == barMuted) return;
        barBack = back; barInk = ink; barMuted = muted;
        BackColor = back;
        try { web.DefaultBackgroundColor = back; } catch (Exception) { }
        TellWindows();
        Invalidate();
    }

    static bool Colour(string css, out Color colour)
    {
        colour = Color.Empty;
        Match m = Regex.Match(css, @"^\s*rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})");
        if (!m.Success) return false;
        int r = Int(m.Groups[1].Value), g = Int(m.Groups[2].Value), b = Int(m.Groups[3].Value);
        if (r > 255 || g > 255 || b > 255) return false;
        colour = Color.FromArgb(r, g, b);
        return true;
    }

    // ---- The page ---------------------------------------------------------------------------------------------------

    async void Start()
    {
        try
        {
            Directory.CreateDirectory(profile);
            // Without the Edge extras WebView2 still has: the pop-up over selected text (msWebOOUI), the one over PDFs,
            // and SmartScreen checking every address with Microsoft.
            CoreWebView2EnvironmentOptions options = new CoreWebView2EnvironmentOptions("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
            CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, profile, options);
            await web.EnsureCoreWebView2Async(env);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            Environment.ExitCode = 2;
            left = true;
            Close();
            return;
        }
        CoreWebView2 core = web.CoreWebView2;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsSwipeNavigationEnabled = false;
        core.DocumentTitleChanged += delegate { Text = string.IsNullOrEmpty(core.DocumentTitle) || core.DocumentTitle == "about:blank" ? "Trip Planner" : core.DocumentTitle; };
        core.WindowCloseRequested += delegate { Close(); };
        // The page says its colours (web/src/core/window-mode.ts), only ever the planner's own pages.
        core.WebMessageReceived += delegate(object s, CoreWebView2WebMessageReceivedEventArgs e)
        {
            Uri from;
            if (!Uri.TryCreate(e.Source, UriKind.Absolute, out from) || from.Authority != home.Authority) return;
            try { TakeColours(e.TryGetWebMessageAsString()); } catch (Exception) { }
        };
        // Other sites open in the default browser, never in this window or another one like it.
        core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e) { if (OpenOutside(e.Uri)) e.Handled = true; };
        core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) { if (OpenOutside(e.Uri)) e.Cancel = true; };
        core.ProcessFailed += delegate(object s, CoreWebView2ProcessFailedEventArgs e)
        {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) core.Reload();
            else if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) { left = true; Close(); }
        };
        core.Navigate(home.AbsoluteUri);
    }

    /// Opens a web address that isn't the planner's in the default browser; false for the planner's own pages.
    bool OpenOutside(string address)
    {
        Uri u;
        if (!Uri.TryCreate(address, UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https")) return false;
        if (u.Authority == home.Authority) return false;
        try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); } catch (Exception) { }
        return true;
    }

    /// Before closing, the page is left properly: it tells the app it's gone, and the app quits after its last window.
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (!left) KeepPlace();
        if (left || web.CoreWebView2 == null || e.CloseReason == CloseReason.WindowsShutDown) return;
        e.Cancel = true;
        if (leaving) return;
        leaving = true;
        Hide();
        Timer timer = new Timer { Interval = 1500 }; // at the latest
        timer.Tick += delegate { timer.Stop(); left = true; Close(); };
        web.CoreWebView2.NavigationCompleted += delegate { timer.Stop(); timer.Interval = 300; timer.Start(); };
        timer.Start();
        web.CoreWebView2.Navigate("about:blank");
    }
}

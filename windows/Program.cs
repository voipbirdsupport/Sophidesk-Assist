using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using Microsoft.Win32;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        var link = args.Length == 1
            ? Regex.Match(args[0], @"\Asophiassist://join/([A-Za-z0-9_-]{43})/([A-Za-z0-9_-]{43})/?\z")
            : Match.Empty;
        using var config = Registry.CurrentUser.OpenSubKey(@"Software\Sophidesk\Assist");
        var configured = config?.GetValue("Origin") as string;
        if (!link.Success || !Uri.TryCreate(configured, UriKind.Absolute, out var origin) ||
            origin.Scheme != "https" || origin.UserInfo.Length != 0 ||
            origin.PathAndQuery != "/" || origin.Fragment.Length != 0)
        {
            MessageBox.Show("Open a Sophidesk Assist invitation using the installed Windows app.", "SophiAssist");
            return;
        }
        Application.Run(new Session(origin, link.Groups[1].Value, link.Groups[2].Value));
    }
}

sealed class Session : Form
{
    private readonly HttpClient http;
    private readonly Label message = new() { Dock = DockStyle.Top, Height = 78, Padding = new Padding(10) };
    private readonly CheckBox control = new() { Dock = DockStyle.Top, Height = 35, Text = "Allow support agent to use my mouse and keyboard" };
    private readonly Button approve = new() { Dock = DockStyle.Top, Height = 38, Text = "Share all screens", Enabled = false };
    private readonly Button stop = new() { Dock = DockStyle.Bottom, Height = 42, Text = "Cancel" };
    private readonly CancellationTokenSource cancel = new();
    private bool inputAllowed;
    private bool joined;

    public Session(Uri origin, string room, string invitation)
    {
        var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false };
        http = new HttpClient(handler) { BaseAddress = new Uri(origin, "/sessions/" + room + "/"), Timeout = TimeSpan.FromSeconds(4) };
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", invitation);
        Text = "SophiAssist";
        ClientSize = new Size(480, 216);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MinimizeBox = false;
        MaximizeBox = false;
        TopMost = true;
        StartPosition = FormStartPosition.CenterScreen;
        Controls.AddRange([approve, control, message, stop]);
        message.Text = "Checking the support invitation…";
        Shown += async (_, _) => await LoadInvitation();
        approve.Click += async (_, _) => await Share();
        stop.Click += (_, _) => Close();
        FormClosing += (_, _) => cancel.Cancel();
    }

    private async Task LoadInvitation()
    {
        try
        {
            var invitation = await http.GetFromJsonAsync<Invitation>("status", cancel.Token);
            if (string.IsNullOrWhiteSpace(invitation?.Name)) throw new InvalidDataException();
            message.Text = "Support agent: " + invitation.Name + "\r\nSharing shows all monitors. Select mouse and keyboard access only if you want to grant it.";
            approve.Enabled = true;
        }
        catch when (!cancel.IsCancellationRequested) { message.Text = "The invitation is unavailable or expired."; }
        catch (OperationCanceledException) { }
    }

    private async Task Share()
    {
        approve.Enabled = false;
        control.Enabled = false;
        inputAllowed = control.Checked;
        try
        {
            using var reply = await http.PostAsJsonAsync("join", new { control = inputAllowed }, cancel.Token);
            reply.EnsureSuccessStatusCode();
            var authorization = await reply.Content.ReadFromJsonAsync<Authorization>(cancellationToken: cancel.Token);
            if (string.IsNullOrWhiteSpace(authorization?.Token)) throw new InvalidDataException();
            http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", authorization.Token);
            joined = true;
            stop.Text = "Stop sharing";
            Text = "SophiAssist — screen sharing";
            message.Text = inputAllowed
                ? "Your screens are shared. The support agent has mouse and keyboard access."
                : "Your screens are shared. You control your mouse and keyboard.";
            var selected = 0;
            while (!cancel.IsCancellationRequested)
            {
                var bounds = SystemInformation.VirtualScreen;
                var monitors = Screen.AllScreens
                    .OrderByDescending(screen => screen.Primary)
                    .ThenBy(screen => screen.Bounds.X)
                    .ThenBy(screen => screen.Bounds.Y)
                    .Select(screen => screen.Bounds).ToArray();
                var direct = authorization.CapturePerDisplay && monitors.Length is > 0 and <= 16;
                if (selected < 0 || selected >= monitors.Length) selected = 0;
                using var frame = new ByteArrayContent(CaptureScreen(direct ? monitors[selected] : bounds, direct));
                var layout = monitors.Select(screen => new[]
                    {
                        (screen.X - bounds.X) / (double)bounds.Width,
                        (screen.Y - bounds.Y) / (double)bounds.Height,
                        screen.Width / (double)bounds.Width,
                        screen.Height / (double)bounds.Height
                    });
                frame.Headers.TryAddWithoutValidation("X-Assist-Displays", JsonSerializer.Serialize(layout));
                if (direct) frame.Headers.TryAddWithoutValidation("X-Assist-Display", selected.ToString(System.Globalization.CultureInfo.InvariantCulture));
                using var response = await http.PostAsync("frame", frame, cancel.Token);
                response.EnsureSuccessStatusCode();
                var update = await response.Content.ReadFromJsonAsync<FrameReply>(cancellationToken: cancel.Token);
                if (inputAllowed && update?.Events is not null && bounds == SystemInformation.VirtualScreen &&
                    (!direct || update.Display == selected))
                    foreach (var input in update.Events)
                    {
                        if (cancel.IsCancellationRequested || StopTarget(input, bounds)) break;
                        DesktopInput.Apply(input, bounds);
                    }
                if (direct && update is not null) selected = update.Display;
                await Task.Delay(direct ? 330 : 250, cancel.Token);
            }
        }
        catch when (!cancel.IsCancellationRequested) { message.Text = "The session ended or the connection was lost."; }
        catch (OperationCanceledException) { }
        finally
        {
            inputAllowed = false;
            if (joined)
            {
                try { using var response = await http.PostAsync("end", null); }
                catch (HttpRequestException) { }
                catch (OperationCanceledException) { }
            }
            if (!IsDisposed)
            {
                Text = "SophiAssist";
                stop.Text = "Close";
            }
        }
    }

    private bool StopTarget(RemoteInput input, Rectangle bounds) =>
        input.Kind == "click" && Bounds.Contains(DesktopInput.Point(input, bounds));

    private static byte[] CaptureScreen(Rectangle bounds, bool direct)
    {
        using var bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
        using (var canvas = Graphics.FromImage(bitmap))
            canvas.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
        var targetWidth = direct ? 1920d : 1280d;
        var targetHeight = direct ? 1200d : 800d;
        var limit = direct ? 768000 : 384000;
        var factor = Math.Min(1d, Math.Min(targetWidth / bounds.Width, targetHeight / bounds.Height));
        var jpeg = ImageCodecInfo.GetImageEncoders().Single(codec => codec.FormatID == ImageFormat.Jpeg.Guid);
        while (factor > 0.05)
        {
            using var scaled = new Bitmap(Math.Max(1, (int)(bounds.Width * factor)), Math.Max(1, (int)(bounds.Height * factor)), PixelFormat.Format24bppRgb);
            using (var canvas = Graphics.FromImage(scaled))
            {
                canvas.InterpolationMode = InterpolationMode.HighQualityBicubic;
                canvas.DrawImage(bitmap, new Rectangle(Point.Empty, scaled.Size), new Rectangle(Point.Empty, bitmap.Size), GraphicsUnit.Pixel);
            }
            foreach (var quality in direct ? new long[] { 88, 76, 64 } : new long[] { 48 })
            {
                var bytes = Encode(scaled, jpeg, quality);
                if (bytes.Length <= limit) return bytes;
            }
            factor *= 0.75;
        }
        throw new InvalidDataException("Could not encode the shared screen.");
    }

    private static byte[] Encode(Bitmap bitmap, ImageCodecInfo jpeg, long quality)
    {
        using var data = new MemoryStream();
        using var options = new EncoderParameters(1);
        options.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        bitmap.Save(data, jpeg, options);
        return data.ToArray();
    }
}

sealed record Invitation(string Name);
sealed record Authorization(string Token, bool CapturePerDisplay);
sealed record FrameReply(RemoteInput[] Events, int Display);
sealed record RemoteInput(string Kind, double X, double Y, int Button, string? Code, bool Shift);

static class DesktopInput
{
    internal static Point Point(RemoteInput input, Rectangle bounds) =>
        new(bounds.X + (int)Math.Round(input.X * (bounds.Width - 1)),
            bounds.Y + (int)Math.Round(input.Y * (bounds.Height - 1)));

    internal static void Apply(RemoteInput input, Rectangle bounds)
    {
        if (input.Kind == "click" && input.X is >= 0 and <= 1 && input.Y is >= 0 and <= 1 && input.Button is 0 or 2)
        {
            var point = Point(input, bounds);
            if (!SetCursorPos(point.X, point.Y)) return;
            uint down = input.Button == 0 ? 0x0002u : 0x0008u;
            Send([Mouse(down), Mouse(down << 1)]);
        }
        if (input.Kind == "key" && Key(input.Code) is ushort key && key != 0)
            Send(input.Shift ? [Keyboard(16, false), Keyboard(key, false), Keyboard(key, true), Keyboard(16, true)]
                : [Keyboard(key, false), Keyboard(key, true)]);
    }

    private static ushort Key(string? code)
    {
        if (code is { Length: 4 } && code.StartsWith("Key") && code[3] is >= 'A' and <= 'Z') return code[3];
        if (code is { Length: 6 } && code.StartsWith("Digit") && code[5] is >= '0' and <= '9') return code[5];
        return code switch
        {
            "Backspace" => 8, "Enter" => 13, "Escape" => 27, "Space" => 32,
            "PageUp" => 33, "PageDown" => 34, "End" => 35, "Home" => 36,
            "ArrowLeft" => 37, "ArrowUp" => 38, "ArrowRight" => 39, "ArrowDown" => 40, "Delete" => 46,
            _ => 0
        };
    }

    private static Input Mouse(uint flags) => new() { Data = new Union { Mouse = new MouseInput { Flags = flags } } };
    private static Input Keyboard(ushort key, bool up) => new() { Type = 1, Data = new Union
        { Keyboard = new KeyboardInput { Key = key, Flags = (up ? 2u : 0u) | (key is >= 33 and <= 46 ? 1u : 0u) } } };
    private static void Send(Input[] inputs) => SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>());

    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern uint SendInput(uint count, Input[] inputs, int size);
    [StructLayout(LayoutKind.Sequential)] private struct Input { public uint Type; public Union Data; }
    [StructLayout(LayoutKind.Explicit)] private struct Union
    {
        [FieldOffset(0)] public MouseInput Mouse;
        [FieldOffset(0)] public KeyboardInput Keyboard;
    }
    [StructLayout(LayoutKind.Sequential)] private struct MouseInput { public int X, Y; public uint Data, Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] private struct KeyboardInput { public ushort Key, Scan; public uint Flags, Time; public UIntPtr Extra; }
}

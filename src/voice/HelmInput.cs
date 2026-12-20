// Helm's mouse-button listener, so a mouse button can be the talk key while the game
// has focus. It only reports presses of the middle and side buttons; it never blocks,
// changes or sends any input, and it ignores movement and the left/right buttons.
// Prints one line per press: m3 (middle), m4 (back), m5 (forward). Exits when stdin closes.
using System;
using System.Runtime.InteropServices;
using System.Threading;

static class HelmInput
{
    delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int x; public int y; }
    [StructLayout(LayoutKind.Sequential)]
    struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }

    [DllImport("user32.dll", SetLastError = true)]
    static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr mod, uint thread);
    [DllImport("user32.dll")]
    static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")]
    static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetModuleHandle(string name);

    const int WH_MOUSE_LL = 14;
    const int WM_MBUTTONDOWN = 0x0207;
    const int WM_XBUTTONDOWN = 0x020B;

    static IntPtr hook = IntPtr.Zero;
    static HookProc proc = OnMouse; // kept alive for the lifetime of the hook

    static IntPtr OnMouse(int code, IntPtr wParam, IntPtr lParam)
    {
        if (code >= 0)
        {
            int msg = wParam.ToInt32();
            if (msg == WM_MBUTTONDOWN) Say("m3");
            else if (msg == WM_XBUTTONDOWN)
            {
                var info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                uint which = info.mouseData >> 16;
                if (which == 1) Say("m4"); else if (which == 2) Say("m5");
            }
        }
        return CallNextHookEx(hook, code, wParam, lParam); // always pass the press on untouched
    }

    static void Say(string s)
    {
        // Written off the hook thread so the mouse is never held up.
        ThreadPool.QueueUserWorkItem(delegate { lock (proc) { Console.Out.WriteLine(s); Console.Out.Flush(); } });
    }

    static int Main()
    {
        var watch = new Thread(delegate ()
        {
            try { while (Console.In.ReadLine() != null) { } } catch (Exception) { }
            if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
            Environment.Exit(0);
        });
        watch.IsBackground = true;
        watch.Start();

        hook = SetWindowsHookEx(WH_MOUSE_LL, proc, GetModuleHandle(null), 0);
        if (hook == IntPtr.Zero) { Console.Out.WriteLine("error " + Marshal.GetLastWin32Error()); return 2; }
        Say("started");
        MSG m;
        while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
        return 0;
    }
}

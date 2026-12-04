using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace Linka.Lab
{
    internal static class Screen
    {
        [StructLayout(LayoutKind.Sequential)] private struct Pt { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] private struct Rc { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] private struct Info { public int Size; public Rc Monitor, Work; public uint Flags; }

        [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(Pt point, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetMonitorInfo(IntPtr monitor, ref Info info);

        private static Rc Read()
        {
            var info = new Info { Size = Marshal.SizeOf(typeof(Info)) };
            if (!GetMonitorInfo(MonitorFromPoint(new Pt(), 1), ref info))
                throw new InvalidOperationException("Primary monitor unavailable.");
            return info.Monitor;
        }

        public static Dictionary<string, object> Primary()
        {
            var r = Read();
            return new Dictionary<string, object>
            {
                { "left", r.Left }, { "top", r.Top }, { "width", r.Right - r.Left }, { "height", r.Bottom - r.Top }
            };
        }

        public static double PrimaryArea()
        {
            var r = Read();
            return (double)(r.Right - r.Left) * (r.Bottom - r.Top);
        }
    }
}

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace Linka.Lab
{
    // Mouse input through SendInput in physical pixels (the process is per-monitor DPI aware).
    internal static class Input
    {
        private const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
        private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010;
        private const uint MOUSEEVENTF_WHEEL = 0x0800;
        private const int WHEEL_DELTA = 120;
        private static readonly object Sync = new object();

        [StructLayout(LayoutKind.Sequential)]
        private struct MouseInput { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Sequential)]
        // INPUT on x64: 4-byte type, 4 bytes alignment, 32-byte MOUSEINPUT = 40 bytes (the largest union member).
        private struct InputUnion { public uint type; public MouseInput mi; }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint count, InputUnion[] inputs, int size);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetCursorPos(int x, int y);

        public static void Click(int x, int y, string button, int count)
        {
            if (count < 1 || count > 2) throw new ArgumentOutOfRangeException(nameof(count));
            uint down, up;
            if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
            else if (button == "left") { down = MOUSEEVENTF_LEFTDOWN; up = MOUSEEVENTF_LEFTUP; }
            else throw new ArgumentException("button");
            lock (Sync)
            {
                Move(x, y);
                for (int i = 0; i < count; i++)
                {
                    Send(new List<uint> { down, up });
                    if (i + 1 < count) Thread.Sleep(60);
                }
            }
        }

        // Press without releasing (hold a record button), and release later at the same place.
        public static void Down(int x, int y)
        {
            lock (Sync)
            {
                Move(x, y);
                Send(new List<uint> { MOUSEEVENTF_LEFTDOWN });
            }
        }

        public static void Up(int x, int y)
        {
            lock (Sync)
            {
                Move(x, y);
                Send(new List<uint> { MOUSEEVENTF_LEFTUP });
            }
        }

        // Press at one point, travel in small steps (apps start a drag only after movement), release.
        public static void Drag(int fromX, int fromY, int toX, int toY)
        {
            lock (Sync)
            {
                Move(fromX, fromY);
                Send(new List<uint> { MOUSEEVENTF_LEFTDOWN });
                Thread.Sleep(120);
                const int steps = 16;
                for (int i = 1; i <= steps; i++)
                {
                    SetCursorPos(fromX + (toX - fromX) * i / steps, fromY + (toY - fromY) * i / steps);
                    Thread.Sleep(20);
                }
                Thread.Sleep(120);
                Send(new List<uint> { MOUSEEVENTF_LEFTUP });
            }
        }

        public static void Scroll(int x, int y, int notches)
        {
            if (notches == 0 || Math.Abs(notches) > 20) throw new ArgumentOutOfRangeException(nameof(notches));
            lock (Sync)
            {
                Move(x, y);
                var input = new InputUnion { type = 0 };
                input.mi.dwFlags = MOUSEEVENTF_WHEEL;
                input.mi.mouseData = unchecked((uint)(notches * WHEEL_DELTA));
                if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(InputUnion))) != 1)
                    throw new InvalidOperationException("SendInput");
            }
        }

        private static void Move(int x, int y)
        {
            if (!SetCursorPos(x, y)) throw new InvalidOperationException("SetCursorPos");
            Thread.Sleep(15);
        }

        private static void Send(List<uint> flags)
        {
            var inputs = new InputUnion[flags.Count];
            for (int i = 0; i < flags.Count; i++)
            {
                inputs[i].type = 0;
                inputs[i].mi.dwFlags = flags[i];
            }
            if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(InputUnion))) != inputs.Length)
                throw new InvalidOperationException("SendInput");
        }
    }
}

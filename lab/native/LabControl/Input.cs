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

        private const uint KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;

        [StructLayout(LayoutKind.Sequential)]
        private struct KeybdInput { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }

        // INPUT with KEYBDINPUT; the union is padded to MOUSEINPUT's 32 bytes.
        [StructLayout(LayoutKind.Explicit, Size = 40)]
        private struct KeyInput { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KeybdInput ki; }

        [DllImport("user32.dll", SetLastError = true, EntryPoint = "SendInput")]
        private static extern uint SendKeys(uint count, KeyInput[] inputs, int size);

        private static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort>
        {
            { "backspace", 0x08 }, { "tab", 0x09 }, { "enter", 0x0D }, { "escape", 0x1B },
            { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 }, { "delete", 0x2E }
        };

        // Text goes as Unicode characters into whatever has the focus: no layout switching needed.
        public static void Type(string text)
        {
            if (string.IsNullOrEmpty(text) || text.Length > 200) throw new ArgumentException("text");
            var inputs = new List<KeyInput>();
            foreach (var ch in text)
            {
                inputs.Add(new KeyInput { type = 1, ki = new KeybdInput { wScan = ch, dwFlags = KEYEVENTF_UNICODE } });
                inputs.Add(new KeyInput { type = 1, ki = new KeybdInput { wScan = ch, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } });
            }
            lock (Sync) SendAll(inputs.ToArray());
        }

        public static void Key(string name)
        {
            if (name == null || !Keys.TryGetValue(name, out var vk)) throw new ArgumentException("key");
            lock (Sync)
                SendAll(new[]
                {
                    new KeyInput { type = 1, ki = new KeybdInput { wVk = vk } },
                    new KeyInput { type = 1, ki = new KeybdInput { wVk = vk, dwFlags = KEYEVENTF_KEYUP } }
                });
        }

        private static void SendAll(KeyInput[] inputs)
        {
            if (SendKeys((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(KeyInput))) != inputs.Length)
                throw new InvalidOperationException("SendInput");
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

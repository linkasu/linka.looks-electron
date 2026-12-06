using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Linka.Lab
{
    // JSON-lines over stdin/stdout. Each request {"id":n,"type":"..."} gets one reply with the same
    // id. Requests run in parallel, so a slow UI Automation query never delays gaze polling.
    internal static class Program
    {
        private static readonly object WriteLock = new object();
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        private static int Main()
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            using (var mutex = new Mutex(false, @"Local\LINKa.Lab.Control"))
            {
                bool owns;
                try { owns = mutex.WaitOne(0); }
                catch (AbandonedMutexException) { owns = true; }
                if (!owns)
                {
                    Write(new Dictionary<string, object> { { "id", 0 }, { "error", "ALREADY_RUNNING" } });
                    return 3;
                }
                try
                {
                    using (var gaze = new GazeSource())
                    {
                        string line;
                        while ((line = Console.In.ReadLine()) != null)
                        {
                            if (line.Length > 8192) continue;
                            Dictionary<string, object> request;
                            try { request = Json.Deserialize<Dictionary<string, object>>(line); }
                            catch (Exception) { continue; }
                            if (request == null || !request.ContainsKey("id")) continue;
                            if (Str(request, "type") == "shutdown") break;
                            Task.Run(() => Handle(request, gaze));
                        }
                    }
                }
                finally { mutex.ReleaseMutex(); }
            }
            return 0;
        }

        private static void Handle(Dictionary<string, object> request, GazeSource gaze)
        {
            var reply = new Dictionary<string, object> { { "id", request["id"] } };
            try
            {
                switch (Str(request, "type"))
                {
                    case "hello":
                        reply["version"] = 1;
                        reply["monitor"] = Screen.Primary();
                        break;
                    case "gaze":
                        reply["status"] = gaze.Status;
                        reply["sample"] = gaze.Latest();
                        break;
                    case "samples":
                        reply["status"] = gaze.Status;
                        gaze.Samples(Num(request, "after"), Num(request, "headAfter"), reply);
                        break;
                    case "near":
                        reply["elements"] = Uia.Near(Num(request, "x"), Num(request, "y"),
                            Num(request, "radius"), (int)Num(request, "excludePid"));
                        break;
                    case "click":
                        Input.Click((int)Num(request, "x"), (int)Num(request, "y"),
                            Str(request, "button") ?? "left", (int)Num(request, "count", 1));
                        reply["ok"] = true;
                        break;
                    case "focus":
                        reply["focus"] = Focus.Current((int)Num(request, "excludePid"));
                        break;
                    case "type":
                        Input.Type(Str(request, "text"));
                        reply["ok"] = true;
                        break;
                    case "key":
                        Input.Key(Str(request, "name"));
                        reply["ok"] = true;
                        break;
                    case "down":
                        Input.Down((int)Num(request, "x"), (int)Num(request, "y"));
                        reply["ok"] = true;
                        break;
                    case "up":
                        Input.Up((int)Num(request, "x"), (int)Num(request, "y"));
                        reply["ok"] = true;
                        break;
                    case "drag":
                        Input.Drag((int)Num(request, "x"), (int)Num(request, "y"),
                            (int)Num(request, "toX"), (int)Num(request, "toY"));
                        reply["ok"] = true;
                        break;
                    case "scroll":
                        Input.Scroll((int)Num(request, "x"), (int)Num(request, "y"), (int)Num(request, "notches"));
                        reply["ok"] = true;
                        break;
                    default:
                        reply["error"] = "UNKNOWN_REQUEST";
                        break;
                }
            }
            catch (Exception error)
            {
                reply["error"] = error.GetType().Name;
            }
            Write(reply);
        }

        private static void Write(Dictionary<string, object> reply)
        {
            var text = Json.Serialize(reply);
            lock (WriteLock)
            {
                Console.Out.Write(text);
                Console.Out.Write('\n');
                Console.Out.Flush();
            }
        }

        private static string Str(Dictionary<string, object> map, string key) =>
            map.TryGetValue(key, out var value) ? value as string : null;

        private static double Num(Dictionary<string, object> map, string key, double fallback = 0)
        {
            if (!map.TryGetValue(key, out var value) || value == null) return fallback;
            try
            {
                var number = Convert.ToDouble(value, System.Globalization.CultureInfo.InvariantCulture);
                return double.IsNaN(number) || double.IsInfinity(number) ? fallback : number;
            }
            catch (Exception) { return fallback; }
        }
    }
}

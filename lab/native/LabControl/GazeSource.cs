using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using Tobii.Interaction;
using Tobii.Interaction.Framework;

namespace Linka.Lab
{
    // Gaze points from Tobii in physical pixels of the primary monitor, plus the head pose when the
    // tracker gives it. Reconnects when the stream goes silent, like the product backend, but under
    // the lab's own process and mutex.
    //
    // The last 2 s of samples are kept in a ring buffer, so a session polling every 16 ms gets every
    // sample of a 90 Hz tracker (request "samples"), and a session that stalled learns how many it
    // missed. "gaze" still returns only the latest point.
    internal sealed class GazeSource : IDisposable
    {
        private const double BufferMs = 2000;
        /** Hard cap whatever the tracker rate, so a misbehaving stream cannot grow memory. */
        private const int BufferCap = 2000;

        private struct GazeSample
        {
            public long Sequence;
            public double X, Y, DeviceMs;
            public long ReceivedAt;
        }

        private struct HeadSample
        {
            public long Sequence;
            public double? X, Y, Z, Pitch, Yaw, Roll;
            public double DeviceMs;
            public long ReceivedAt;
        }

        private readonly Queue<GazeSample> _gaze = new Queue<GazeSample>();
        private readonly Queue<HeadSample> _head = new Queue<HeadSample>();
        private long _headSequence;
        private bool _hasHead;
        private readonly object _sync = new object();
        private readonly Timer _timer;
        private Host _host;
        private double _x, _y;
        private long _receivedAt, _sequence;
        private long _startedAt = Stopwatch.GetTimestamp();
        private bool _has;
        private string _error;

        public GazeSource() { _timer = new Timer(Reconnect, null, 0, 10000); }

        public string Status
        {
            get
            {
                lock (_sync)
                {
                    if (_error != null) return "unavailable";
                    if (!_has) return "connecting";
                    return AgeMs() > 300 ? "stale" : "tracking";
                }
            }
        }

        public Dictionary<string, object> Latest()
        {
            lock (_sync)
            {
                if (!_has) return null;
                return new Dictionary<string, object>
                {
                    { "x", _x }, { "y", _y }, { "sequence", _sequence }, { "ageMs", AgeMs() }
                };
            }
        }

        /// <summary>
        /// Samples newer than the given sequence numbers, oldest first, as compact arrays:
        /// gaze [sequence, x, y, deviceMs, ageMs]; head [sequence, x, y, z, pitch, yaw, roll,
        /// deviceMs, ageMs] (millimetres and degrees, null where the tracker gives no value).
        /// "dropped" counts samples after the given number that already left the buffer.
        /// </summary>
        public void Samples(double after, double headAfter, Dictionary<string, object> reply)
        {
            lock (_sync)
            {
                var now = Stopwatch.GetTimestamp();
                Trim(now);
                var gaze = new List<object>();
                foreach (var s in _gaze)
                    if (s.Sequence > after)
                        gaze.Add(new object[] { s.Sequence, s.X, s.Y, s.DeviceMs, Ms(now - s.ReceivedAt) });
                reply["gaze"] = gaze;
                // The newest numbers: a client asking for more than these talks to a restarted helper.
                reply["last"] = _sequence;
                reply["headLast"] = _headSequence;
                reply["dropped"] = Dropped(after, _gaze.Count > 0 ? _gaze.Peek().Sequence : _sequence + 1);
                reply["head"] = _hasHead;
                if (!_hasHead) return;
                var head = new List<object>();
                foreach (var s in _head)
                    if (s.Sequence > headAfter)
                        head.Add(new object[]
                        {
                            s.Sequence, s.X, s.Y, s.Z, s.Pitch, s.Yaw, s.Roll, s.DeviceMs, Ms(now - s.ReceivedAt)
                        });
                reply["headSamples"] = head;
                reply["headDropped"] =
                    Dropped(headAfter, _head.Count > 0 ? _head.Peek().Sequence : _headSequence + 1);
            }
        }

        /// <summary>The first request (after ≤ 0) starts from what is in the buffer: nothing missed.</summary>
        private static long Dropped(double after, long firstKept) =>
            after <= 0 ? 0 : Math.Max(0, firstKept - 1 - (long)after);

        private void Trim(long now)
        {
            var limit = (long)(BufferMs * Stopwatch.Frequency / 1000.0);
            while (_gaze.Count > BufferCap || (_gaze.Count > 0 && now - _gaze.Peek().ReceivedAt > limit))
                _gaze.Dequeue();
            while (_head.Count > BufferCap || (_head.Count > 0 && now - _head.Peek().ReceivedAt > limit))
                _head.Dequeue();
        }

        private static double Ms(long ticks) => Math.Round(ticks * 1000.0 / Stopwatch.Frequency, 1);

        private double AgeMs() => (Stopwatch.GetTimestamp() - _receivedAt) * 1000.0 / Stopwatch.Frequency;

        private void Reconnect(object state)
        {
            lock (_sync)
            {
                var silentFor = _has ? AgeMs()
                    : (Stopwatch.GetTimestamp() - _startedAt) * 1000.0 / Stopwatch.Frequency;
                if (_host != null && silentFor < 10000) return;
                _startedAt = Stopwatch.GetTimestamp();
                _error = null;
            }
            try
            {
                _host?.Dispose();
                var host = new Host();
                host.EnableConnection();
                var stream = host.Streams.CreateGazePointDataStream(GazePointDataMode.Unfiltered);
                stream.Next += (sender, sample) =>
                {
                    var x = sample.Data.X;
                    var y = sample.Data.Y;
                    if (double.IsNaN(x) || double.IsNaN(y) || double.IsInfinity(x) || double.IsInfinity(y)) return;
                    lock (_sync)
                    {
                        _x = x;
                        _y = y;
                        _receivedAt = Stopwatch.GetTimestamp();
                        _sequence++;
                        _has = true;
                        _gaze.Enqueue(new GazeSample
                        {
                            Sequence = _sequence, X = x, Y = y, DeviceMs = sample.Data.Timestamp,
                            ReceivedAt = _receivedAt
                        });
                        Trim(_receivedAt);
                    }
                };
                // Head pose: not every tracker gives it; gaze works the same without it.
                try
                {
                    var headStream = host.Streams.CreateHeadPoseStream();
                    headStream.Next += (sender, sample) =>
                    {
                        var data = sample.Data;
                        var rotation = data.HasRotation;
                        var anyRotation = rotation.HasRotationX || rotation.HasRotationY || rotation.HasRotationZ;
                        if (!data.HasHeadPosition && !anyRotation) return;
                        var position = data.HeadPosition;
                        var angles = data.HeadRotation;
                        var head = new HeadSample
                        {
                            X = data.HasHeadPosition ? Finite(position.X) : null,
                            Y = data.HasHeadPosition ? Finite(position.Y) : null,
                            Z = data.HasHeadPosition ? Finite(position.Z) : null,
                            Pitch = rotation.HasRotationX ? Degrees(angles.X) : null,
                            Yaw = rotation.HasRotationY ? Degrees(angles.Y) : null,
                            Roll = rotation.HasRotationZ ? Degrees(angles.Z) : null,
                            DeviceMs = data.Timestamp
                        };
                        lock (_sync)
                        {
                            head.Sequence = ++_headSequence;
                            head.ReceivedAt = Stopwatch.GetTimestamp();
                            _head.Enqueue(head);
                            _hasHead = true;
                            Trim(head.ReceivedAt);
                        }
                    };
                }
                catch (Exception)
                {
                    /* No head pose on this tracker or runtime: gaze only. */
                }
                _host = host;
            }
            catch (Exception)
            {
                lock (_sync) { _error = "SDK_UNAVAILABLE"; _has = false; }
            }
        }

        private static double? Finite(double value) =>
            double.IsNaN(value) || double.IsInfinity(value) ? (double?)null : Math.Round(value, 1);

        /// <summary>Tobii gives head rotation in radians.</summary>
        private static double? Degrees(double radians) =>
            double.IsNaN(radians) || double.IsInfinity(radians) ? (double?)null : Math.Round(radians * 180 / Math.PI, 2);

        public void Dispose()
        {
            _timer.Dispose();
            try { _host?.Dispose(); } catch (Exception) { /* Exiting anyway. */ }
        }
    }
}

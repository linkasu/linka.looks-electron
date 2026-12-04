using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using Tobii.Interaction;
using Tobii.Interaction.Framework;

namespace Linka.Lab
{
    // Latest gaze point from Tobii in physical pixels of the primary monitor. Reconnects when the
    // stream goes silent, like the product backend, but under the lab's own process and mutex.
    internal sealed class GazeSource : IDisposable
    {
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
                    }
                };
                _host = host;
            }
            catch (Exception)
            {
                lock (_sync) { _error = "SDK_UNAVAILABLE"; _has = false; }
            }
        }

        public void Dispose()
        {
            _timer.Dispose();
            try { _host?.Dispose(); } catch (Exception) { /* Exiting anyway. */ }
        }
    }
}

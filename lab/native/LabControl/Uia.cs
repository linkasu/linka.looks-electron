using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Windows;
using System.Windows.Automation;

namespace Linka.Lab
{
    // "What Windows knows is clickable" around the gaze, the way screen readers like NVDA see it.
    // Samples a few points in a circle, climbs to the nearest actionable ancestor, removes duplicates.
    internal static class Uia
    {
        private static readonly ConcurrentDictionary<int, string> ProcessNames = new ConcurrentDictionary<int, string>();
        private const int MaxDepth = 6;

        public static List<Dictionary<string, object>> Near(double x, double y, double radius, int excludePid)
        {
            var result = new List<Dictionary<string, object>>();
            var seen = new HashSet<string>();
            var points = new List<Point> { new Point(x, y) };
            for (int i = 0; i < 8; i++)
            {
                var angle = i * Math.PI / 4;
                points.Add(new Point(x + radius * Math.Cos(angle), y + radius * Math.Sin(angle)));
            }
            var screen = Screen.PrimaryArea();
            foreach (var point in points)
            {
                AutomationElement element;
                try { element = AutomationElement.FromPoint(point); }
                catch (Exception) { continue; }
                var actionable = Climb(element);
                if (actionable == null) continue;
                try
                {
                    var current = actionable.Current;
                    if (current.ProcessId == excludePid || current.IsOffscreen || !current.IsEnabled) continue;
                    var rect = current.BoundingRectangle;
                    if (rect.IsEmpty || rect.Width < 2 || rect.Height < 2) continue;
                    // Whole windows and documents are not targets.
                    if (rect.Width * rect.Height > 0.25 * screen) continue;
                    var id = string.Join(".", actionable.GetRuntimeId());
                    if (!seen.Add(id)) continue;
                    result.Add(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "left", rect.Left }, { "top", rect.Top }, { "width", rect.Width }, { "height", rect.Height },
                        { "kind", Kind(current.ControlType) },
                        { "name", Trim(current.Name) },
                        { "automationId", Trim(current.AutomationId) },
                        { "className", Trim(current.ClassName) },
                        { "processName", ProcessName(current.ProcessId) }
                    });
                }
                catch (ElementNotAvailableException) { /* The element went away while we read it. */ }
            }
            return result;
        }

        private static AutomationElement Climb(AutomationElement element)
        {
            var walker = TreeWalker.ControlViewWalker;
            for (int depth = 0; element != null && depth < MaxDepth; depth++)
            {
                try
                {
                    if (IsActionable(element)) return element;
                    element = walker.GetParent(element);
                }
                catch (ElementNotAvailableException) { return null; }
            }
            return null;
        }

        private static bool IsActionable(AutomationElement element)
        {
            var type = element.Current.ControlType;
            if (type == ControlType.Window || type == ControlType.Pane || type == ControlType.Document) return false;
            if (type == ControlType.Button || type == ControlType.SplitButton || type == ControlType.Hyperlink ||
                type == ControlType.MenuItem || type == ControlType.TabItem || type == ControlType.CheckBox ||
                type == ControlType.RadioButton || type == ControlType.ListItem || type == ControlType.TreeItem ||
                type == ControlType.ComboBox || type == ControlType.Edit || type == ControlType.DataItem)
                return true;
            return element.TryGetCurrentPattern(InvokePattern.Pattern, out _) ||
                   element.TryGetCurrentPattern(TogglePattern.Pattern, out _) ||
                   element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out _) ||
                   element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out _);
        }

        private static string Kind(ControlType type)
        {
            if (type == ControlType.Button || type == ControlType.SplitButton) return "button";
            if (type == ControlType.Hyperlink) return "link";
            if (type == ControlType.MenuItem) return "menuItem";
            if (type == ControlType.TabItem) return "tab";
            if (type == ControlType.CheckBox || type == ControlType.RadioButton) return "checkBox";
            if (type == ControlType.ListItem || type == ControlType.DataItem) return "listItem";
            if (type == ControlType.TreeItem) return "treeItem";
            if (type == ControlType.Edit) return "edit";
            if (type == ControlType.ComboBox) return "comboBox";
            return "other";
        }

        private static string ProcessName(int pid) => ProcessNames.GetOrAdd(pid, id =>
        {
            try { using (var process = Process.GetProcessById(id)) return process.ProcessName + ".exe"; }
            catch (Exception) { return "unknown"; }
        });

        private static string Trim(string text) =>
            string.IsNullOrEmpty(text) ? "" : text.Length > 120 ? text.Substring(0, 120) : text;
    }
}

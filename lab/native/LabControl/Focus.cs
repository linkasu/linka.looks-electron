using System;
using System.Collections.Generic;
using System.Windows.Automation;

namespace Linka.Lab
{
    // Which element has the keyboard focus, and whether text can be typed into it.
    // Used to open the on-screen keyboard by itself in messengers, mail, search fields (ФТ-07).
    internal static class Focus
    {
        public static Dictionary<string, object> Current(int excludePid)
        {
            AutomationElement element;
            try { element = AutomationElement.FocusedElement; }
            catch (Exception) { return null; }
            if (element == null) return null;
            try
            {
                var current = element.Current;
                if (current.ProcessId == excludePid) return null;
                var rect = current.BoundingRectangle;
                return new Dictionary<string, object>
                {
                    { "id", string.Join(".", element.GetRuntimeId()) },
                    { "processId", current.ProcessId },
                    { "editable", IsEditable(element, current) },
                    { "controlType", current.ControlType.ProgrammaticName.Replace("ControlType.", "") },
                    { "password", current.IsPassword },
                    { "left", rect.IsEmpty ? 0 : rect.Left }, { "top", rect.IsEmpty ? 0 : rect.Top },
                    { "width", rect.IsEmpty ? 0 : rect.Width }, { "height", rect.IsEmpty ? 0 : rect.Height }
                };
            }
            catch (ElementNotAvailableException) { return null; }
        }

        private static bool IsEditable(AutomationElement element, AutomationElement.AutomationElementInformation current)
        {
            if (!current.IsEnabled || !current.IsKeyboardFocusable) return false;
            var type = current.ControlType;
            // List rows, tree items and buttons may carry a writable Value (rename) but are not
            // text fields: the keyboard must not pop up when a file is selected.
            if (type != ControlType.Edit && type != ControlType.ComboBox && type != ControlType.Document &&
                type != ControlType.Custom && type != ControlType.Group && type != ControlType.Pane)
                return false;
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out var value))
                return !((ValuePattern)value).Current.IsReadOnly;
            if (type == ControlType.Edit) return true;
            // Rich editors (Word, browsers' contenteditable, Telegram) expose a text pattern.
            return type != ControlType.ComboBox && element.TryGetCurrentPattern(TextPattern.Pattern, out _);
        }
    }
}

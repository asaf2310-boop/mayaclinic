import React, { useEffect, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import {
  hourOptions,
  minuteOptions,
  rangesToSlots,
  slotsToRanges,
} from "@/lib/slotRanges";

function TimePicker({ label, value, onChange, disabled }) {
  const hour = value.slice(0, 2);
  const minute = value.slice(3, 5);
  const selectClass =
    "h-11 w-[4.5rem] rounded-lg border border-border bg-background px-2 text-center text-base font-medium disabled:opacity-50";

  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm font-medium text-foreground">{label}</span>
      {/* Clock order stays left-to-right inside the RTL page. */}
      <span dir="ltr" className="flex items-center gap-1.5">
        <select
          aria-label={`${label} - שעה`}
          className={selectClass}
          value={hour}
          disabled={disabled}
          onChange={(event) => onChange(`${event.target.value}:${minute || "00"}`)}
        >
          <option value="" disabled>--</option>
          {hourOptions(value).map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
        <span className="font-semibold">:</span>
        <select
          aria-label={`${label} - דקות`}
          className={selectClass}
          value={minute}
          disabled={disabled || !hour}
          onChange={(event) => onChange(`${hour}:${event.target.value}`)}
        >
          <option value="" disabled>--</option>
          {minuteOptions(value).map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
      </span>
    </div>
  );
}

/**
 * Edit a day's start times as ranges. Existing times that stand alone are shown
 * as removable chips. Remount (via `key`) when switching to another day.
 */
export default function TimeRangesEditor({ slots = [], onChange, disabled = false }) {
  const nextId = useRef(0);
  const toRows = (list) => {
    const rows = slotsToRanges(list).map((range) => ({
      ...range,
      id: (nextId.current += 1),
      single: range.from === range.to,
    }));
    return rows.length ? rows : [{ id: (nextId.current += 1), from: "", to: "", single: false }];
  };
  const [rows, setRows] = useState(() => toRows(slots));
  const slotsKey = rangesToSlots(slots.map((slot) => ({ from: slot, to: slot }))).join(",");

  // Re-read the rows only when the times were changed from outside this editor.
  useEffect(() => {
    if (slotsKey !== rangesToSlots(rows).join(",")) setRows(toRows(slots));
  }, [slotsKey]);

  const commit = (nextRows) => {
    setRows(nextRows);
    onChange(rangesToSlots(nextRows));
  };

  const updateRow = (id, field, value) => {
    commit(
      rows.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, [field]: value };
        // Keep the range valid: the last start time never precedes the first.
        if (field === "from" && (!next.to || next.to < value)) next.to = value;
        if (field === "to" && (!next.from || next.from > value)) next.from = value;
        return next;
      })
    );
  };

  const removeRow = (id) => {
    const remaining = rows.filter((row) => row.id !== id);
    commit(remaining.length ? remaining : toRows([]));
  };

  const addRow = () =>
    setRows([...rows, { id: (nextId.current += 1), from: "", to: "", single: false }]);

  const rangeRows = rows.filter((row) => !row.single);
  const singleRows = rows.filter((row) => row.single);
  const total = rangesToSlots(rows).length;

  return (
    <div className="space-y-3" dir="rtl">
      <p className="text-sm text-muted-foreground">
        בחרי מתי מתחיל התור הראשון ומתי האחרון. הלקוחות יוכלו לבחור כל 5 דקות ביניהם.
      </p>

      {singleRows.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-foreground">שעות בודדות</p>
          <div className="flex flex-wrap gap-2">
            {singleRows.map((row) => (
              <button
                key={row.id}
                type="button"
                disabled={disabled}
                onClick={() => removeRow(row.id)}
                aria-label={`הסרת ${row.from}`}
                className="flex items-center gap-1.5 rounded-lg border border-primary bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
              >
                {row.from}
                <X className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>
        </div>
      )}

      {rangeRows.map((row, index) => (
        <div
          key={row.id}
          role="group"
          aria-label={`טווח ${index + 1}`}
          className="space-y-2 rounded-xl border border-border p-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-foreground">טווח {index + 1}</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => removeRow(row.id)}
              aria-label={`מחיקת טווח ${index + 1}`}
              className="rounded-lg p-2 text-muted-foreground hover:text-destructive disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <TimePicker
            label="תור ראשון"
            value={row.from}
            disabled={disabled}
            onChange={(value) => updateRow(row.id, "from", value)}
          />
          <TimePicker
            label="תור אחרון"
            value={row.to}
            disabled={disabled}
            onChange={(value) => updateRow(row.id, "to", value)}
          />
        </div>
      ))}

      <button
        type="button"
        disabled={disabled}
        onClick={addRow}
        className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-primary/50 py-3 text-sm font-semibold text-primary hover:bg-primary/5 disabled:opacity-50"
      >
        <Plus className="h-4 w-4" />
        הוספת טווח שעות
      </button>

      <div className="flex items-center justify-between gap-3 text-sm">
        <span role="status" className="text-muted-foreground">
          {total > 0 ? `${total} שעות התחלה לבחירה` : "לא הוגדרו שעות"}
        </span>
        {total > 0 && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => commit(toRows([]))}
            className="text-muted-foreground underline underline-offset-4 hover:text-destructive disabled:opacity-50"
          >
            ניקוי כל השעות
          </button>
        )}
      </div>
    </div>
  );
}

"use client";

import { useState } from "react";

/** Click days 1–N to toggle reminders; submitted as reminder_days[]. */
export function ReminderDays({ duration = 10, initial = [1, 5, 8, 9] }: { duration?: number; initial?: number[] }) {
  const [days, setDays] = useState<number[]>(initial);
  const [len, setLen] = useState(duration);
  return (
    <div className="stack-sm">
      <label className="field" style={{ maxWidth: 200 }}><span className="label">Runs for</span>
        <select name="duration_days" className="select" value={len} onChange={(e) => setLen(Number(e.target.value))}>
          {[7, 10, 14, 30].map((d) => <option key={d} value={d}>{d} days</option>)}</select></label>
      <div className="ge-days" role="group" aria-label="Reminder days">
        {Array.from({ length: len }, (_, i) => i + 1).map((d) => {
          const on = days.includes(d);
          return (
            <button key={d} type="button" aria-pressed={on} className={`ge-day ${on ? "on" : ""}`} onClick={() => setDays((x) => (on ? x.filter((y) => y !== d) : [...x, d].sort((a, b) => a - b)))}>
              <strong>{d}</strong><span>{d === 1 ? "Launch" : d === len ? "Last day" : on ? "Reminder" : ""}</span>
            </button>
          );
        })}
      </div>
      {days.filter((d) => d <= len).map((d) => <input key={d} type="hidden" name="reminder_days[]" value={d} />)}
      <p className="tiny faint" style={{ margin: 0 }}>Click a day to add or remove a message. Messages stop when the client uses the offer, opts out, or it expires.</p>
    </div>
  );
}

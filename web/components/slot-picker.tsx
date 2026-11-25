'use client';

import { useMemo, useState } from 'react';
import type { Slot } from '@/lib/chantier';
import { formatDayLong, formatTime } from '@/lib/week';

interface Props {
  /** One contractor's open slots, soonest first. */
  slots: Slot[];
  selectedId: string | null;
  onSelect(slot: Slot): void;
}

const plural = (count: number) => `${count} ${count === 1 ? 'time' : 'times'}`;

/**
 * Pick a day, then a time. Only days with open times are offered, so a homeowner never
 * opens an empty day; the soonest one is shown first.
 */
export function SlotPicker({ slots, selectedId, onSelect }: Props) {
  const days = useMemo(() => {
    const byDay = new Map<string, { date: Date; slots: Slot[] }>();
    for (const slot of slots) {
      const date = new Date(slot.startsAt);
      const key = date.toDateString();
      const day = byDay.get(key) ?? { date, slots: [] };
      day.slots.push(slot);
      byDay.set(key, day);
    }
    return [...byDay.entries()].map(([key, day]) => ({ key, ...day }));
  }, [slots]);

  const [chosen, setChosen] = useState<string | null>(null);
  const active = days.find((day) => day.key === chosen) ?? days[0];
  if (!active) return null;

  return (
    <>
      <div className="day-picker" role="group" aria-label="Days with open times">
        {days.map((day) => (
          <button
            type="button"
            key={day.key}
            className="day-chip"
            aria-pressed={day.key === active.key}
            aria-label={`${formatDayLong(day.date)}, ${plural(day.slots.length)}`}
            onClick={() => setChosen(day.key)}
          >
            <span className="day-chip-dow">{day.date.toLocaleDateString('en-CA', { weekday: 'short' })}</span>
            <span className="day-chip-date">{day.date.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}</span>
            <span className="day-chip-count">{plural(day.slots.length)}</span>
          </button>
        ))}
      </div>
      <div className="slot-list" role="group" aria-label={`Open times on ${formatDayLong(active.date)}`}>
        {active.slots.map((slot) => (
          <button
            type="button"
            key={slot.id}
            className="button button-quiet"
            aria-pressed={selectedId === slot.id}
            onClick={() => onSelect(slot)}
          >
            {formatTime(new Date(slot.startsAt))}
          </button>
        ))}
      </div>
    </>
  );
}

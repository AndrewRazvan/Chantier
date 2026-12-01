'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Booking, Slot } from '@/lib/chantier';
import { atMinutes, formatClock, formatDayLong, formatHour, formatTime, minutesOfDay, sameDay } from '@/lib/week';

/** The hours shown. Times outside them are listed under the grid. */
export const DAY_START_HOUR = 8;
export const DAY_END_HOUR = 20;
const STEP_MINUTES = 30;
const ROWS = ((DAY_END_HOUR - DAY_START_HOUR) * 60) / STEP_MINUTES;
/** A published visit lasts an hour: two rows. */
const VISIT_ROWS = 60 / STEP_MINUTES;

const STATUS_TEXT: Record<Slot['status'], string> = {
  open: 'Open',
  held: 'Needs your reply',
  booked: 'Booked',
};

/** A short mark for narrow screens, so status never rests on colour alone. */
const STATUS_MARK: Record<Slot['status'] | 'past', string> = {
  open: '○',
  held: '!',
  booked: '✓',
  past: '–',
};

type Cell =
  | { kind: 'free'; start: Date }
  | { kind: 'past'; start: Date }
  | { kind: 'blocked'; start: Date; reason: string }
  | { kind: 'slot'; start: Date; slot: Slot; rows: number }
  | { kind: 'covered'; start: Date; slot: Slot };

interface Props {
  /** The seven local midnights shown, Monday first. */
  days: Date[];
  slots: Slot[];
  /** The live booking holding or taking each slot, by slot id. */
  bookingsBySlot: Map<string, Booking>;
  now: Date;
  /** The start the contractor is about to publish, highlighted until they confirm or cancel. */
  selected: Date | null;
  busy: boolean;
  onPick(start: Date): void;
  onOpenRequest(booking: Booking): void;
}

/** Lays the week's slots onto the grid, and lists any outside the hours shown. */
function layout(days: Date[], slots: Slot[], now: Date) {
  const cells: Cell[][] = days.map(() => Array<Cell | undefined>(ROWS).fill(undefined) as Cell[]);
  const outside: Slot[] = [];

  for (const slot of slots) {
    const start = new Date(slot.startsAt);
    const day = days.findIndex((d) => sameDay(d, start));
    const offset = minutesOfDay(start) - DAY_START_HOUR * 60;
    const row = offset / STEP_MINUTES;
    if (day < 0 || offset < 0 || row >= ROWS || !Number.isInteger(row) || cells[day]![row]) {
      outside.push(slot);
      continue;
    }
    const length = (Date.parse(slot.endsAt) - start.getTime()) / 60_000;
    const rows = Math.max(1, Math.min(Math.round(length / STEP_MINUTES), ROWS - row));
    cells[day]![row] = { kind: 'slot', start, slot, rows };
    for (let r = row + 1; r < row + rows; r += 1) {
      cells[day]![r] ??= { kind: 'covered', start: atMinutes(days[day]!, DAY_START_HOUR * 60 + r * STEP_MINUTES), slot };
    }
  }

  days.forEach((day, d) => {
    for (let r = 0; r < ROWS; r += 1) {
      if (cells[d]![r]) continue;
      const start = atMinutes(day, DAY_START_HOUR * 60 + r * STEP_MINUTES);
      if (start <= now) {
        cells[d]![r] = { kind: 'past', start };
      } else if (r + VISIT_ROWS > ROWS) {
        cells[d]![r] = { kind: 'blocked', start, reason: `a visit would end after ${DAY_END_HOUR}:00` };
      } else {
        const next = cells[d]!.slice(r + 1, r + VISIT_ROWS).find((c) => c?.kind === 'slot' || c?.kind === 'covered');
        cells[d]![r] = next
          ? { kind: 'blocked', start, reason: `it would overlap the ${formatTime(new Date((next as { slot: Slot }).slot.startsAt))} visit` }
          : { kind: 'free', start };
      }
    }
  });

  return { cells, outside };
}

function describe(cell: Cell, booking: Booking | undefined, now: Date): string {
  const when = `${formatDayLong(cell.start)}, ${formatTime(cell.start)}`;
  switch (cell.kind) {
    case 'free':
      return `${when}, free. Press Enter to publish a one-hour visit.`;
    case 'past':
      return `${when}, past.`;
    case 'blocked':
      return `${when}, unavailable: ${cell.reason}.`;
    case 'covered':
      return `${when}, part of the ${formatTime(new Date(cell.slot.startsAt))} visit.`;
    case 'slot': {
      if (cell.start <= now && cell.slot.status === 'open') {
        return `${when}, past visit that nobody booked.`;
      }
      const status = STATUS_TEXT[cell.slot.status].toLowerCase();
      const request = booking ? ` for ${booking.task.title}. Press Enter to see the request.` : '.';
      return `${when}, visit ${status}${cell.slot.status === 'open' ? '.' : request}`;
    }
  }
}

/** The contractor's week, with each free half-hour a place to publish a visit. */
export function WeekCalendar({ days, slots, bookingsBySlot, now, selected, busy, onPick, onOpenRequest }: Props) {
  const { cells, outside } = useMemo(() => layout(days, slots, now), [days, slots, now]);
  const cellRefs = useRef(new Map<string, HTMLDivElement>());

  // Roving focus: one cell is in the tab order, the arrow keys move between cells.
  const firstFree = useMemo(() => {
    for (let r = 0; r < ROWS; r += 1) {
      for (let d = 0; d < days.length; d += 1) {
        if (cells[d]![r]!.kind === 'free') return { d, r };
      }
    }
    return { d: 0, r: 0 };
  }, [cells, days.length]);
  const [focus, setFocus] = useState(firstFree);
  // Back to the first free time when the week changes, not every time the slots reload.
  const weekKey = days[0]?.getTime();
  useEffect(() => setFocus(firstFree), [weekKey]); // eslint-disable-line react-hooks/exhaustive-deps

  function activate(d: number, r: number) {
    const cell = cells[d]![r]!;
    if (busy) return;
    if (cell.kind === 'free') {
      onPick(cell.start);
    } else if (cell.kind === 'slot') {
      const booking = bookingsBySlot.get(cell.slot.id);
      if (booking) onOpenRequest(booking);
    }
  }

  function moveTo(d: number, r: number) {
    const next = { d: Math.max(0, Math.min(days.length - 1, d)), r: Math.max(0, Math.min(ROWS - 1, r)) };
    setFocus(next);
    cellRefs.current.get(`${next.d}:${next.r}`)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { d, r } = focus;
    const moves: Record<string, () => void> = {
      ArrowLeft: () => moveTo(d - 1, r),
      ArrowRight: () => moveTo(d + 1, r),
      ArrowUp: () => moveTo(d, r - 1),
      ArrowDown: () => moveTo(d, r + 1),
      PageUp: () => moveTo(d, r - 4),
      PageDown: () => moveTo(d, r + 4),
      Home: () => moveTo(d, 0),
      End: () => moveTo(d, ROWS - 1),
      Enter: () => activate(d, r),
      ' ': () => activate(d, r),
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      move();
    }
  }

  return (
    <>
      <div className="cal-scroll">
        <div
          role="grid"
          aria-label="Your visit times this week"
          aria-busy={busy}
          aria-rowcount={ROWS + 1}
          aria-colcount={days.length + 1}
          className="cal"
          onKeyDown={onKeyDown}
        >
          <div role="row" className="cal-contents">
            <div role="columnheader" className="cal-corner" style={{ gridRow: 1, gridColumn: 1 }}>
              <span className="visually-hidden">Time</span>
            </div>
            {days.map((day, d) => (
              <div
                role="columnheader"
                key={day.toISOString()}
                className="cal-day"
                aria-current={sameDay(day, now) ? 'date' : undefined}
                style={{ gridRow: 1, gridColumn: d + 2 }}
              >
                <span className="cal-dow">{day.toLocaleDateString('en-CA', { weekday: 'short' })}</span>
                <span className="cal-date">{day.getDate()}</span>
              </div>
            ))}
          </div>

          {Array.from({ length: ROWS }, (_, r) => {
            const minutes = DAY_START_HOUR * 60 + r * STEP_MINUTES;
            const onHour = minutes % 60 === 0;
            return (
              <div role="row" className="cal-contents" key={r}>
                <div role="rowheader" className="cal-time" style={{ gridRow: r + 2, gridColumn: 1 }}>
                  {onHour ? (
                    formatHour(atMinutes(days[0]!, minutes))
                  ) : (
                    <span className="visually-hidden">{formatTime(atMinutes(days[0]!, minutes))}</span>
                  )}
                </div>
                {days.map((_, d) => {
                  const cell = cells[d]![r]!;
                  const booking = cell.kind === 'slot' ? bookingsBySlot.get(cell.slot.id) : undefined;
                  const isSelected = !!selected && cell.start.getTime() === selected.getTime();
                  const actionable = cell.kind === 'free' || (cell.kind === 'slot' && !!booking);
                  return (
                    <div
                      role="gridcell"
                      key={d}
                      ref={(el) => {
                        if (el) cellRefs.current.set(`${d}:${r}`, el);
                        else cellRefs.current.delete(`${d}:${r}`);
                      }}
                      tabIndex={focus.d === d && focus.r === r ? 0 : -1}
                      aria-label={describe(cell, booking, now)}
                      aria-disabled={!actionable || busy || undefined}
                      aria-selected={isSelected || undefined}
                      data-kind={cell.kind}
                      className={`cal-cell${onHour ? ' cal-cell-hour' : ''}${actionable ? ' cal-cell-action' : ''}`}
                      style={{ gridRow: r + 2, gridColumn: d + 2 }}
                      onClick={() => {
                        setFocus({ d, r });
                        activate(d, r);
                      }}
                      onFocus={() => setFocus({ d, r })}
                    >
                      {cell.kind === 'slot' && (() => {
                        // An open slot whose time has passed can no longer be booked.
                        const state = cell.start <= now && cell.slot.status === 'open' ? 'past' : cell.slot.status;
                        return (
                          <span
                            className={`cal-slot cal-slot-${state}`}
                            style={{ height: `calc(${cell.rows} * var(--cal-row) - 4px)` }}
                            aria-hidden="true"
                          >
                            <span className="cal-slot-time">
                              <span className="cal-long">{formatTime(cell.start)}</span>
                              <span className="cal-short">{formatClock(cell.start)}</span>
                            </span>
                            <span className="cal-slot-status">
                              <span className="cal-long">{state === 'past' ? 'Past' : STATUS_TEXT[cell.slot.status]}</span>
                              <span className="cal-short">{STATUS_MARK[state]}</span>
                            </span>
                          </span>
                        );
                      })()}
                      {isSelected && (
                        <span className="cal-slot cal-slot-new" style={{ height: `calc(${VISIT_ROWS} * var(--cal-row) - 4px)` }} aria-hidden="true">
                          <span className="cal-slot-time">
                            <span className="cal-long">{formatTime(cell.start)}</span>
                            <span className="cal-short">{formatClock(cell.start)}</span>
                          </span>
                          <span className="cal-slot-status">
                            <span className="cal-long">New visit</span>
                            <span className="cal-short">+</span>
                          </span>
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <ul className="cal-legend" aria-label="Legend">
        <li><span className="cal-swatch cal-slot-open" aria-hidden="true">{STATUS_MARK.open}</span>Open: waiting for a homeowner</li>
        <li><span className="cal-swatch cal-slot-held" aria-hidden="true">{STATUS_MARK.held}</span>Needs your reply</li>
        <li><span className="cal-swatch cal-slot-booked" aria-hidden="true">{STATUS_MARK.booked}</span>Booked</li>
        <li><span className="cal-swatch cal-slot-past" aria-hidden="true">{STATUS_MARK.past}</span>Past, not booked</li>
      </ul>

      {outside.length > 0 && (
        <p className="row-meta cal-outside">
          Also this week, outside {DAY_START_HOUR}:00–{DAY_END_HOUR}:00:{' '}
          {outside
            .map((slot) => `${formatDayLong(new Date(slot.startsAt))} ${formatTime(new Date(slot.startsAt))} (${STATUS_TEXT[slot.status].toLowerCase()})`)
            .join('; ')}
        </p>
      )}
    </>
  );
}

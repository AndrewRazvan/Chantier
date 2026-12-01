// Calendar arithmetic in the browser's local time zone. Building dates from their parts
// (year, month, day, hour) keeps local midnights and wall-clock times right across the
// daylight-saving changes, which adding 24-hour blocks of milliseconds would not.

/** Monday 00:00 of the week that contains `date`. */
export function startOfWeek(date: Date): Date {
  const daysSinceMonday = (date.getDay() + 6) % 7;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysSinceMonday);
}

export function addDays(date: Date, days: number): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + days,
    date.getHours(),
    date.getMinutes(),
  );
}

/** `day` at `minutes` past its midnight, in local time. */
export const atMinutes = (day: Date, minutes: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes);

export const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Minutes past local midnight. */
export const minutesOfDay = (date: Date) => date.getHours() * 60 + date.getMinutes();

export const formatTime = (date: Date) =>
  date.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });

/** "10 a.m.", for the calendar's hour labels. */
export const formatHour = (date: Date) => date.toLocaleTimeString('en-CA', { hour: 'numeric' });

/** "9:30", for narrow screens where the hour labels already say a.m. or p.m. */
export const formatClock = (date: Date) =>
  `${date.getHours() % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')}`;

export const formatDayLong = (date: Date) =>
  date.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });

/** "Nov 30 – Dec 6, 2026" for the week starting at `monday`. */
export function formatWeek(monday: Date): string {
  const sunday = addDays(monday, 6);
  const start = monday.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
  const end = sunday.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${start} – ${end}`;
}

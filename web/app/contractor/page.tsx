'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { RequireRole } from '@/components/session';
import { BookingBadge, ErrorNote } from '@/components/status';
import { ProfileEditor } from '@/components/profile-editor';
import { WeekCalendar } from '@/components/week-calendar';
import { ApiError, rememberContractorProfile, type Session } from '@/lib/api';
import { languageName } from '@/lib/catalog';
import {
  isLive,
  listBookings,
  listMySlots,
  publishSlot,
  respondToBooking,
  type Booking,
  type Slot,
} from '@/lib/chantier';
import { errorMessage, formatDateTime } from '@/lib/format';
import { addDays, formatDayLong, formatTime, formatWeek, startOfWeek } from '@/lib/week';

const REPEAT_CHOICES = [1, 2, 4, 8];

/** Publishes one visit per start. A time already on the calendar is counted, not an error. */
async function publishAll(starts: Date[]) {
  const result = { published: 0, existed: 0, failed: [] as string[] };
  for (const start of starts) {
    try {
      await publishSlot(start);
      result.published += 1;
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'slot_exists') {
        result.existed += 1;
      } else {
        result.failed.push(`${formatDayLong(start)} ${formatTime(start)}: ${errorMessage(failure)}`);
      }
    }
  }
  return result;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function Calendar({ session }: { session: Session }) {
  const profile = session.contractor;
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()));
  const [now, setNow] = useState(() => new Date());
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [selected, setSelected] = useState<Date | null>(null);
  const [repeatWeeks, setRepeatWeeks] = useState(1);
  const [otherTime, setOtherTime] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const publishButton = useRef<HTMLButtonElement>(null);

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);

  const load = useCallback(async () => {
    const [currentBookings, currentSlots] = await Promise.all([
      listBookings(),
      listMySlots(weekStart, addDays(weekStart, 7)),
    ]);
    setBookings(currentBookings);
    setSlots(currentSlots);
    setNow(new Date());
  }, [weekStart]);

  useEffect(() => {
    load().catch((failure: unknown) => setError(errorMessage(failure)));
  }, [load]);

  // The confirmation panel takes focus, so a keyboard user can publish or cancel at once.
  useEffect(() => {
    if (selected) publishButton.current?.focus();
  }, [selected]);

  const bookingsBySlot = useMemo(
    () => new Map(bookings.filter(isLive).map((booking) => [booking.slot.id, booking])),
    [bookings],
  );

  async function run(action: () => Promise<string | void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const message = await action();
      if (message) setNotice(message);
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function changeWeek(weeks: number | null) {
    setSelected(null);
    setNotice('');
    setWeekStart(weeks === null ? startOfWeek(new Date()) : addDays(weekStart, weeks * 7));
  }

  function publishSelected() {
    if (!selected) return;
    const starts = Array.from({ length: repeatWeeks }, (_, i) => addDays(selected, i * 7));
    void run(async () => {
      const { published, existed, failed } = await publishAll(starts);
      setSelected(null);
      setRepeatWeeks(1);
      if (failed.length > 0) {
        throw new Error(`${plural(published, 'visit')} published. Not published: ${failed.join('; ')}`);
      }
      return [
        `Published ${plural(published, 'visit')}.`,
        existed > 0 ? `${plural(existed, 'time')} already on your calendar.` : '',
      ]
        .filter(Boolean)
        .join(' ');
    });
  }

  function publishOtherTime(event: FormEvent) {
    event.preventDefault();
    const start = new Date(otherTime);
    void run(async () => {
      const { published, existed, failed } = await publishAll([start]);
      if (failed.length > 0) throw new Error(failed[0]);
      setOtherTime('');
      setWeekStart(startOfWeek(start));
      return published ? `Published ${formatDayLong(start)}, ${formatTime(start)}.` : existed ? 'That time is already on your calendar.' : '';
    });
  }

  function openRequest(booking: Booking) {
    const row = document.getElementById(`request-${booking.id}`);
    row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row?.focus({ preventScroll: true });
  }

  const pending = bookings.filter((b) => b.status === 'pending_confirmation');
  const past = bookings.filter((b) => b.status !== 'pending_confirmation');

  return (
    <>
      <h1 className="page-title">{profile?.companyName ?? 'Your calendar'}</h1>
      <p className="lead">
        {profile
          ? [
              (profile.trades ?? [profile.trade]).join(', '),
              profile.regions.join(', '),
              ...(profile.languages?.length ? [profile.languages.map(languageName).join(', ')] : []),
            ].join(' · ')
          : 'This account has no company profile. Create a new contractor account to add one.'}
      </p>
      {profile && !editingProfile && (
        <button type="button" className="link-button" onClick={() => setEditingProfile(true)}>
          Edit profile
        </button>
      )}
      {profile && editingProfile && (
        <ProfileEditor
          profile={profile}
          onCancel={() => setEditingProfile(false)}
          onSaved={(saved) => {
            rememberContractorProfile(saved);
            setEditingProfile(false);
            setNotice('Profile saved.');
          }}
        />
      )}
      <ErrorNote message={error} />
      <div aria-live="polite">{notice && <p className="success-note">{notice}</p>}</div>

      <section>
        <h2 style={{ marginBottom: 12 }}>Needs your reply</h2>
        {pending.length === 0 ? (
          <p className="empty">No requests are waiting.</p>
        ) : (
          <ul className="rows">
            {pending.map((booking) => (
              <li key={booking.id} id={`request-${booking.id}`} tabIndex={-1}>
                <div className="row-main">
                  <div className="row-title">
                    {booking.task.title} · {formatDateTime(booking.slot.startsAt)}
                  </div>
                  <div className="row-meta">
                    {booking.project.address}, {booking.project.region}
                  </div>
                  {booking.note && <div className="row-meta">Note: {booking.note}</div>}
                  <div className="row-meta">Reply by {formatDateTime(booking.holdExpiresAt)}</div>
                </div>
                <div className="row-actions">
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() => run(() => respondToBooking(booking.id, true).then(() => 'Visit confirmed.'))}
                  >
                    Confirm
                  </button>
                  <button
                    className="button button-quiet"
                    disabled={busy}
                    onClick={() => run(() => respondToBooking(booking.id, false).then(() => 'Visit declined. The time is open again.'))}
                  >
                    Decline
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section">
        <h2>Your week</h2>
        <p className="row-meta">
          Select a free half-hour to publish a one-hour visit homeowners can book.
        </p>
        <div className="week-nav">
          <span className="week-nav-title" aria-live="polite">
            {formatWeek(weekStart)}
          </span>
          <div className="week-nav-buttons">
            <button type="button" className="button button-quiet" onClick={() => changeWeek(-1)} disabled={busy}>
              <span aria-hidden="true">‹</span>
              <span className="visually-hidden">Previous week</span>
            </button>
            <button type="button" className="button button-quiet" onClick={() => changeWeek(null)} disabled={busy}>
              This week
            </button>
            <button type="button" className="button button-quiet" onClick={() => changeWeek(1)} disabled={busy}>
              <span aria-hidden="true">›</span>
              <span className="visually-hidden">Next week</span>
            </button>
          </div>
        </div>

        <WeekCalendar
          days={days}
          slots={slots}
          bookingsBySlot={bookingsBySlot}
          now={now}
          selected={selected}
          busy={busy}
          onPick={(start) => {
            setNotice('');
            setSelected(start);
          }}
          onOpenRequest={openRequest}
        />

        {selected && (
          <div className="publish-panel" role="group" aria-label="Publish a visit">
            <p>
              <strong>{formatDayLong(selected)}</strong>, {formatTime(selected)} to{' '}
              {formatTime(new Date(selected.getTime() + 60 * 60 * 1000))}
            </p>
            <div className="repeat-row">
              <label htmlFor="repeat">Repeat</label>
              <select
                id="repeat"
                value={repeatWeeks}
                onChange={(event) => setRepeatWeeks(Number(event.target.value))}
              >
                {REPEAT_CHOICES.map((weeks) => (
                  <option key={weeks} value={weeks}>
                    {weeks === 1 ? 'Just this once' : `Every ${selected.toLocaleDateString('en-CA', { weekday: 'long' })} for ${weeks} weeks`}
                  </option>
                ))}
              </select>
            </div>
            <div className="publish-panel-actions">
              <button ref={publishButton} type="button" className="button" disabled={busy} onClick={publishSelected}>
                {busy ? 'Publishing…' : repeatWeeks === 1 ? 'Publish visit' : `Publish ${repeatWeeks} visits`}
              </button>
              <button type="button" className="button button-quiet" disabled={busy} onClick={() => setSelected(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <details className="other-time">
          <summary>Publish a time outside the calendar</summary>
          <form onSubmit={publishOtherTime} className="narrow">
            <div>
              <label htmlFor="starts-at">Date and time</label>
              <input
                id="starts-at"
                type="datetime-local"
                required
                value={otherTime}
                onChange={(event) => setOtherTime(event.target.value)}
              />
              <span className="help">Visits are one hour long.</span>
            </div>
            <button className="button button-quiet" disabled={busy}>
              Publish
            </button>
          </form>
        </details>
      </section>

      {past.length > 0 && (
        <section className="section">
          <h2>Answered</h2>
          <ul className="rows">
            {past.map((booking) => (
              <li key={booking.id}>
                <div className="row-main">
                  <div className="row-title">{booking.task.title}</div>
                  <div className="row-meta">{formatDateTime(booking.slot.startsAt)}</div>
                </div>
                <BookingBadge status={booking.status} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function ContractorPage() {
  return <RequireRole role="contractor">{(session) => <Calendar session={session} />}</RequireRole>;
}

'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RequireRole } from '@/components/session';
import { BookingBadge, ErrorNote } from '@/components/status';
import type { Session } from '@/lib/api';
import { errorMessage, formatDateTime } from '@/lib/format';
import {
  listContractorBookings,
  listContractorSlots,
  listSignedUpContractor,
  publishSlot,
  respondToBooking,
  type BookingDetail,
  type Slot,
} from '@/lib/sample-data';

const SLOT_LABELS: Record<Slot['status'], string> = {
  open: 'Open',
  held: 'Held',
  booked: 'Booked',
};

function Calendar({ session }: { session: Session }) {
  const contractorId = session.userId;
  const profile = session.contractor;
  const [bookings, setBookings] = useState<BookingDetail[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [startsAt, setStartsAt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBookings(await listContractorBookings(contractorId));
    setSlots(await listContractorSlots(contractorId));
  }, [contractorId]);

  useEffect(() => {
    if (profile) {
      listSignedUpContractor({
        id: contractorId,
        name: profile.companyName,
        trade: profile.trade,
        regions: profile.regions,
      });
    }
    void load();
  }, [load, contractorId, profile]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function publish(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await publishSlot(contractorId, new Date(startsAt));
      setStartsAt('');
    });
  }

  const pending = bookings.filter((b) => b.status === 'pending_confirmation');
  const past = bookings.filter((b) => b.status !== 'pending_confirmation');

  return (
    <>
      <h1 className="page-title">{profile?.companyName ?? 'Your calendar'}</h1>
      <p className="lead">
        {profile
          ? `${profile.trade} · ${profile.regions.join(', ')}`
          : 'This account has no company profile. Create a new contractor account to add one.'}
      </p>
      <ErrorNote message={error} />

      <section>
        <h2 style={{ marginBottom: 12 }}>Needs your reply</h2>
        {pending.length === 0 ? (
          <p className="empty">No requests are waiting.</p>
        ) : (
          <ul className="rows">
            {pending.map((booking) => (
              <li key={booking.id}>
                <div className="row-main">
                  <div className="row-title">
                    {booking.task.title} · {formatDateTime(booking.slot.startsAt)}
                  </div>
                  <div className="row-meta">
                    {booking.project.address}, {booking.project.region}
                  </div>
                  {booking.note && <div className="row-meta">Note: {booking.note}</div>}
                  <div className="row-meta">
                    Reply by {formatDateTime(booking.holdExpiresAt)}
                  </div>
                </div>
                <div className="row-actions">
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() => run(() => respondToBooking(booking.id, true))}
                  >
                    Confirm
                  </button>
                  <button
                    className="button button-quiet"
                    disabled={busy}
                    onClick={() => run(() => respondToBooking(booking.id, false))}
                  >
                    Decline
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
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

      <section className="section">
        <h2>Add a visit time</h2>
        <form onSubmit={publish} className="narrow">
          <div>
            <label htmlFor="starts-at">Date and time</label>
            <input
              id="starts-at"
              type="datetime-local"
              required
              value={startsAt}
              onChange={(event) => setStartsAt(event.target.value)}
            />
            <span className="help">Visits are one hour long.</span>
          </div>
          <button className="button button-quiet" disabled={busy}>
            Publish
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Your times</h2>
        {slots.length === 0 ? (
          <p className="empty">No times yet. Add one above so homeowners can book you.</p>
        ) : (
          <ul className="rows">
            {slots.map((slot) => (
              <li key={slot.id}>
                <span className="row-main">{formatDateTime(slot.startsAt)}</span>
                <span className="row-meta">{SLOT_LABELS[slot.status]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export default function ContractorPage() {
  return <RequireRole role="contractor">{(session) => <Calendar session={session} />}</RequireRole>;
}

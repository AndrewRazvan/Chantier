'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { RequireRole } from '@/components/session';
import { BookingBadge, ErrorNote } from '@/components/status';
import type { Session } from '@/lib/api';
import { errorMessage, formatDateTime } from '@/lib/format';
import { listBookings, type Booking } from '@/lib/chantier';

function Bookings(_: { session: Session }) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    listBookings()
      .then(setBookings)
      .catch((failure: unknown) => setError(errorMessage(failure)));
  }, []);

  return (
    <>
      <h1 className="page-title">Bookings</h1>
      <p className="lead">Site visits you have requested.</p>
      <ErrorNote message={error} />
      {bookings.length === 0 ? (
        <p className="empty">
          No bookings yet. <Link href="/projects">Open a project</Link> to find a contractor.
        </p>
      ) : (
        <ul className="rows">
          {bookings.map((booking) => (
            <li key={booking.id}>
              <div className="row-main">
                <div className="row-title">
                  {booking.task.title}, {booking.contractor.name}
                </div>
                <div className="row-meta">
                  {formatDateTime(booking.slot.startsAt)} · {booking.project.description}
                </div>
                {booking.status === 'pending_confirmation' && (
                  <div className="row-meta">
                    Contractor must reply by {formatDateTime(booking.holdExpiresAt)}
                  </div>
                )}
              </div>
              <BookingBadge status={booking.status} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function BookingsPage() {
  return <RequireRole role="homeowner">{(session) => <Bookings session={session} />}</RequireRole>;
}

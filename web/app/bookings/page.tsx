'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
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

  // One group per project, in the order of each project's soonest visit (the API sorts by visit).
  const projects = useMemo(() => {
    const byProject = new Map<string, { project: Booking['project']; bookings: Booking[] }>();
    for (const booking of bookings) {
      const group = byProject.get(booking.project.id) ?? { project: booking.project, bookings: [] };
      group.bookings.push(booking);
      byProject.set(booking.project.id, group);
    }
    return [...byProject.values()];
  }, [bookings]);

  return (
    <>
      <h1 className="page-title">Bookings</h1>
      <p className="lead">Site visits you have requested, by project.</p>
      <ErrorNote message={error} />
      {bookings.length === 0 && (
        <p className="empty">
          No bookings yet. <Link href="/projects">Open a project</Link> to find a contractor.
        </p>
      )}
      {projects.map(({ project, bookings: visits }) => (
        <section className="section booking-group" key={project.id}>
          <div className="booking-group-head">
            <h2>{project.description}</h2>
            <Link href={`/projects/${project.id}`}>Open plan</Link>
          </div>
          <p className="row-meta">
            {project.region} · {project.address}
          </p>
          <ul className="rows">
            {visits.map((booking) => (
              <li key={booking.id}>
                <div className="row-main">
                  <div className="row-title">
                    {booking.task.title}, {booking.contractor.name}
                  </div>
                  <div className="row-meta">{formatDateTime(booking.slot.startsAt)}</div>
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
        </section>
      ))}
    </>
  );
}

export default function BookingsPage() {
  return <RequireRole role="homeowner">{(session) => <Bookings session={session} />}</RequireRole>;
}

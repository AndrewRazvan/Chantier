'use client';

import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RequireRole } from '@/components/session';
import { BookingBadge, ErrorNote } from '@/components/status';
import type { Session } from '@/lib/api';
import { errorMessage, formatDateTime } from '@/lib/format';
import { getProject, isLive, listBookings, type Booking, type Project } from '@/lib/chantier';

// The worker looks for new projects every 5 seconds, and the model takes a few more.
const POLL_MS = 1500;

function Plan(_: { session: Session }) {
  const { id } = useParams<{ id: string }>();
  // Set by the booking page when it sends the homeowner back here.
  const bookedTaskId = useSearchParams().get('booked');
  const [project, setProject] = useState<Project | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;

    async function load() {
      try {
        const current = await getProject(id);
        if (cancelled) return;
        setProject(current);
        if (current.planStatus === 'pending') {
          timer = setTimeout(load, POLL_MS);
        }
      } catch (failure) {
        if (!cancelled) setError(errorMessage(failure));
      }
    }

    load();
    listBookings()
      .then((all) => !cancelled && setBookings(all.filter((b) => b.project.id === id)))
      .catch((failure: unknown) => !cancelled && setError(errorMessage(failure)));
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id]);

  if (error) return <ErrorNote message={error} />;
  if (!project) return null;

  // A declined or expired booking leaves the task open, so only live ones count here.
  const liveBooking = (taskId: string) => bookings.find((b) => b.task.id === taskId && isLive(b));
  const bookedCount = project.tasks.filter((task) => liveBooking(task.id)).length;
  const nextTask = project.tasks.find((task) => !liveBooking(task.id));
  const justBooked = bookedTaskId ? liveBooking(bookedTaskId) : undefined;

  const progress = project.tasks.length ? bookedCount / project.tasks.length : 0;

  return (
    <>
      <section className="compose plan-hero" aria-labelledby="plan-title">
        <Link className="back-pill" href="/projects">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m14.5 6-6 6 6 6" />
          </svg>
          All projects
        </Link>
        <h1 id="plan-title" className="hero-title compose-title">
          {project.description}
        </h1>
        <p className="plan-place">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
            <circle cx="12" cy="10" r="2.25" />
          </svg>
          {project.region} · {project.address}
        </p>

        {project.planStatus === 'ready' && (
          <div className="plan-progress">
            <div className="plan-progress-top">
              <span className="plan-progress-count">
                {bookedCount} of {project.tasks.length} steps booked
              </span>
              <span className="plan-source">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  {project.planSource === 'llm' ? (
                    <path d="M12 4.5 13.6 9a1.5 1.5 0 0 0 .9.9l4.5 1.6-4.5 1.6a1.5 1.5 0 0 0-.9.9L12 18.5 10.4 14a1.5 1.5 0 0 0-.9-.9L5 11.5l4.5-1.6a1.5 1.5 0 0 0 .9-.9z" />
                  ) : (
                    <path d="M7 4h10v16H7zM10 8h4M10 12h4M10 16h2" />
                  )}
                </svg>
                {project.planSource === 'llm' ? 'Planned by AI' : 'Standard template'}
              </span>
            </div>
            <div
              className="meter"
              role="progressbar"
              aria-label="Steps booked"
              aria-valuemin={0}
              aria-valuemax={project.tasks.length}
              aria-valuenow={bookedCount}
            >
              <span style={{ transform: `scaleX(${progress})` }} />
            </div>
          </div>
        )}
      </section>

      {justBooked && (
        <div className="success-note plan-note" role="status">
          <p>
            {/* The time already ends in "a.m." or "p.m.", so no full stop after it. */}
            Visit requested: {justBooked.task.title} with {justBooked.contractor.name} on{' '}
            {formatDateTime(justBooked.slot.startsAt)} They have until{' '}
            {formatDateTime(justBooked.holdExpiresAt)} to confirm.
          </p>
          <p>
            {nextTask ? (
              <>
                Next step:{' '}
                <Link href={`/projects/${project.id}/tasks/${nextTask.id}`}>{nextTask.title}</Link>
              </>
            ) : (
              <>
                Every step has a visit requested. Follow them under{' '}
                <Link href="/bookings">Bookings</Link>.
              </>
            )}
          </p>
        </div>
      )}

      <section className="plan" aria-live="polite">
        <h2 className="plan-heading">Your plan</h2>
        {project.planStatus === 'pending' && (
          <div className="plan-card plan-pending">
            <span className="plan-spinner" aria-hidden="true" />
            <p>Working out the trades and the order. This takes a moment.</p>
          </div>
        )}
        {project.planStatus === 'failed' && (
          <div className="plan-card">
            <p>
              We could not build a plan from this description. Describe the work on the house or
              yard, then <Link href="/projects">start a new project</Link>.
            </p>
          </div>
        )}
        {project.planStatus === 'ready' && (
          <ol className="steps">
            {project.tasks.map((task, index) => {
              const booking = liveBooking(task.id);
              // Every open step looks the same; the one under the pointer or focus stands out.
              return (
                <li key={task.id} className={booking ? 'step step-booked' : 'step step-open'}>
                  <span className="step-dot" aria-hidden={booking ? undefined : true}>
                    {booking ? (
                      <svg viewBox="0 0 24 24" role="img" aria-label="Booked">
                        <path d="m6 12.5 4 4 8-9" />
                      </svg>
                    ) : (
                      index + 1
                    )}
                  </span>
                  <div className="step-main">
                    <div className="step-title">
                      <span className="visually-hidden">Step {index + 1}: </span>
                      {task.title}
                    </div>
                    <div className="step-meta">
                      <span className="trade-chip">{task.trade}</span>
                      {booking && (
                        <span>
                          {booking.contractor.name} · {formatDateTime(booking.slot.startsAt)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="step-action">
                    {booking ? (
                      <BookingBadge status={booking.status} />
                    ) : (
                      <Link
                        className="pill pill-light"
                        href={`/projects/${project.id}/tasks/${task.id}`}
                      >
                        Find a contractor
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="m9.5 6 6 6-6 6" />
                        </svg>
                      </Link>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </>
  );
}

export default function PlanPage() {
  return <RequireRole role="homeowner">{(session) => <Plan session={session} />}</RequireRole>;
}

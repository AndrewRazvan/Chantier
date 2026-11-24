'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { RequireRole } from '@/components/session';
import { BookingBadge, ErrorNote } from '@/components/status';
import type { Session } from '@/lib/api';
import { errorMessage } from '@/lib/format';
import { getProject, isLive, listBookings, type Booking, type Project } from '@/lib/chantier';

// The worker looks for new projects every 5 seconds, and the model takes a few more.
const POLL_MS = 1500;

function Plan(_: { session: Session }) {
  const { id } = useParams<{ id: string }>();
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

  return (
    <>
      <Link className="back" href="/projects">
        All projects
      </Link>
      <h1 className="page-title">{project.description}</h1>
      <p className="lead">
        {project.region} · {project.address}
      </p>

      <section aria-live="polite">
        <h2 style={{ marginBottom: 12 }}>Your plan</h2>
        {project.planStatus === 'pending' && (
          <p className="empty">Working out the trades and the order. This takes a moment.</p>
        )}
        {project.planStatus === 'failed' && (
          <p className="empty">
            We could not build a plan from this description. Describe the work on the house or
            yard, then <Link href="/projects">start a new project</Link>.
          </p>
        )}
        {project.planStatus === 'ready' && (
          <p className="row-meta" style={{ marginBottom: 12 }}>
            {project.planSource === 'llm'
              ? 'Planned by AI from your description.'
              : 'Planned from our standard template for this kind of job.'}
          </p>
        )}
        {project.planStatus === 'ready' && (
          <ol className="rows">
            {project.tasks.map((task, index) => {
              const booking = liveBooking(task.id);
              return (
                <li key={task.id}>
                  <span className="step-number">{index + 1}</span>
                  <div className="row-main">
                    <div className="row-title">{task.title}</div>
                    <div className="row-meta">Trade: {task.trade}</div>
                  </div>
                  <div className="row-actions">
                    {booking ? (
                      <BookingBadge status={booking.status} />
                    ) : (
                      <Link
                        className="button button-quiet"
                        href={`/projects/${project.id}/tasks/${task.id}`}
                      >
                        Find a contractor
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

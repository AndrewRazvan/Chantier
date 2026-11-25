'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RequireRole } from '@/components/session';
import { ErrorNote } from '@/components/status';
import type { Session } from '@/lib/api';
import { LANGUAGES, languageName } from '@/lib/catalog';
import { errorMessage, formatDateTime } from '@/lib/format';
import {
  createBooking,
  getProject,
  listOpenSlots,
  searchContractors,
  type Contractor,
  type Project,
  type Slot,
  type Task,
} from '@/lib/chantier';

interface Listing {
  contractor: Contractor;
  slots: Slot[];
}

function FindContractor(_: { session: Session }) {
  const router = useRouter();
  const { id, taskId } = useParams<{ id: string; taskId: string }>();
  const [project, setProject] = useState<Project | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [listings, setListings] = useState<Listing[]>([]);
  const [selected, setSelected] = useState<Slot | null>(null);
  const [note, setNote] = useState('');
  const [language, setLanguage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const current = await getProject(id);
    const currentTask = current.tasks.find((t) => t.id === taskId);
    if (!currentTask) {
      setError('This task could not be found.');
      return;
    }
    const contractors = await searchContractors(currentTask.trade, current.region, language);
    const loaded = await Promise.all(
      contractors.map(async (contractor) => ({
        contractor,
        slots: await listOpenSlots(contractor.id),
      })),
    );
    setProject(current);
    setTask(currentTask);
    setListings(loaded);
  }, [id, taskId, language]);

  useEffect(() => {
    load().catch((failure: unknown) => setError(errorMessage(failure)));
  }, [load]);

  async function book(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      await createBooking({
        slotId: selected.id,
        projectId: id,
        taskId,
        note,
      });
      router.push('/bookings');
    } catch (failure) {
      setError(errorMessage(failure));
      setSelected(null);
      setBusy(false);
      await load();
    }
  }

  if (!project || !task) return <ErrorNote message={error} />;

  return (
    <>
      <Link className="back" href={`/projects/${id}`}>
        Back to plan
      </Link>
      <h1 className="page-title">{task.title}</h1>
      <p className="lead">
        Choose a time for an on-site estimate in {project.region}. The contractor has 24 hours to
        confirm.
      </p>
      <ErrorNote message={error} />

      <div className="narrow" style={{ marginBottom: 24 }}>
        <label htmlFor="language">Language</label>
        <select id="language" value={language} onChange={(event) => setLanguage(event.target.value)}>
          <option value="">Any language</option>
          {LANGUAGES.map((code) => (
            <option key={code} value={code}>
              {languageName(code)}
            </option>
          ))}
        </select>
      </div>

      {listings.length === 0 && (
        <p className="empty">
          No {task.trade} contractors serve {project.region}
          {language ? ` in ${languageName(language)}` : ''} yet.
        </p>
      )}

      {listings.map(({ contractor, slots }) => (
        <section className="contractor" key={contractor.id}>
          <h2>{contractor.name}</h2>
          {contractor.trades && contractor.trades.length > 1 && (
            <p className="row-meta">Trades: {contractor.trades.join(', ')}</p>
          )}
          {contractor.languages && contractor.languages.length > 0 && (
            <p className="row-meta">Speaks {contractor.languages.map(languageName).join(', ')}</p>
          )}
          {slots.length === 0 ? (
            <p className="row-meta">No open times right now.</p>
          ) : (
            <div className="slot-list">
              {slots.map((slot) => (
                <button
                  type="button"
                  key={slot.id}
                  className="button button-quiet"
                  aria-pressed={selected?.id === slot.id}
                  onClick={() => setSelected(slot)}
                >
                  {formatDateTime(slot.startsAt)}
                </button>
              ))}
            </div>
          )}
          {selected?.contractorId === contractor.id && (
            <form className="booking-form" onSubmit={book}>
              <div>
                <label htmlFor="note">Note for the contractor (optional)</label>
                <textarea
                  id="note"
                  maxLength={500}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
              <button className="button" disabled={busy}>
                {busy ? 'Booking…' : `Book ${formatDateTime(selected.startsAt)}`}
              </button>
            </form>
          )}
        </section>
      ))}
    </>
  );
}

export default function FindContractorPage() {
  return (
    <RequireRole role="homeowner">{(session) => <FindContractor session={session} />}</RequireRole>
  );
}

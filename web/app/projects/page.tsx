'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { RequireRole } from '@/components/session';
import { ErrorNote } from '@/components/status';
import type { Session } from '@/lib/api';
import { errorMessage, formatDate } from '@/lib/format';
import { REGIONS } from '@/lib/catalog';
import { createProject, listProjects, type PlanStatus, type Project } from '@/lib/chantier';

const PLAN_LABELS: Record<PlanStatus, string> = {
  pending: 'Planning…',
  ready: 'Plan ready',
  failed: 'No plan',
};

function Projects(_: { session: Session }) {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [description, setDescription] = useState('');
  const [region, setRegion] = useState(REGIONS[0]!);
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listProjects()
      .then(setProjects)
      .catch((failure: unknown) => setError(errorMessage(failure)));
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const project = await createProject({ description, region, address });
      router.push(`/projects/${project.id}`);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <>
      <h1 className="page-title">What needs doing?</h1>
      <p className="lead">Describe the job and we&apos;ll work out the trades and the order.</p>
      <form onSubmit={submit}>
        <ErrorNote message={error} />
        <div>
          <label htmlFor="description">The job</label>
          <textarea
            id="description"
            required
            maxLength={2000}
            aria-describedby="description-help"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <span className="help" id="description-help">
            For example: redo my kitchen and move the sink to the island.
          </span>
        </div>
        <div className="field-row">
          <div>
            <label htmlFor="region">Region</label>
            <select
              id="region"
              value={region}
              onChange={(event) => setRegion(event.target.value)}
            >
              {REGIONS.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="address">Address</label>
            <input
              id="address"
              required
              autoComplete="street-address"
              aria-describedby="address-help"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
            <span className="help" id="address-help">
              Only shared with contractors you book.
            </span>
          </div>
        </div>
        <button className="button" disabled={busy}>
          {busy ? 'Saving…' : 'Build my plan'}
        </button>
      </form>

      <section className="section">
        <h2>Your projects</h2>
        {projects.length === 0 ? (
          <p className="empty">Nothing here yet. Your first plan will appear in this list.</p>
        ) : (
          <ul className="rows">
            {projects.map((project) => (
              <li key={project.id}>
                <div className="row-main">
                  <div className="row-title">
                    <Link href={`/projects/${project.id}`}>{project.description}</Link>
                  </div>
                  <div className="row-meta">
                    {project.region} · {formatDate(project.createdAt)} ·{' '}
                    {PLAN_LABELS[project.planStatus]}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export default function ProjectsPage() {
  return <RequireRole role="homeowner">{(session) => <Projects session={session} />}</RequireRole>;
}

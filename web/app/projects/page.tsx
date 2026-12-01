'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { JobPrompt } from '@/components/job-prompt';
import { RequireRole } from '@/components/session';
import { ErrorNote } from '@/components/status';
import type { Session } from '@/lib/api';
import { errorMessage, formatDate } from '@/lib/format';
import { REGIONS } from '@/lib/catalog';
import { clearDraft, readDraft } from '@/lib/draft';
import { createProject, listProjects, type PlanStatus, type Project } from '@/lib/chantier';

const PLAN_LABELS: Record<PlanStatus, string> = {
  pending: 'Planning…',
  ready: 'Plan ready',
  failed: 'No plan',
};

function Projects(_: { session: Session }) {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  // Rendered only in the browser (behind RequireRole), so the front page's draft can be read here.
  const [draft] = useState(readDraft);
  const [description, setDescription] = useState(draft?.description ?? '');
  const [region, setRegion] = useState(
    draft && REGIONS.includes(draft.region) ? draft.region : REGIONS[0]!,
  );
  const addressField = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listProjects()
      .then(setProjects)
      .catch((failure: unknown) => setError(errorMessage(failure)));
  }, []);

  // Coming from the front page, the job and region are filled in: the address is what's left.
  useEffect(() => {
    if (draft) addressField.current?.focus();
  }, [draft]);

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const project = await createProject({ description, region, address });
      clearDraft();
      router.push(`/projects/${project.id}`);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <>
      <section className="compose" aria-labelledby="compose-title">
        <div className="hero-wash compose-wash" aria-hidden="true" />
        <h1 id="compose-title" className="hero-title compose-title">
          What needs doing?
        </h1>
        <p className="hero-subtitle">Describe the job and we&apos;ll work out the trades and the order.</p>
        <div className="compose-error">
          <ErrorNote message={error} />
        </div>
        <JobPrompt
          description={description}
          onDescriptionChange={setDescription}
          region={region}
          onRegionChange={setRegion}
          onSubmit={submit}
          busy={busy}
          sendLabel="Build my plan"
        >
          <label className="prompt-address">
            <span className="visually-hidden">Address</span>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
              <circle cx="12" cy="10" r="2.25" />
            </svg>
            <input
              ref={addressField}
              required
              autoComplete="street-address"
              placeholder="Street address"
              aria-describedby="address-help"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </label>
        </JobPrompt>
        <p className="compose-help" id="address-help">
          Your address is only shared with contractors you book.
        </p>
      </section>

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

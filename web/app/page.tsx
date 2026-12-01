'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { JobPrompt } from '@/components/job-prompt';
import { useSession } from '@/components/session';
import { REGIONS } from '@/lib/catalog';
import { saveDraft } from '@/lib/draft';

function LogoMark() {
  return (
    <svg className="landing-logo-mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--accent)" />
      <path
        d="M21.5 11.2A7 7 0 1 0 21.5 20.8"
        fill="none"
        stroke="#fff"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function Home() {
  const session = useSession();
  const router = useRouter();
  const [description, setDescription] = useState('');
  const [region, setRegion] = useState(REGIONS[0]!);

  // Contractors do not plan jobs; their front page is the calendar.
  useEffect(() => {
    if (session?.role === 'contractor') router.replace('/contractor');
  }, [session, router]);

  function submit() {
    saveDraft({ description: description.trim(), region });
    router.push(session?.role === 'homeowner' ? '/projects' : '/login');
  }

  return (
    <div className="landing">
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-wash" aria-hidden="true" />

        <header className="landing-header">
          <Link className="landing-logo" href="/">
            <LogoMark />
            Chantier
          </Link>
          <nav className="landing-nav" aria-label="Main">
            <Link href="/register">For homeowners</Link>
            <Link href="/register?role=contractor">For contractors</Link>
          </nav>
          <div className="landing-actions">
            {session?.role === 'homeowner' ? (
              <Link className="pill pill-dark" href="/projects">
                Your projects
              </Link>
            ) : (
              <>
                <Link className="pill pill-light" href="/login">
                  Log in
                </Link>
                <Link className="pill pill-dark" href="/register">
                  Get started
                </Link>
              </>
            )}
          </div>
        </header>

        <div className="hero-body">
          <h1 id="hero-title" className="hero-title">
            Tell us what needs doing
          </h1>
          <p className="hero-subtitle">
            A renovation, a yard project or regular house work, planned trade by trade.
          </p>

          <JobPrompt
            description={description}
            onDescriptionChange={setDescription}
            region={region}
            onRegionChange={setRegion}
            onSubmit={submit}
          />
        </div>
      </section>
    </div>
  );
}

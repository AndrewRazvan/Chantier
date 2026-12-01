'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { homeFor } from '@/components/session';
import { ErrorNote } from '@/components/status';
import { signIn } from '@/lib/api';
import { readDraft } from '@/lib/draft';
import { errorMessage } from '@/lib/format';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState('');

  // The job typed on the front page, read after hydration because it lives in sessionStorage.
  useEffect(() => setJob(readDraft()?.description ?? ''), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const session = await signIn(email, password);
      router.replace(homeFor(session.role));
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <div className="narrow">
      <h1 className="page-title">Sign in</h1>
      <p className="lead">
        {job
          ? 'Sign in, or create an account, and we\'ll plan your job.'
          : 'Plan a job around the house and book the right contractors.'}
      </p>
      {job && <blockquote className="draft-note">{job}</blockquote>}
      <form onSubmit={submit}>
        <ErrorNote message={error} />
        <div>
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <div>
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        <button className="button" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="alt-action">
        New to Chantier? <Link href="/register">Create an account</Link>
      </p>
    </div>
  );
}

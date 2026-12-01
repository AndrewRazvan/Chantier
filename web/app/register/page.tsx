'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { homeFor } from '@/components/session';
import { ErrorNote } from '@/components/status';
import { signUp, type Role } from '@/lib/api';
import { errorMessage } from '@/lib/format';
import { readDraft } from '@/lib/draft';
import { LANGUAGES, REGIONS, TRADES, languageName } from '@/lib/catalog';

export default function RegisterPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('homeowner');
  const [companyName, setCompanyName] = useState('');
  const [trade, setTrade] = useState(TRADES[0]!);
  const [regions, setRegions] = useState<string[]>([]);
  const [languages, setLanguages] = useState<string[]>([]);
  const [otherTrades, setOtherTrades] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState('');

  // Read after hydration: the job lives in sessionStorage, the role in the query string.
  useEffect(() => {
    setJob(readDraft()?.description ?? '');
    if (new URLSearchParams(window.location.search).get('role') === 'contractor') {
      setRole('contractor');
    }
  }, []);

  function toggleOtherTrade(name: string) {
    setOtherTrades((current) =>
      current.includes(name) ? current.filter((t) => t !== name) : [...current, name],
    );
  }

  function toggleLanguage(code: string) {
    setLanguages((current) =>
      current.includes(code) ? current.filter((c) => c !== code) : [...current, code],
    );
  }

  function toggleRegion(region: string) {
    setRegions((current) =>
      current.includes(region) ? current.filter((r) => r !== region) : [...current, region],
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (role === 'contractor' && regions.length === 0) {
      setError('Choose at least one region you serve.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const contractor =
        role === 'contractor'
          ? { companyName, trade, trades: [trade, ...otherTrades.filter((t) => t !== trade)], regions, languages }
          : undefined;
      const session = await signUp(email, password, role, contractor);
      router.replace(homeFor(session.role));
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <div className="narrow">
      <h1 className="page-title">Create an account</h1>
      <p className="lead">Homeowners plan and book. Contractors publish their availability.</p>
      {job && role === 'homeowner' && <blockquote className="draft-note">{job}</blockquote>}
      <form onSubmit={submit}>
        <ErrorNote message={error} />
        <fieldset>
          <legend>I am a</legend>
          <label className="radio">
            <input
              type="radio"
              name="role"
              checked={role === 'homeowner'}
              onChange={() => setRole('homeowner')}
            />
            Homeowner
          </label>
          <label className="radio">
            <input
              type="radio"
              name="role"
              checked={role === 'contractor'}
              onChange={() => setRole('contractor')}
            />
            Contractor
          </label>
        </fieldset>
        {role === 'contractor' && (
          <>
            <div>
              <label htmlFor="company">Company name</label>
              <input
                id="company"
                required
                minLength={2}
                maxLength={120}
                autoComplete="organization"
                value={companyName}
                onChange={(event) => setCompanyName(event.target.value)}
              />
            </div>
            <div>
              <label htmlFor="trade">Main trade</label>
              <select id="trade" value={trade} onChange={(event) => setTrade(event.target.value)}>
                {TRADES.map((name) => (
                  <option key={name} value={name}>
                    {name[0]!.toUpperCase() + name.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <fieldset>
              <legend>Other trades you offer (optional)</legend>
              <div className="check-grid">
                {TRADES.filter((name) => name !== trade).map((name) => (
                  <label className="radio" key={name}>
                    <input
                      type="checkbox"
                      checked={otherTrades.includes(name)}
                      onChange={() => toggleOtherTrade(name)}
                    />
                    {name[0]!.toUpperCase() + name.slice(1)}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Regions you serve</legend>
              <div className="check-grid">
                {REGIONS.map((region) => (
                  <label className="radio" key={region}>
                    <input
                      type="checkbox"
                      checked={regions.includes(region)}
                      onChange={() => toggleRegion(region)}
                    />
                    {region}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Languages you work in (optional)</legend>
              <div className="check-grid">
                {LANGUAGES.map((code) => (
                  <label className="radio" key={code}>
                    <input
                      type="checkbox"
                      checked={languages.includes(code)}
                      onChange={() => toggleLanguage(code)}
                    />
                    {languageName(code)}
                  </label>
                ))}
              </div>
            </fieldset>
          </>
        )}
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
            autoComplete="new-password"
            required
            minLength={12}
            maxLength={128}
            aria-describedby="password-help"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <span className="help" id="password-help">
            At least 12 characters.
          </span>
        </div>
        <button className="button" disabled={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p className="alt-action">
        Already registered? <Link href="/login">Sign in</Link>
      </p>
    </div>
  );
}

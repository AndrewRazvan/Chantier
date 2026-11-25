'use client';

import { useState, type FormEvent } from 'react';
import { ErrorNote } from '@/components/status';
import type { ContractorProfile } from '@/lib/api';
import { LANGUAGES, REGIONS, TRADES, languageName } from '@/lib/catalog';
import { updateMyProfile } from '@/lib/chantier';
import { errorMessage } from '@/lib/format';

const capitalise = (name: string) => name[0]!.toUpperCase() + name.slice(1);

function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

interface Props {
  profile: ContractorProfile;
  onSaved(profile: ContractorProfile): void;
  onCancel(): void;
}

/** Edits the signed-in contractor's trades, regions and languages (API 0.4.0). */
export function ProfileEditor({ profile, onSaved, onCancel }: Props) {
  const [trades, setTrades] = useState(profile.trades ?? [profile.trade]);
  const [regions, setRegions] = useState(profile.regions);
  const [languages, setLanguages] = useState(profile.languages ?? []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (trades.length === 0) return setError('Choose at least one trade.');
    if (regions.length === 0) return setError('Choose at least one region you serve.');
    setBusy(true);
    setError('');
    try {
      // The API keeps the main trade while it is listed, else the first listed becomes main.
      const main = trades.includes(profile.trade) ? [profile.trade] : [];
      const others = TRADES.filter((name) => trades.includes(name) && name !== profile.trade);
      onSaved(await updateMyProfile({ trades: [...main, ...others], regions, languages }));
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <form className="profile-editor" onSubmit={save} aria-label="Edit your profile">
      <ErrorNote message={error} />
      <fieldset>
        <legend>Trades you offer</legend>
        <span className="help">
          Untick your main trade and the first one ticked becomes your main trade.
        </span>
        <div className="check-grid">
          {TRADES.map((name) => (
            <label className="radio" key={name}>
              <input type="checkbox" checked={trades.includes(name)} onChange={() => setTrades(toggle(trades, name))} />
              {capitalise(name)}
              {name === profile.trade && <span className="row-meta"> (main)</span>}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Regions you serve</legend>
        <div className="check-grid">
          {REGIONS.map((region) => (
            <label className="radio" key={region}>
              <input type="checkbox" checked={regions.includes(region)} onChange={() => setRegions(toggle(regions, region))} />
              {region}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Languages you work in</legend>
        <div className="check-grid">
          {LANGUAGES.map((code) => (
            <label className="radio" key={code}>
              <input type="checkbox" checked={languages.includes(code)} onChange={() => setLanguages(toggle(languages, code))} />
              {languageName(code)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="publish-panel-actions">
        <button className="button" disabled={busy}>
          {busy ? 'Saving…' : 'Save profile'}
        </button>
        <button type="button" className="button button-quiet" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

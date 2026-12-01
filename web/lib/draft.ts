/**
 * The job a visitor typed on the front page, kept for this tab while they sign in or sign up,
 * then used to fill in the new-project form.
 */
export interface Draft {
  description: string;
  region: string;
}

const KEY = 'chantier.draft';

export function saveDraft(draft: Draft): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // Storage can be unavailable (private mode); the visitor just types the job again.
  }
}

export function readDraft(): Draft | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as Draft).description === 'string' &&
      typeof (value as Draft).region === 'string'
    ) {
      return value as Draft;
    }
  } catch {
    // Fall through: a draft we cannot read is no draft.
  }
  return null;
}

export function clearDraft(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

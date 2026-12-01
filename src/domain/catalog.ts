/** The trades and regions Chantier supports. The contract lists the same values. */
export const TRADES: readonly string[] = [
  'demolition',
  'plumbing',
  'electrical',
  'drywall',
  'finishing',
  'grading',
  'patio',
  'landscaping',
  'junk removal',
  'painting',
  'cleaning',
];

export const REGIONS: readonly string[] = ['Montréal', 'Laval', 'Longueuil', 'Québec'];

/**
 * An ISO 639-1 language code, such as `fr` or `en`. A pattern rather than a list, like the
 * contract, so supporting another language never needs a code or contract change.
 */
export const LANGUAGE_CODE = /^[a-z]{2}$/;
export const MAX_LANGUAGES = 10;

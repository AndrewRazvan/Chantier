/** The regions and trades the API accepts. The contract lists the same values. */
export const REGIONS = ['Montréal', 'Laval', 'Longueuil', 'Québec'];

export const TRADES = [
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

/**
 * Languages offered in the forms, as ISO 639-1 codes: a sample for the test front end, not a rule.
 * The seed contractors speak fr, en, es, ar, pt and it. The API accepts any two-letter code.
 */
export const LANGUAGES = ['fr', 'en', 'es', 'ar', 'zh', 'pt', 'it'];

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });

/** `fr` becomes `French`; an unknown code is shown as is. */
export const languageName = (code: string) => languageNames.of(code) ?? code;

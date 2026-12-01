'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { REGIONS } from '@/lib/catalog';

/** Endings for the typed placeholder: "Ask Chantier to plan …". */
const PLACEHOLDERS = [
  'my kitchen redo, with the sink moved to the island…',
  'a paver patio and a level backyard…',
  'drywall and paint for the basement…',
  'a deep clean before we move out…',
];

/** Filled in by the example button. Each one matches a plan template, so it plans without the LLM too. */
const EXAMPLES = [
  'Redo my kitchen and move the sink to the island',
  'Level the backyard and lay a paver patio',
  'Finish the basement with new drywall and paint',
  'Renovate the bathroom and replace the shower',
  'Deep clean the apartment and haul away the junk before we move out',
];

const PREFIX = 'Ask Chantier to plan ';

/** Types each placeholder out and erases it, like a person typing. Still when motion is reduced. */
function useTypedPlaceholder(active: boolean): string {
  const [text, setText] = useState(PREFIX + PLACEHOLDERS[0]);

  useEffect(() => {
    if (!active || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let index = 0;
    let length = 0;
    let erasing = false;
    let timer: ReturnType<typeof setTimeout>;

    const step = () => {
      const target = PLACEHOLDERS[index]!;
      if (!erasing && length < target.length) {
        length += 1;
        timer = setTimeout(step, 45);
      } else if (!erasing) {
        erasing = true;
        timer = setTimeout(step, 1800);
      } else if (length > 0) {
        length -= 1;
        timer = setTimeout(step, 18);
      } else {
        erasing = false;
        index = (index + 1) % PLACEHOLDERS.length;
        timer = setTimeout(step, 300);
      }
      setText(PREFIX + target.slice(0, length));
    };

    setText(PREFIX);
    timer = setTimeout(step, 600);
    return () => clearTimeout(timer);
  }, [active]);

  return text;
}

/**
 * The job box shared by the front page and the projects page: a growing text area, an example
 * button, a region menu and a send button. `children` go in the bottom bar (the address field).
 */
export function JobPrompt({
  description,
  onDescriptionChange,
  region,
  onRegionChange,
  onSubmit,
  busy = false,
  sendLabel = 'Plan this job',
  children,
}: {
  description: string;
  onDescriptionChange: (value: string) => void;
  region: string;
  onRegionChange: (value: string) => void;
  onSubmit: () => void;
  busy?: boolean;
  sendLabel?: string;
  children?: ReactNode;
}) {
  const [exampleIndex, setExampleIndex] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const placeholder = useTypedPlaceholder(description === '');
  const ready = description.trim() !== '' && !busy;

  // Grow the box with the text, up to the cap set in CSS.
  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [description]);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends, Shift+Enter starts a new line, and Enter while composing (IME) is left alone.
    // requestSubmit runs the browser's checks, so an empty required address is pointed out.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (ready) event.currentTarget.form?.requestSubmit();
    }
  }

  function fillExample() {
    onDescriptionChange(EXAMPLES[exampleIndex]!);
    setExampleIndex((exampleIndex + 1) % EXAMPLES.length);
    field.current?.focus();
  }

  return (
    <form
      className="prompt"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSubmit();
      }}
    >
      <label className="visually-hidden" htmlFor="job">
        Describe the job
      </label>
      <textarea
        ref={field}
        id="job"
        className="prompt-input"
        rows={1}
        required
        maxLength={2000}
        placeholder={placeholder}
        value={description}
        onChange={(event) => onDescriptionChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="prompt-bar">
        <button
          type="button"
          className="prompt-round"
          aria-label="Fill in an example job"
          title="Fill in an example job"
          onClick={fillExample}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 4.5 13.6 9a1.5 1.5 0 0 0 .9.9l4.5 1.6-4.5 1.6a1.5 1.5 0 0 0-.9.9L12 18.5 10.4 14a1.5 1.5 0 0 0-.9-.9L5 11.5l4.5-1.6a1.5 1.5 0 0 0 .9-.9z" />
          </svg>
        </button>
        {children}
        <div className="prompt-tools">
          <label className="prompt-region">
            <span className="visually-hidden">Region</span>
            <select value={region} onChange={(event) => onRegionChange(event.target.value)}>
              {REGIONS.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m7 10 5 5 5-5" />
            </svg>
          </label>
          <button
            type="submit"
            className="prompt-send"
            aria-label={busy ? 'Saving' : sendLabel}
            title={sendLabel}
            disabled={!ready}
          >
            {busy ? (
              <span className="prompt-spinner" aria-hidden="true" />
            ) : (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 19V5M6 11l6-6 6 6" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </form>
  );
}

import { type ReactNode, useEffect, useRef, useState } from 'react';


import type { Role } from '../server/schema.ts';

export const ROLE_NAMES: Record<Role, string> = { instructor: 'Instructor', ta: 'TA', student: 'Student' };

export const Loading = () => <p className="muted" role="status">Loading…</p>;

export function ErrorText({ error }: { error: { message: string } | null }) {
  if (!error) return null;
  let { message } = error;
  // Input validation errors arrive as a JSON list.
  try {
    const issues = JSON.parse(message) as { message: string }[];
    if (Array.isArray(issues)) message = issues.map((i) => i.message).join(' ');
  } catch { /* It was already plain text. */ }
  return <p className="error" role="alert">{message}</p>;
}

let firstPage = true;

/** The page's main heading. Moving between pages moves focus here, so screen readers announce the new page. */
export function PageTitle({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${children} – Check-in`;
  }, [children]);
  useEffect(() => {
    if (!firstPage) heading.current?.focus();
    firstPage = false;
  }, []);
  return <h1 ref={heading} tabIndex={-1}>{children}</h1>;
}

/** A button that asks for a reason before doing something that is recorded. */
export function ReasonButton({ label, prompt, busy, onConfirm }: {
  label: string; prompt: string; busy: boolean; onConfirm(reason: string): void;
}) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" onClick={() => setOpen(true)}>{label}</button>;
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      onConfirm(String(new FormData(e.currentTarget).get('reason')));
      setOpen(false);
    }}>
      <label>{prompt}<input name="reason" required maxLength={500} autoFocus /></label>
      <button className="primary" disabled={busy}>{label}</button>
      <button type="button" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}

/** A scrolling table. It can take focus so that keyboard users can scroll it on narrow screens. */
export function Table({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label={label}>
      <table>
        <thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

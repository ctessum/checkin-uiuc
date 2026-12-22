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

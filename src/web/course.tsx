import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useState } from 'react';
import { NavLink, Route, Routes, useParams } from 'react-router';

import type { Role } from '../server/schema.ts';
import { api, queryClient } from './api.ts';
import { MyCode } from './check-in.tsx';
import { ExamList, ExamPage, MyScores } from './exams.tsx';
import { SessionPage } from './session.tsx';
import { ErrorText, Loading, PageTitle, ROLE_NAMES, Table } from './ui.tsx';

export function CoursePage() {
  const courseId = Number(useParams().courseId);
  const course = useQuery(api.courses.get.queryOptions({ courseId }));
  if (course.isPending) return <Loading />;
  if (course.error) return <ErrorText error={course.error} />;
  const { name, term, role } = course.data;
  const canEdit = role === 'instructor';
  const subtitle = <p className="muted">{term} · {ROLE_NAMES[role]}</p>;
  if (role === 'student') return <><PageTitle>{name}</PageTitle>{subtitle}<MyCode courseId={courseId} /><MyScores courseId={courseId} /></>;
  const section = (body: ReactNode) => <><PageTitle>{name}</PageTitle>{subtitle}{body}</>;
  return (
    <>
      <nav aria-label="Course">
        <NavLink to={`/courses/${courseId}`} end>Exams</NavLink>
        <NavLink to={`/courses/${courseId}/roster`}>Roster</NavLink>
        {canEdit && <NavLink to={`/courses/${courseId}/history`}>History</NavLink>}
      </nav>
      <Routes>
        <Route index element={section(<ExamList courseId={courseId} canEdit={canEdit} />)} />
        <Route path="exams/:examId" element={<ExamPage courseId={courseId} canEdit={canEdit} />} />
        <Route path="sessions/:sessionId" element={<SessionPage />} />
        <Route path="roster" element={section(<Roster courseId={courseId} canEdit={canEdit} />)} />
        {canEdit && <Route path="history" element={section(<History courseId={courseId} />)} />}
        <Route path="*" element={<PageTitle>Page not found</PageTitle>} />
      </Routes>
    </>
  );
}

function Roster({ courseId, canEdit }: { courseId: number; canEdit: boolean }) {
  const roster = useQuery(api.roster.list.queryOptions({ courseId }));
  const setRole = useMutation(api.roster.setRole.mutationOptions());
  const remove = useMutation(api.roster.remove.mutationOptions());
  const [search, setSearch] = useState('');
  const busy = setRole.isPending || remove.isPending;
  const words = search.toLowerCase().split(/\s+/);
  const shown = roster.data?.filter((p) => words.every((w) => `${p.name ?? ''} ${p.upn} ${p.uin ?? ''}`.toLowerCase().includes(w)));
  return (
    <>
      {canEdit && <><ImportRoster courseId={courseId} /><AddPerson courseId={courseId} /></>}
      <h2>People</h2>
      <label>Search<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      <ErrorText error={roster.error ?? setRole.error ?? remove.error} />
      {roster.isPending && <Loading />}
      <Table label="People" head={canEdit ? ['Name', 'Login', 'UIN', 'Role', 'Actions'] : ['Name', 'Login', 'Role']}>
            {shown?.map((p) => (
              <tr key={p.id} className={p.active ? undefined : 'muted'}>
                <td>{p.name ?? '—'}</td>
                <td>{p.upn}</td>
                {canEdit && <td>{p.uin ?? '—'}</td>}
                <td>
                  {canEdit && p.active ? (
                    <select aria-label={`Role for ${p.upn}`} value={p.role} disabled={busy}
                      onChange={(e) => setRole.mutate({ courseId, upn: p.upn, role: e.target.value as Role })}>
                      {Object.entries(ROLE_NAMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  ) : p.active ? ROLE_NAMES[p.role] : 'Removed'}
                </td>
                {canEdit && (
                  <td>
                    {p.active
                      ? <button disabled={busy} aria-label={`Remove ${p.upn}`} onClick={() => remove.mutate({ courseId, enrollmentId: p.id })}>Remove</button>
                      : <button disabled={busy} aria-label={`Restore ${p.upn} as student`} onClick={() => setRole.mutate({ courseId, upn: p.upn, role: 'student' })}>Restore as student</button>}
                  </td>
                )}
              </tr>
            ))}
      </Table>
      {shown?.length === 0 && <p>No one matches.</p>}
    </>
  );
}

function AddPerson({ courseId }: { courseId: number }) {
  const add = useMutation(api.roster.setRole.mutationOptions());
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    add.mutate({ courseId, upn: String(data.get('upn')), role: data.get('role') as Role }, { onSuccess: () => form.reset() });
  };
  return (
    <section className="panel">
      <h2>Add one person</h2>
      <form onSubmit={submit}>
        <label>NetID<input name="upn" required autoCapitalize="none" autoComplete="off" /></label>
        <label>Role
          <select name="role" defaultValue="ta">
            {Object.entries(ROLE_NAMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button disabled={add.isPending}>Add</button>
      </form>
      <ErrorText error={add.error} />
    </section>
  );
}

const CHANGE_NAMES = { add: 'Add', restore: 'Restore', update: 'Update', remove: 'Remove' };

function ImportRoster({ courseId }: { courseId: number }) {
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [removeMissing, setRemoveMissing] = useState(false);
  // A preview changes nothing, so there is nothing to refresh after it.
  const preview = useMutation(api.roster.preview.mutationOptions({ onSuccess: () => {} }));
  const apply = useMutation(api.roster.import.mutationOptions({
    onSuccess: async () => { setFile(null); preview.reset(); await queryClient.invalidateQueries(); },
  }));
  const review = (csv: string, remove: boolean) => {
    apply.reset();
    preview.mutate({ courseId, csv, removeMissing: remove });
  };
  const plan = preview.data;
  return (
    <section className="panel">
      <h2>Import students</h2>
      <p className="muted">Choose a CSV file with a NetID, UID or email column. UIN and name columns are optional. You can review the changes before anything is saved.</p>
      <div className="row">
        <label>CSV file
          <input type="file" accept=".csv,text/csv" onChange={async (e) => {
            const input = e.currentTarget;
            const chosen = input.files?.[0];
            if (!chosen) return;
            const csv = await chosen.text();
            input.value = '';
            setFile({ name: chosen.name, csv });
            review(csv, removeMissing);
          }} />
        </label>
        <label className="check">
          <input type="checkbox" checked={removeMissing} onChange={(e) => {
            setRemoveMissing(e.target.checked);
            if (file) review(file.csv, e.target.checked);
          }} />
          Remove students who are not in the file
        </label>
      </div>
      <ErrorText error={preview.error ?? apply.error} />
      {apply.data && <p role="status">Imported. {apply.data.changed} changed.</p>}
      {preview.isPending && <Loading />}
      {file && plan && (
        <>
          <h2>Review {file.name}</h2>
          {plan.errors.length > 0 && (
            <div className="error" role="alert">
              <p>Nothing can be imported until these are fixed:</p>
              <ul>{plan.errors.map((e, i) => <li key={i}>{e.line && `Line ${e.line}: `}{e.message}</li>)}</ul>
            </div>
          )}
          {plan.staff.length > 0 && <p>Already course staff, so left alone: {plan.staff.join(', ')}</p>}
          {!removeMissing && plan.missing.length > 0 && <p>Not in the file, but staying in the course: {plan.missing.join(', ')}</p>}
          <p>{plan.changes.length} to change, {plan.unchanged} already up to date.</p>
          {plan.changes.length > 0 && (
            <Table label="Changes" head={['Change', 'Login', 'Name', 'UIN']}>{plan.changes.map((c) => <tr key={c.upn}><td>{CHANGE_NAMES[c.kind]}</td><td>{c.upn}</td><td>{c.name ?? '—'}</td><td>{c.uin ?? '—'}</td></tr>)}</Table>
          )}
          <div className="row">
            <button className="primary" disabled={apply.isPending || plan.errors.length > 0 || plan.changes.length === 0}
              onClick={() => apply.mutate({ courseId, csv: file.csv, removeMissing, fingerprint: plan.fingerprint })}>Apply changes</button>
            <button onClick={() => { setFile(null); preview.reset(); apply.reset(); }}>Cancel</button>
          </div>
        </>
      )}
    </section>
  );
}

function History({ courseId }: { courseId: number }) {
  const [before, setBefore] = useState<number>();
  const events = useQuery(api.audit.list.queryOptions({ courseId, before }));
  if (events.isPending) return <Loading />;
  if (events.error) return <ErrorText error={events.error} />;
  return (
    <>
      <h2>History</h2>
      <Table label="History" head={['When', 'Who', 'What', 'Details']}>
            {events.data.map((e) => (
              <tr key={e.id}>
                <td>{new Date(e.at).toLocaleString()}</td><td>{e.actor}</td><td>{ACTIONS[e.action] ?? e.action}</td>
                <td>{describe(e.detail)}</td>
              </tr>
            ))}
          </Table>
      {events.data.length === 0 && <p>Nothing here yet.</p>}
      <div className="row">
        {before && <button onClick={() => setBefore(undefined)}>Newest</button>}
        {events.data.length === 100 && <button onClick={() => setBefore(events.data.at(-1)!.id)}>Older</button>}
      </div>
    </>
  );
}

const ACTIONS: Record<string, string> = {
  'course.create': 'Created the course', 'roster.import': 'Imported students',
  'exam.create': 'Created an exam', 'exam.edit': 'Edited an exam', 'exam.status': 'Changed an exam\'s status', 'exam.export': 'Exported scores',
  'session.start': 'Started an exam', 'session.finish': 'Finished an exam', 'session.redraw': 'Swapped a question',
  'session.void': 'Voided an exam', 'session.change_score': 'Changed a score after finishing',
  'roster.set_role': 'Set a role', 'roster.remove': 'Removed someone',
};

const describe = (detail: Record<string, unknown>) =>
  Object.entries(detail)
    .filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
    .join('; ');

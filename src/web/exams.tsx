import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router';

import type { RouterOutputs } from '../server/router.ts';
import type { ExamStatus } from '../server/schema.ts';
import type { ExamContent } from '../shared/score.ts';
import { api } from './api.ts';
import { CheckIn } from './check-in.tsx';
import { ErrorText, Loading, PageTitle, Table } from './ui.tsx';

type Exam = RouterOutputs['exams']['get'];
const STATUS: Record<ExamStatus, string> = { draft: 'Draft', open: 'Open', released: 'Scores released' };

export function ExamList({ courseId, canEdit }: { courseId: number; canEdit: boolean }) {
  const exams = useQuery(api.exams.list.queryOptions({ courseId }));
  const navigate = useNavigate();
  const create = useMutation(api.exams.create.mutationOptions({ onSuccess: ({ id }) => navigate(`/courses/${courseId}/exams/${id}`) }));
  return (
    <>
      <h2>Oral exams</h2>
      <ErrorText error={exams.error} />
      {exams.isPending && <Loading />}
      {exams.data?.length === 0 && <p>No exams yet.</p>}
      <ul className="list">
        {exams.data?.map((e) => <li key={e.id}><Link to={`/courses/${courseId}/exams/${e.id}`}>{e.title}</Link> <span className="muted">{STATUS[e.status]}</span></li>)}
      </ul>
      {canEdit && (
        <form onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          create.mutate({ courseId, title: String(new FormData(e.currentTarget).get('title')) });
        }}>
          <label>New exam title<input name="title" required maxLength={200} /></label>
          <button className="primary" disabled={create.isPending}>Create exam</button>
        </form>
      )}
      <ErrorText error={create.error} />
    </>
  );
}

export function ExamPage({ courseId, canEdit }: { courseId: number; canEdit: boolean }) {
  const examId = Number(useParams().examId);
  const exam = useQuery(api.exams.get.queryOptions({ courseId, examId }, { refetchOnWindowFocus: false }));
  if (exam.isPending) return <Loading />;
  if (exam.error) return <ErrorText error={exam.error} />;
  const { data } = exam;
  return (
    <>
      <PageTitle>{data.title}</PageTitle>
      <p className="muted">{STATUS[data.status]} · {data.max} points</p>
      {data.status === 'draft' && canEdit && <ExamEditor key={data.version} courseId={courseId} exam={data} />}
      {data.status === 'draft' && !canEdit && <p>This exam is not open yet.</p>}
      {data.status === 'open' && <CheckIn courseId={courseId} examId={examId} />}
      {data.status !== 'draft' && <><Sessions courseId={courseId} exam={data} canEdit={canEdit} /><Outline exam={data} /></>}
    </>
  );
}

function StatusButton({ courseId, examId, to, primary, disabled, children }: {
  courseId: number; examId: number; to: ExamStatus; primary?: boolean; disabled?: boolean; children: string;
}) {
  const setStatus = useMutation(api.exams.setStatus.mutationOptions());
  return (
    <div>
      <button type="button" className={primary ? 'primary' : undefined} disabled={disabled || setStatus.isPending}
        onClick={() => setStatus.mutate({ courseId, examId, status: to })}>{children}</button>
      <ErrorText error={setStatus.error} />
    </div>
  );
}

function Sessions({ courseId, exam, canEdit }: { courseId: number; exam: Exam; canEdit: boolean }) {
  const sessions = useQuery(api.exams.sessions.queryOptions({ courseId, examId: exam.id }));
  const download = useMutation(api.exams.exportCsv.mutationOptions({
    onSuccess: ({ filename, csv }) => {
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      Object.assign(document.createElement('a'), { href: url, download: filename }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  }));
  const ids = { courseId, examId: exam.id };
  return (
    <>
      <h2>Students examined</h2>
      <ErrorText error={sessions.error} />
      {sessions.data?.length === 0 && <p>No one yet.</p>}
      {sessions.data && sessions.data.length > 0 && (
        <Table label="Students examined" head={['Student', 'Status', 'Score']}>
          {sessions.data.map((s) => (
            <tr key={s.id}>
              <td>{s.canOpen ? <Link to={`/courses/${courseId}/sessions/${s.id}`}>{s.name ?? s.upn}</Link> : s.name ?? s.upn}</td>
              <td>{s.finishedAt ? 'Finished' : 'In progress'}</td>
              <td>{s.score === null ? '—' : `${s.score} of ${s.max}`}</td>
            </tr>
          ))}
        </Table>
      )}
      {canEdit && (
        <div className="row">
          {exam.status === 'open' && <StatusButton {...ids} to="released" primary>Release scores to students</StatusButton>}
          {exam.status === 'open' && sessions.data?.length === 0 && <StatusButton {...ids} to="draft">Back to editing</StatusButton>}
          {exam.status === 'released' && <button className="primary" disabled={download.isPending} onClick={() => download.mutate(ids)}>Download for Canvas</button>}
          {exam.status === 'released' && <StatusButton {...ids} to="open">Hide scores and reopen</StatusButton>}
        </div>
      )}
      <ErrorText error={download.error} />
    </>
  );
}

function Outline({ exam }: { exam: Exam }) {
  return (
    <details>
      <summary>Questions and rubrics</summary>
      {exam.topics.map((topic) => (
        <section key={topic.id}>
          <h3>{topic.name}</h3>
          <p className="muted">Each student gets {topic.draw} of {topic.questions.length}, worth {topic.points} points each.</p>
          <ul>
            {topic.questions.map((q) => (
              <li key={q.id}>{q.title}{q.qid && ` (${q.qid})`}
                <ul>{q.rubric.map((r) => <li key={r.id}>{r.description} ({r.points > 0 && '+'}{r.points})</li>)}</ul>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </details>
  );
}

type Topic = ExamContent['topics'][number];
type Question = Topic['questions'][number];
const newQuestion = (points: number): Question => ({ title: '', qid: null, prompt: '', rubric: [{ description: 'Complete answer', points }] });

/** Returns a copy of the list with one item changed, or taken out when `item` is null. */
const put = <T,>(list: T[], index: number, item: T | null) => list.flatMap((old, i) => (i === index ? item ?? [] : [old])) as T[];

function ExamEditor({ courseId, exam }: { courseId: number; exam: Exam }) {
  const [content, setContent] = useState<ExamContent>(() => ({
    title: exam.title,
    topics: exam.topics.map(({ id: _id, questions, ...topic }) => ({
      ...topic,
      questions: questions.map(({ id: _q, rubric, ...q }) => ({ ...q, rubric: rubric.map(({ id: _r, ...r }) => r) })),
    })),
  }));
  const [dirty, setDirty] = useState(false);
  const change = (next: ExamContent) => { setContent(next); setDirty(true); };
  const setTopic = (index: number, topic: Topic | null) => change({ ...content, topics: put(content.topics, index, topic) });
  const save = useMutation(api.exams.save.mutationOptions());
  const bank = useQuery(api.exams.questionBank.queryOptions({ courseId }, { staleTime: 60_000, retry: false }));

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [dirty]);
  const blocker = useBlocker(dirty);

  return (
    <form className="editor" onSubmit={(e) => {
      e.preventDefault();
      save.mutate({ courseId, examId: exam.id, version: exam.version, content });
    }}>
      <label>Exam title<input required maxLength={200} value={content.title} onChange={(e) => change({ ...content, title: e.target.value })} /></label>
      {bank.data === null && <p>The PrairieLearn question service is not running, so questions can only use written prompts.</p>}
      <ErrorText error={bank.error} />
      <datalist id="question-bank">{bank.data?.map((q) => <option key={q.qid} value={q.qid}>{q.title}</option>)}</datalist>

      {content.topics.map((topic, t) => (
        <fieldset key={t} className="panel">
          <legend>Topic {t + 1}</legend>
          <div className="row">
            <label className="grow">Name<input required maxLength={200} value={topic.name} onChange={(e) => setTopic(t, { ...topic, name: e.target.value })} /></label>
            <label>Questions per student<Num min={1} max={20} step={1} value={topic.draw} onChange={(draw) => setTopic(t, { ...topic, draw })} /></label>
            <label>Points for each<Num min={0.01} max={1000} value={topic.points} onChange={(points) => setTopic(t, { ...topic, points })} /></label>
          </div>
          {topic.questions.map((q, i) => (
            <QuestionEditor key={i} label={`Question ${i + 1}`} question={q} titles={bank.data}
              onChange={(next) => setTopic(t, { ...topic, questions: put(topic.questions, i, next) })} />
          ))}
          <div className="row">
            <button type="button" onClick={() => setTopic(t, { ...topic, questions: [...topic.questions, newQuestion(topic.points)] })}>Add question</button>
            <button type="button" onClick={() => setTopic(t, null)}>Remove topic {t + 1}</button>
          </div>
        </fieldset>
      ))}
      <button type="button" onClick={() => change({ ...content, topics: [...content.topics, { name: '', draw: 1, points: 10, questions: [newQuestion(10)] }] })}>Add topic</button>

      <div className="row">
        <button className="primary" disabled={!dirty || save.isPending}>Save draft</button>
        <StatusButton courseId={courseId} examId={exam.id} to="open" disabled={dirty || exam.problems.length > 0}>Open exam</StatusButton>
        <span role="status">{dirty ? 'Unsaved changes.' : 'Saved.'}</span>
      </div>
      <ErrorText error={save.error} />
      {!dirty && exam.problems.length > 0 && <><p>Before this exam can open:</p><ul>{exam.problems.map((p) => <li key={p}>{p}</li>)}</ul></>}
      {blocker.state === 'blocked' && (
        <div className="panel" role="alert">
          <p>You have unsaved changes.</p>
          <div className="row">
            <button type="button" className="primary" autoFocus onClick={() => blocker.reset()}>Keep editing</button>
            <button type="button" onClick={() => blocker.proceed()}>Leave without saving</button>
          </div>
        </div>
      )}
    </form>
  );
}

function QuestionEditor({ label, question: q, titles, onChange }: {
  label: string; question: Question; titles: { qid: string; title: string }[] | null | undefined; onChange(next: Question | null): void;
}) {
  return (
    <fieldset className="panel">
      <legend>{label}</legend>
      <label>PrairieLearn question (optional)
        <input list="question-bank" maxLength={300} pattern="[\w\-]+(/[\w\-]+)*" title="A question ID, such as topic/question" autoCapitalize="none" value={q.qid ?? ''}
          onChange={(e) => {
            const qid = e.target.value.trim() || null;
            const known = (id: string | null) => titles?.find((b) => b.qid === id)?.title;
            // Fill in the title, unless the instructor wrote their own.
            const title = !q.title || q.title === known(q.qid) ? known(qid) ?? q.title : q.title;
            onChange({ ...q, qid, title });
          }} />
      </label>
      <label>Title<input required maxLength={300} value={q.title} onChange={(e) => onChange({ ...q, title: e.target.value })} /></label>
      <label>{q.qid ? 'Notes for the examiner (optional)' : 'Prompt to read aloud'}
        <textarea rows={3} maxLength={10_000} required={!q.qid} value={q.prompt} onChange={(e) => onChange({ ...q, prompt: e.target.value })} />
      </label>
      {q.rubric.map((r, i) => (
        <div className="row" key={i} role="group" aria-label={`Rubric item ${i + 1}`}>
          <label className="grow">Rubric item<input required maxLength={1000} value={r.description}
            onChange={(e) => onChange({ ...q, rubric: put(q.rubric, i, { ...r, description: e.target.value }) })} /></label>
          <label>Points<Num min={-1000} max={1000} value={r.points} onChange={(points) => onChange({ ...q, rubric: put(q.rubric, i, { ...r, points }) })} /></label>
          <button type="button" aria-label={`Remove rubric item ${i + 1}`} onClick={() => onChange({ ...q, rubric: put(q.rubric, i, null) })}>Remove</button>
        </div>
      ))}
      <div className="row">
        <button type="button" onClick={() => onChange({ ...q, rubric: [...q.rubric, { description: '', points: 1 }] })}>Add rubric item</button>
        <button type="button" onClick={() => onChange(null)}>Remove {label.toLowerCase()}</button>
      </div>
    </fieldset>
  );
}

/** A number box that allows half-typed values such as "-" without losing them. */
function Num({ value, onChange, step = 0.01, ...limits }: { value: number; onChange(n: number): void; min: number; max: number; step?: number }) {
  const [text, setText] = useState(String(value));
  const shown = Number(text) === value || text === '' || text === '-' ? text : String(value);
  return <input type="number" required step={step} {...limits} value={shown} onChange={(e) => {
    setText(e.target.value);
    if (e.target.value !== '') onChange(e.target.valueAsNumber);
  }} />;
}

export function MyScores({ courseId }: { courseId: number }) {
  const scores = useQuery(api.exams.myScores.queryOptions({ courseId }));
  return (
    <>
      <h2>Scores</h2>
      <ErrorText error={scores.error} />
      {scores.data?.length === 0 && <p>No scores have been released yet.</p>}
      <ul className="list">{scores.data?.map((s) => <li key={s.examId}>{s.title}: <strong>{s.score} of {s.max}</strong></li>)}</ul>
    </>
  );
}

import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import type { RouterOutputs } from '../server/router.ts';
import { questionScore, round } from '../shared/score.ts';
import { api, client } from './api.ts';
import { type SaveStatus, ScoreSaver } from './score-saver.ts';
import { ErrorText, Loading, PageTitle, ReasonButton } from './ui.tsx';

type Session = RouterOutputs['sessions']['get'];
type Question = Session['questions'][number];

/** One student's exam, as the examiner sees it. */
export function SessionPage() {
  const sessionId = Number(useParams().sessionId);
  const navigate = useNavigate();
  // Never start from a cached copy: scores must begin from what the server has now.
  const session = useQuery(api.sessions.get.queryOptions({ sessionId }, { gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false }));
  const [scores, setScores] = useState<Record<number, { score: number | null; saved: boolean }>>({});
  const report = useCallback((id: number, score: number | null, saved: boolean) =>
    setScores((old) => (old[id]?.score === score && old[id].saved === saved ? old : { ...old, [id]: { score, saved } })), []);
  const finish = useMutation(api.sessions.finish.mutationOptions());
  const voidSession = useMutation(api.sessions.void.mutationOptions());
  if (session.isPending) return <Loading />;
  if (session.error) return <ErrorText error={session.error} />;

  const { data } = session;
  const back = `/courses/${data.courseId}/exams/${data.examId}`;
  const mine = data.questions.map((q) => scores[q.id]);
  const total = round(mine.reduce((sum, s) => sum + (s?.score ?? 0), 0));
  const max = round(data.questions.reduce((sum, q) => sum + q.max, 0));
  const unscored = mine.filter((s) => (s?.score ?? null) === null).length;
  const unsaved = mine.some((s) => !s?.saved);
  return (
    <>
      <p><Link to={back}>Back to {data.title}</Link></p>
      <PageTitle>{data.student.name ?? data.student.upn}</PageTitle>
      <p className="muted">{data.student.upn} · {data.title}{data.finishedAt && ' · Finished'}</p>
      {data.voided && <p className="error">This exam was voided and does not count.</p>}
      {!data.voided && !data.canScore && <p>Scores have been released. Only an instructor can change them.</p>}
      {data.questions.map((q, i) => (
        <QuestionCard key={q.id} sessionId={data.id} number={i + 1} question={q} canScore={data.canScore}
          finished={data.finishedAt !== null} report={report} />
      ))}
      <section className="panel">
        <h2>Total: {total} of {max}</h2>
        <p role="status">{unscored > 0 ? `${unscored} still to score.` : unsaved ? 'Saving…' : 'Every question is scored and saved.'}</p>
        <div className="row">
          {!data.finishedAt && !data.voided && (
            <button className="primary" disabled={unscored > 0 || unsaved || finish.isPending}
              onClick={() => finish.mutate({ sessionId }, { onSuccess: () => navigate(back) })}>Finish exam</button>
          )}
          {data.canVoid && !data.voided && (
            <ReasonButton label="Void this exam" prompt="Why should it not count?" busy={voidSession.isPending}
              onConfirm={(reason) => voidSession.mutate({ sessionId, reason }, { onSuccess: () => navigate(back) })} />
          )}
        </div>
        <ErrorText error={finish.error ?? voidSession.error} />
      </section>
    </>
  );
}

function QuestionCard({ sessionId, number, question: q, canScore, finished, report }: {
  sessionId: number; number: number; question: Question; canScore: boolean; finished: boolean;
  report(id: number, score: number | null, saved: boolean): void;
}) {
  const [saver] = useState(() => new ScoreSaver({
    key: `score:${q.id}`,
    initial: { ticked: q.ticked, adjustment: q.adjustment, notes: q.notes },
    revision: q.revision,
    send: (draft, revision) => client.sessions.score.mutate({ sessionId, sessionQuestionId: q.id, revision, ...draft }),
  }));
  const draft = useSyncExternalStore(saver.subscribe, () => saver.draft);
  const status = useSyncExternalStore(saver.subscribe, () => saver.status);
  useEffect(() => saver.flush, [saver]);
  const score = questionScore(q.max, q.rubric, draft.ticked, draft.adjustment);
  useEffect(() => report(q.id, score, status.kind === 'saved'), [report, q.id, score, status]);
  const redraw = useMutation(api.sessions.redraw.mutationOptions());
  const id = `question-${q.id}`;
  return (
    <section className="panel" aria-labelledby={id}>
      <h2 id={id}>{number}. {q.title}</h2>
      <p className="muted">{q.topic} · {q.max} {q.max === 1 ? 'point' : 'points'}</p>
      {q.prompt && <p className="prompt">{q.prompt}</p>}
      {q.qid && <PrairieLearnQuestion sessionId={sessionId} question={q} />}
      <fieldset disabled={!canScore}>
        <legend>Rubric</legend>
        {q.rubric.map((r) => (
          <label key={r.id} className="check">
            <input type="checkbox" checked={draft.ticked?.includes(r.id) ?? false} onChange={(e) => {
              const others = (draft.ticked ?? []).filter((item) => item !== r.id);
              saver.update({ ticked: e.target.checked ? [...others, r.id] : others });
            }} />
            <span>{r.description} <strong>({r.points > 0 && '+'}{r.points})</strong></span>
          </label>
        ))}
        {draft.ticked === null && <button type="button" onClick={() => saver.update({ ticked: [] })}>No points</button>}
        <div className="row">
          <label>Adjust points
            <input type="number" step="any" min={-1000} max={1000} defaultValue={draft.adjustment}
              onChange={(e) => { if (e.target.validity.valid) saver.update({ adjustment: round(e.target.valueAsNumber || 0) }); }} />
          </label>
          <label className="grow">Private notes
            <textarea rows={2} maxLength={10_000} value={draft.notes} onChange={(e) => saver.update({ notes: e.target.value })} />
          </label>
        </div>
      </fieldset>
      <p><strong>{score === null ? 'Not scored yet' : `${score} of ${q.max}`}</strong> <SaveNote status={status} /></p>
      {canScore && !finished && q.canSwap && (
        <ReasonButton label="Swap question" prompt="Why swap this question?" busy={redraw.isPending}
          onConfirm={(reason) => redraw.mutate({ sessionId, sessionQuestionId: q.id, reason })} />
      )}
      <ErrorText error={redraw.error} />
    </section>
  );
}

function SaveNote({ status }: { status: SaveStatus }) {
  // Only problems are announced. Hearing "saving" after every tick would be tiring.
  return (
    <>
      <span className="muted">{status.kind === 'saved' ? '' : status.kind === 'saving' ? 'Saving…' : ''}</span>
      <span role="status" className="error">
        {status.kind === 'offline' && 'No connection. Your changes are kept on this device and will be saved when it returns.'}
        {status.kind === 'refused' && <>{status.message} <button type="button" onClick={() => location.reload()}>Reload</button></>}
      </span>
    </>
  );
}

/** The rendered question, in a frame that is cut off from this page and its login. */
function PrairieLearnQuestion({ sessionId, question: q }: { sessionId: number; question: Question }) {
  const [answer, setAnswer] = useState(false);
  const [height, setHeight] = useState(300);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const listen = (e: MessageEvent<{ questionHeight?: unknown }>) => {
      if (e.source !== frame.current?.contentWindow) return;
      const wanted = Number(e.data?.questionHeight);
      if (wanted > 0) setHeight(Math.min(3000, Math.max(150, Math.ceil(wanted) + 20)));
    };
    addEventListener('message', listen);
    return () => removeEventListener('message', listen);
  }, []);
  const stored = useQuery(api.sessions.answer.queryOptions({ sessionId, sessionQuestionId: q.id }, { enabled: answer }));
  return (
    <>
      <iframe ref={frame} title={`Question: ${q.title}`} sandbox="allow-scripts" style={{ height }}
        src={`/api/sessions/${sessionId}/questions/${q.id}${answer ? '?answer=1' : ''}`} />
      <button type="button" aria-expanded={answer} onClick={() => setAnswer(!answer)}>{answer ? 'Hide answer' : 'Show answer'}</button>
      {answer && (
        <details open>
          <summary>Stored answer data</summary>
          <ErrorText error={stored.error} />
          <pre tabIndex={0} aria-label="Stored answer data">{stored.data ? JSON.stringify(stored.data, null, 2) : 'Loading…'}</pre>
        </details>
      )}
    </>
  );
}

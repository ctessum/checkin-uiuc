import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { encode } from 'uqr';

import { api } from './api.ts';
import { ErrorText, Loading } from './ui.tsx';

const PREFIX = 'checkin:';
type Method = 'qr' | 'uin' | 'name';
interface Student { enrollmentId: number; name: string | null; upn: string }

/** The student's side: a QR code that keeps replacing itself. */
export function MyCode({ courseId }: { courseId: number }) {
  const [shown, setShown] = useState(false);
  return (
    <section className="panel">
      <h2>Exam check-in</h2>
      <p>Show this code to your examiner. You can also give your UIN or name instead.</p>
      <button className="primary" aria-expanded={shown} onClick={() => setShown(!shown)}>{shown ? 'Hide my code' : 'Show my code'}</button>
      {shown && <LiveCode courseId={courseId} />}
    </section>
  );
}

function LiveCode({ courseId }: { courseId: number }) {
  const { mutate, data, error } = useMutation(api.checkIn.token.mutationOptions({ onSuccess: () => {} }));
  useEffect(() => {
    const renew = () => { if (!document.hidden) mutate({ courseId }); };
    renew();
    const timer = setInterval(renew, 20_000);
    document.addEventListener('visibilitychange', renew);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', renew); };
  }, [courseId, mutate]);
  if (error) return <ErrorText error={error} />;
  if (!data) return <Loading />;
  const { size, data: cells } = encode(PREFIX + data.token, { border: 3 });
  const path = cells.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Your check-in QR code" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" /><path d={path} fill="#000" />
    </svg>
  );
}

/** The examiner's side: find the student, confirm who they are, start. */
export function CheckIn({ courseId, examId }: { courseId: number; examId: number }) {
  const [found, setFound] = useState<{ student: Student; method: Method } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [search, setSearch] = useState('');
  const navigate = useNavigate();
  const roster = useQuery(api.roster.list.queryOptions({ courseId }));
  const stay = { onSuccess: () => {} };
  const scan = useMutation(api.checkIn.scan.mutationOptions(stay));
  const uin = useMutation(api.checkIn.uin.mutationOptions(stay));
  const start = useMutation(api.sessions.start.mutationOptions({ onSuccess: ({ id }) => navigate(`/courses/${courseId}/sessions/${id}`) }));

  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length === 0 ? [] : (roster.data ?? []).filter((p) =>
    p.role === 'student' && p.active && words.every((w) => `${p.name ?? ''} ${p.upn}`.toLowerCase().includes(w)));

  if (found) {
    const { student, method } = found;
    return (
      <section className="panel">
        <Focused>Is this {student.name ?? student.upn}?</Focused>
        <p>{student.upn}. Compare the person with their i-card before you start.</p>
        <div className="row">
          <button className="primary" disabled={start.isPending}
            onClick={() => start.mutate({ courseId, examId, enrollmentId: student.enrollmentId, method })}>Yes, start the exam</button>
          <button onClick={() => { setFound(null); start.reset(); }}>No, go back</button>
        </div>
        <ErrorText error={start.error} />
      </section>
    );
  }
  return (
    <section className="panel">
      <h2>Check in a student</h2>
      {scanning ? (
        <>
          <Camera onCode={(token) => {
            setScanning(false);
            scan.mutate({ courseId, token }, { onSuccess: (student) => setFound({ student, method: 'qr' }) });
          }} />
          <button onClick={() => setScanning(false)}>Stop camera</button>
        </>
      ) : <button className="primary" onClick={() => { scan.reset(); setScanning(true); }}>Scan QR code</button>}
      <ErrorText error={scan.error} />
      <form onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        uin.mutate({ courseId, uin: String(new FormData(e.currentTarget).get('uin')) }, { onSuccess: (student) => setFound({ student, method: 'uin' }) });
      }}>
        <label>UIN from the i-card<input name="uin" required inputMode="numeric" autoComplete="off" /></label>
        <button disabled={uin.isPending}>Find</button>
      </form>
      <ErrorText error={uin.error} />
      <label>Search by name or NetID<input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      <p role="status" className="muted">{words.length > 0 && (matches.length ? `${matches.length} found${matches.length > 8 ? ', showing 8' : ''}` : 'No one matches.')}</p>
      <ul className="list">
        {matches.slice(0, 8).map((p) => (
          <li key={p.id}><button onClick={() => setFound({ student: { enrollmentId: p.id, name: p.name, upn: p.upn }, method: 'name' })}>{p.name ?? '—'} ({p.upn})</button></li>
        ))}
      </ul>
    </section>
  );
}

function Focused({ children }: { children: React.ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return <h2 ref={heading} tabIndex={-1}>{children}</h2>;
}

function Camera({ onCode }: { onCode(token: string): void }) {
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onCode);
  report.current = onCode;
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;
    void (async () => {
      try {
        const [{ default: jsQR }, opened] = await Promise.all([
          import('jsqr'),
          navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }),
        ]);
        stream = opened;
        if (stopped) return stream.getTracks().forEach((track) => track.stop());
        const view = video.current!;
        view.srcObject = stream;
        await view.play();
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        const look = () => {
          if (stopped) return;
          const scale = Math.min(1, 640 / (view.videoWidth || 640));
          canvas.width = Math.round(view.videoWidth * scale);
          canvas.height = Math.round(view.videoHeight * scale);
          if (canvas.width && canvas.height) {
            context.drawImage(view, 0, 0, canvas.width, canvas.height);
            const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
            const text = jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data;
            if (text?.startsWith(PREFIX)) return report.current(text.slice(PREFIX.length));
          }
          timer = setTimeout(look, 150);
        };
        look();
      } catch {
        if (!stopped) setProblem('The camera is not available. Check the browser\'s camera permission, or use the UIN or name.');
      }
    })();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  if (problem) return <p className="error" role="alert">{problem}</p>;
  return <video ref={video} className="camera" muted playsInline aria-label="Camera view for scanning a QR code" />;
}

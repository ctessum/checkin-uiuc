import './style.css';

import { QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, Route, RouterProvider, Routes, useNavigate } from 'react-router';

import { api, post, queryClient } from './api.ts';
import { CoursePage } from './course.tsx';
import { ErrorText, Loading, PageTitle, ROLE_NAMES } from './ui.tsx';

function Login() {
  const people = useQuery({
    queryKey: ['dev-people'],
    retry: false,
    queryFn: async () => {
      const res = await fetch('/api/dev/people');
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('Could not reach the server.');
      return (await res.json()) as { id: number; upn: string; name: string | null }[];
    },
  });
  const login = useMutation({ mutationFn: (id: number) => post('/api/dev/login', { id }) });
  if (people.isPending) return <Loading />;
  return (
    <>
      <PageTitle>Log in</PageTitle>
      <ErrorText error={people.error ?? login.error} />
      {people.data === null && <p>Campus login is not set up yet.</p>}
      {people.data && (
        <>
          <p className="muted">Development login. Choose who to be.</p>
          <ul className="list">
            {people.data.map((p) => (
              <li key={p.id}><button onClick={() => login.mutate(p.id)}>{p.name ?? p.upn}</button></li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function Home({ canCreate }: { canCreate: boolean }) {
  const courses = useQuery(api.courses.list.queryOptions());
  const navigate = useNavigate();
  const create = useMutation(api.courses.create.mutationOptions({
    onSuccess: async ({ id }) => { await queryClient.invalidateQueries(); await navigate(`/courses/${id}`); },
  }));
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    create.mutate({ name: String(data.get('name')), term: String(data.get('term')) });
  };
  return (
    <>
      <PageTitle>Your courses</PageTitle>
      <ErrorText error={courses.error} />
      {courses.isPending && <Loading />}
      {courses.data?.length === 0 && <p>You are not in any courses yet.</p>}
      <ul className="list">
        {courses.data?.map((c) => (
          <li key={c.id}><Link to={`/courses/${c.id}`}>{c.name}</Link> <span className="muted">{c.term} · {ROLE_NAMES[c.role]}</span></li>
        ))}
      </ul>
      {canCreate && (
        <section className="panel">
          <h2>New course</h2>
          <form onSubmit={submit}>
            <label>Name<input name="name" required maxLength={200} /></label>
            <label>Term<input name="term" required maxLength={50} placeholder="Spring 2027" /></label>
            <button className="primary" disabled={create.isPending}>Create course</button>
          </form>
          <ErrorText error={create.error} />
        </section>
      )}
    </>
  );
}

function App() {
  const me = useQuery(api.me.queryOptions());
  const logout = useMutation({ mutationFn: () => post('/api/logout') });
  let body: ReactNode;
  if (me.isPending) body = <Loading />;
  else if (me.error) body = <ErrorText error={me.error} />;
  else if (!me.data) body = <Login />;
  else {
    body = (
      <Routes>
        <Route path="/" element={<Home canCreate={me.data.canCreateCourses} />} />
        <Route path="/courses/:courseId/*" element={<CoursePage />} />
        <Route path="*" element={<PageTitle>Page not found</PageTitle>} />
      </Routes>
    );
  }
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header>
        <Link to="/"><strong>Check-in</strong></Link>
        {me.data && <span className="who">{me.data.name ?? me.data.upn}</span>}
        {me.data && <button onClick={() => logout.mutate()}>Log out</button>}
      </header>
      <main id="main" tabIndex={-1}><ErrorText error={logout.error} />{body}</main>
    </>
  );
}

const router = createBrowserRouter([{ path: '*', element: <App /> }]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>
  </StrictMode>,
);

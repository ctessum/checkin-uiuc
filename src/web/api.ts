import { QueryClient } from '@tanstack/react-query';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query';

import type { AppRouter } from '../server/router.ts';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Retry network trouble, but not a refusal such as "not found" or "no access".
      retry: (count, err) => count < 2 && !(err as { data?: { code?: string } }).data?.code,
    },
    mutations: { onSuccess: () => queryClient.invalidateQueries() },
  },
});

export const client = createTRPCClient<AppRouter>({ links: [httpBatchLink({ url: '/api/trpc' })] });

export const api = createTRPCOptionsProxy<AppRouter>({
  client,
  queryClient,
});

export async function post(path: string, body: unknown = {}) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Request failed (${res.status}).`);
  // Drop everything the previous person could see.
  queryClient.clear();
  location.assign('/');
}

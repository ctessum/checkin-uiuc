import { TRPCError } from '@trpc/server';

export type Variant = Record<string, unknown>;

/** Shows PrairieLearn questions. The only place that knows how they are rendered. */
export interface Renderer {
  /** Where question pages load scripts, styles and images from. */
  origin: string;
  list(): Promise<{ qid: string; title: string; topic: string }[]>;
  makeVariant(qid: string, seed: string): Promise<Variant>;
  /** A complete HTML page. Untrusted: it runs the question author's code. */
  page(variant: Variant, showAnswer: boolean): Promise<string>;
}

export function httpRenderer(options: { url: string; publicUrl: string; token: string }): Renderer {
  const call = async (path: string, body?: unknown) => {
    let res: Response;
    try {
      res = await fetch(new URL(path, options.url), {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      console.error('Rendering service:', err);
      throw new TRPCError({ code: 'BAD_GATEWAY', message: 'The PrairieLearn question service is not responding.' });
    }
    if (!res.ok) {
      console.error(`Rendering service ${path}: ${res.status}`, await res.text());
      throw new TRPCError({ code: 'BAD_GATEWAY', message: 'PrairieLearn could not show this question.' });
    }
    return res;
  };
  return {
    origin: new URL(options.publicUrl).origin,
    list: async () => (await call('/questions')).json() as never,
    makeVariant: async (qid, seed) => (await call('/variants', { qid, seed })).json() as never,
    page: async (variant, showAnswer) => (await call('/page', { variant, showAnswer })).text(),
  };
}

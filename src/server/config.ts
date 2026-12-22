export interface Config {
  /** The address people use, such as https://checkin.example.edu. */
  origin: string;
  /** Lets anyone log in as anyone. Only for development on this computer. */
  devLogin: boolean;
  /** The service in `renderer/`. Without it, exams can only use written prompts. */
  renderer: { url: string; publicUrl: string; token: string } | null;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const devLogin = env.DEV_LOGIN === '1';
  const origin = new URL(env.APP_ORIGIN ?? 'http://localhost:5173').origin;
  if (devLogin && (env.NODE_ENV === 'production' || new URL(origin).hostname !== 'localhost')) {
    throw new Error('DEV_LOGIN skips authentication, so it only works on localhost and outside production.');
  }
  const { RENDERER_URL: url, RENDERER_TOKEN: token } = env;
  if (url && !token) throw new Error('RENDERER_URL also needs RENDERER_TOKEN.');
  const renderer = url && token ? { url, token, publicUrl: env.RENDERER_PUBLIC_URL ?? url } : null;
  return { origin, devLogin, renderer };
}

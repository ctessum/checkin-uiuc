export interface Draft {
  ticked: number[] | null;
  adjustment: number;
  notes: string;
}
export type SaveStatus = { kind: 'saved' | 'saving' | 'offline' } | { kind: 'refused'; message: string };

interface Options {
  /** Identifies this score in the browser's storage. */
  key: string;
  initial: Draft;
  revision: number;
  send(draft: Draft, revision: number): Promise<{ revision: number }>;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

const SETTLE_MS = 500;
const RETRY_MS = 3000;

/**
 * Saves one question's score as the examiner works. Until the server confirms a
 * change it is also kept in the browser, so a lost connection or a reload loses nothing.
 */
export class ScoreSaver {
  draft: Draft;
  status: SaveStatus = { kind: 'saved' };
  #revision: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #sending = false;
  #dirty = false;
  #listeners = new Set<() => void>();
  #options: Options;

  constructor(options: Options) {
    this.#options = options;
    this.draft = options.initial;
    this.#revision = options.revision;
    const kept = this.#storage.getItem(options.key);
    if (kept) {
      ({ draft: this.draft, revision: this.#revision } = JSON.parse(kept) as { draft: Draft; revision: number });
      this.#dirty = true;
      this.status = { kind: 'saving' };
      this.#schedule(0);
    }
  }

  get #storage() { return this.#options.storage ?? localStorage; }

  update(change: Partial<Draft>) {
    this.draft = { ...this.draft, ...change };
    this.#dirty = true;
    this.#keep();
    this.#set({ kind: 'saving' });
    this.#schedule(SETTLE_MS);
  }

  /** Sends any waiting change now. */
  flush = () => {
    if (this.#dirty && !this.#sending) void this.#send();
  };

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  #keep() {
    this.#storage.setItem(this.#options.key, JSON.stringify({ draft: this.draft, revision: this.#revision }));
  }

  #set(status: SaveStatus) {
    this.status = status;
    for (const listener of this.#listeners) listener();
  }

  #schedule(ms: number) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(this.flush, ms);
  }

  async #send() {
    clearTimeout(this.#timer);
    const sent = this.draft;
    this.#sending = true;
    try {
      ({ revision: this.#revision } = await this.#options.send(sent, this.#revision));
      this.#sending = false;
      if (this.draft !== sent) {
        this.#keep();
        this.#schedule(0);
        return;
      }
      this.#dirty = false;
      this.#storage.removeItem(this.#options.key);
      this.#set({ kind: 'saved' });
    } catch (err) {
      this.#sending = false;
      const code = (err as { data?: { code?: string } }).data?.code;
      // Without a code the server never answered. With one it refused, so trying again cannot help.
      if (!code || code === 'INTERNAL_SERVER_ERROR') {
        this.#set({ kind: 'offline' });
        this.#schedule(RETRY_MS);
        return;
      }
      this.#dirty = false;
      this.#storage.removeItem(this.#options.key);
      this.#set({ kind: 'refused', message: (err as Error).message });
    }
  }
}

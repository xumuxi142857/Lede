export type DraftStatus = 'saved' | 'saving' | 'failed' | 'recovered' | 'conflict';

type Snapshot = { value: string; status: DraftStatus; backedUp: boolean };
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

// Each document has one serial writer. A late response may acknowledge the
// submitted revision but must never clear a newer draft.
export class NoteDraft {
  private current: Snapshot;
  private pending: Promise<boolean> | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private listeners = new Set<() => void>();
  private stored: string | null = null;

  constructor(
    private readonly key: string,
    private base: string,
    private readonly write: (value: string) => Promise<unknown>,
    private readonly storage?: DraftStorage,
  ) {
    this.current = { value: base, status: 'saved', backedUp: false };
    try {
      const raw = storage?.getItem(key);
      if (!raw) return;
      const draft = JSON.parse(raw);
      if (typeof draft?.value !== 'string' || typeof draft?.base !== 'string') return;
      this.stored = raw;
      if (draft.value !== base) {
        this.current = {
          value: draft.value,
          status: draft.base === base ? 'recovered' : 'conflict',
          backedUp: true,
        };
      }
    } catch {
      // A damaged local draft should not block opening the saved document.
    }
  }

  snapshot = () => this.current;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(status: DraftStatus, value = this.current.value) {
    let backedUp = false;
    try {
      if (this.storage && status === 'saved') {
        if (this.stored !== null && this.storage.getItem(this.key) === this.stored) {
          this.storage.removeItem(this.key);
        }
        this.stored = null;
      } else if (this.storage) {
        const raw = JSON.stringify({ base: this.base, value });
        this.storage.setItem(this.key, raw);
        this.stored = raw;
        backedUp = true;
      }
    } catch {
      // Quota / private browsing. Still try the API and report failures honestly.
    }
    this.current = { status, value, backedUp };
    this.listeners.forEach((listener) => listener());
  }

  change = (value: string) => {
    if (value === this.current.value) return;
    clearTimeout(this.timer);
    if (this.current.status === 'conflict') {
      this.publish('conflict', value);
      return;
    }
    this.publish('saving', value);
    this.timer = setTimeout(() => void this.flush(), 500);
  };

  acceptRemote = (value: string) => {
    if (this.current.status !== 'saved' || this.pending || this.base === value) return;
    this.base = value;
    this.publish('saved', value);
  };

  useSaved = () => {
    if (this.current.status === 'conflict' || this.current.status === 'recovered') {
      this.publish('saved', this.base);
    }
  };

  retry = () => {
    if (this.current.status !== 'saving' && this.current.status !== 'saved') this.publish('saving');
    return this.flush();
  };

  flush = (): Promise<boolean> => {
    clearTimeout(this.timer);
    if (this.pending) return this.pending;
    if (this.current.status !== 'saving') return Promise.resolve(this.current.status === 'saved');
    this.pending = this.drain().finally(() => { this.pending = null; });
    return this.pending;
  };

  private async drain(): Promise<boolean> {
    while (this.current.status === 'saving') {
      const submitted = this.current.value;
      try {
        await this.write(submitted);
      } catch {
        if (this.current.value !== submitted) continue;
        this.publish('failed');
        return false;
      }
      this.base = submitted;
      if (this.current.value === submitted) {
        this.publish('saved');
        return true;
      }
      this.publish('saving');
    }
    return false;
  }
}

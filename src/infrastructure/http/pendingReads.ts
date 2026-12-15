// Scoped to one API client. A completed payload is never used by a subsequent
// read. Each consumer parses its own JSON, so mutable DTOs stay independent.
type PendingRead = {
  authorization?: string;
  session?: AbortSignal;
  controller: AbortController;
  text: Promise<string>;
  consumers: number;
};

export class PendingReads {
  private readonly active = new Map<string, PendingRead>();
  private generation = 0;

  get version() {
    return this.generation;
  }

  invalidate() {
    // Consumers that started before a write still own their responses.
    this.generation++;
    this.active.clear();
  }

  read(url: string, authorization: string | undefined, session: AbortSignal | undefined,
    signal: AbortSignal | undefined, load: (signal: AbortSignal) => Promise<string>) {
    session?.throwIfAborted();
    signal?.throwIfAborted();
    const current = this.active.get(url);
    if (current && current.authorization === authorization && current.session === session) {
      return this.subscribe(url, current, signal);
    }

    const controller = new AbortController();
    const read: PendingRead = {
      authorization, session, controller, consumers: 0,
      text: load(controller.signal).finally(() => {
        if (this.active.get(url) === read) this.active.delete(url);
      })
    };
    this.active.set(url, read);
    return this.subscribe(url, read, signal);
  }

  private subscribe(url: string, read: PendingRead, signal?: AbortSignal) {
    read.consumers++;
    if (!signal) return read.text;
    return new Promise<string>((resolve, reject) => {
      const cancel = () => {
        reject(signal.reason);
        if (--read.consumers === 0) {
          if (this.active.get(url) === read) this.active.delete(url);
          read.controller.abort(signal.reason);
        }
      };
      signal.addEventListener("abort", cancel, { once: true });
      read.text.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
      if (signal.aborted) cancel();
    });
  }
}

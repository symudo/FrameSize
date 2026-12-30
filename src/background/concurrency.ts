export type WindowCommandMode = 'latest-wins' | 'serial';

export interface WindowCommandContext {
  readonly windowId: number;
  readonly generation: number;
  isSuperseded(): boolean;
  /**
   * Sleeps for `ms` milliseconds, resolving immediately with `false` if a newer
   * command supersedes a `latest-wins` execution. Returns `true` when the full
   * delay elapses without supersession.
   */
  sleep(ms: number): Promise<boolean>;
}

interface WindowCoordinatorState {
  generation: number;
  chain: Promise<void>;
  activeSleepCancels: Set<() => void>;
}

/**
 * Lightweight per-key async mutex built on standard Promise chains.
 * Operations on different keys run concurrently; operations on the same key
 * are strictly serialized and always release in `finally`.
 */
export class KeyedAsyncLock {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = previous.then(() => current);
    this.tails.set(key, nextTail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === nextTail) {
        this.tails.delete(key);
      }
    }
  }
}

/**
 * Per-window command coordinator that tracks a monotonic generation token and
 * serialized operation chain for each `windowId`.
 *
 * - `latest-wins`: supersedes any earlier `latest-wins` command for the same
 *   window, immediately canceling its active sleeps and skipping queued work
 *   if another command arrives before execution starts.
 * - `serial`: supersedes any active `latest-wins` sleeps for the same window,
 *   but never drops queued `serial` commands (e.g. rapid undo invocations).
 */
export class WindowCommandCoordinator {
  private readonly states = new Map<number, WindowCoordinatorState>();

  private getOrCreateState(windowId: number): WindowCoordinatorState {
    let state = this.states.get(windowId);
    if (!state) {
      state = {
        generation: 0,
        chain: Promise.resolve(),
        activeSleepCancels: new Set(),
      };
      this.states.set(windowId, state);
    }
    return state;
  }

  private cancelSleeps(state: WindowCoordinatorState): void {
    for (const cancel of state.activeSleepCancels) {
      cancel();
    }
    state.activeSleepCancels.clear();
  }

  /**
   * Invalidates the active generation for a window and wakes any sleeping
   * `latest-wins` command (for example, when the window is closed).
   */
  cancel(windowId: number): void {
    const state = this.states.get(windowId);
    if (!state) return;
    state.generation += 1;
    this.cancelSleeps(state);
  }

  async run<T>(
    windowId: number,
    mode: WindowCommandMode,
    task: (ctx: WindowCommandContext) => Promise<T>,
    onSuperseded?: () => Promise<T>
  ): Promise<T> {
    const state = this.getOrCreateState(windowId);
    state.generation += 1;
    const myGeneration = state.generation;
    this.cancelSleeps(state);

    const ctx: WindowCommandContext = {
      windowId,
      generation: myGeneration,
      isSuperseded: () => mode === 'latest-wins' && state.generation !== myGeneration,
      sleep: (ms: number) => {
        if (mode === 'latest-wins' && state.generation !== myGeneration) {
          return Promise.resolve(false);
        }
        return new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (completed: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            state.activeSleepCancels.delete(cancel);
            resolve(completed);
          };
          const cancel = () => {
            if (mode === 'latest-wins') {
              finish(false);
            }
          };
          const timer = setTimeout(() => finish(true), ms);
          if (mode === 'latest-wins') {
            state.activeSleepCancels.add(cancel);
          }
        });
      },
    };

    const previous = state.chain;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextChain = previous.then(() => current);
    state.chain = nextChain;

    let skipped = false;
    await previous;
    try {
      if (ctx.isSuperseded() && onSuperseded) {
        skipped = true;
      } else {
        return await task(ctx);
      }
    } finally {
      this.cancelSleeps(state);
      release();
      if (state.chain === nextChain) {
        this.states.delete(windowId);
      }
    }

    if (skipped && onSuperseded) {
      return await onSuperseded();
    }
    // Unreachable, kept for strict return typing
    return await task(ctx);
  }
}

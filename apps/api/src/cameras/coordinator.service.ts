import { Injectable } from '@nestjs/common';

export class CameraUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CameraUnreachableError';
  }
}

class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly max: number) {}

  get currentActive(): number {
    return this.active;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

interface HostCoord {
  httpSem: Semaphore;
  controlMutex: Semaphore;
}

/**
 * Enforces Novatek's ~3 concurrent HTTP connection ceiling per camera AND
 * serializes control (`cmd=*`) calls through a mutex of 1, while coordinating
 * Primary -> Alternative failover across all camera-facing subsystems.
 */
@Injectable()
export class CameraConnectionCoordinator {
  private readonly hosts = new Map<string, HostCoord>();

  private coordFor(address: string): HostCoord {
    const key = address.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    let c = this.hosts.get(key);
    if (!c) {
      c = {
        httpSem: new Semaphore(3),
        controlMutex: new Semaphore(1),
      };
      this.hosts.set(key, c);
    }
    return c;
  }

  orderCandidates(
    primary: string | null | undefined,
    fallback: string | null | undefined,
    activeOnlineAddress?: string | null,
  ): string[] {
    const out: string[] = [];
    for (const raw of [primary, fallback]) {
      const v = raw?.trim();
      if (v && !out.includes(v)) out.push(v);
    }
    if (activeOnlineAddress) {
      const idx = out.indexOf(activeOnlineAddress.trim());
      if (idx > 0) {
        out.splice(idx, 1);
        out.unshift(activeOnlineAddress.trim());
      }
    }
    return out;
  }

  /**
   * Run a bounded HTTP I/O operation (listing, RangeReader, download) sharing
   * the camera's 3-socket ceiling.
   */
  runHttp<T>(address: string, fn: () => Promise<T>): Promise<T> {
    return this.coordFor(address).httpSem.run(fn);
  }

  /**
   * Run an exclusive control command (`cmd=*`), acquiring BOTH the control
   * mutex (max 1) and the shared HTTP semaphore (max 3 total).
   */
  runControl<T>(address: string, fn: () => Promise<T>): Promise<T> {
    const coord = this.coordFor(address);
    return coord.controlMutex.run(() => coord.httpSem.run(fn));
  }

  /**
   * Try candidate addresses in order, failing over ONLY on CameraUnreachableError.
   * Validation (400), destructive (403), and no-fix (422) errors propagate immediately.
   */
  async withFailover<T>(
    candidates: readonly string[],
    fn: (address: string) => Promise<T>,
  ): Promise<{ address: string; result: T }> {
    let lastErr: CameraUnreachableError | null = null;
    for (const addr of candidates) {
      try {
        const result = await fn(addr);
        return { address: addr, result };
      } catch (err) {
        if (err instanceof CameraUnreachableError) {
          lastErr = err;
          continue;
        }
        throw err;
      }
    }
    throw lastErr ?? new CameraUnreachableError('No camera addresses configured');
  }
}

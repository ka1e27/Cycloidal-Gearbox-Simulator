// Typed client for the calc Web Worker: promise + onProgress + cancel.
// Falls back to running on the main thread (still cancellable, yielding between slices) when
// Workers are unavailable (tests, old browsers, worker failed to start). A worker that fails before it ever sent a
// message (it posts 'ready' when its module has loaded) never started: no module worker support, a blocked or missing
// script. Its pending jobs then run on the main thread, and so does everything after. A worker that errors after it
// started has crashed: its pending jobs resolve with an error and the next job starts a new worker.

import { adviseDesignAsync, cancelledAdvisorResult, invalidAdvisor, type AdvisorOptions, type AdvisorProgress, type AdvisorResult } from './advisor';
import { cancelledFixReport, suggestFixesAsync, type FixOptions, type FixProgress, type FixReport } from './fixes';
import type { WorkerRequest, WorkerResponse } from './messages';
import { cancelledResult, solveMinimumSizeAsync, type SolverOptions, type SolverProgress, type SolverResult } from './solver';
import { analyzeToleranceAsync, cancelledToleranceResult, statisticalFitFor, type StatisticalFit, type ToleranceOptions, type ToleranceProgress, type ToleranceResult } from './tolerance';
import { getToleranceKc } from './toleranceKc';
import type { GearboxInputs, ToleranceSpec } from './types';

export interface CalcJob<R> {
  id: number;
  /** Always resolves, never rejects. Check `result.cancelled` / `result.errors`. */
  promise: Promise<R>;
  /** Stop the job. The promise resolves right away with `cancelled: true`. */
  cancel(): void;
}

/** The subset of the Worker API the client uses (lets tests inject a fake). */
export interface WorkerLike {
  postMessage(msg: WorkerRequest): void;
  terminate(): void;
  onmessage: ((ev: { data: WorkerResponse }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type WorkerFactory = () => WorkerLike | null;

const defaultFactory: WorkerFactory = () => {
  if (typeof Worker === 'undefined') return null;
  return new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
};

interface Pending {
  kind: 'solve' | 'advise' | 'fixes' | 'tolerance' | 'statFit';
  resolve: (r: never) => void;
  onProgress?: (p: never) => void;
  target: number;
  Dmax: number;
  /** Run the job on the main thread instead (used when the worker turns out never to have started). */
  runLocal: () => void;
}

export class CalcClient {
  private worker: WorkerLike | null = null;
  private workerFailed = false;
  /** The current worker has sent a message (it started), so an error from it is a crash, not a failed start. */
  private workerStarted = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private factory: WorkerFactory;

  constructor(factory: WorkerFactory = defaultFactory) {
    this.factory = factory;
  }

  /** True if jobs currently run in a Web Worker (false = main-thread fallback). */
  get usingWorker(): boolean {
    return this.ensureWorker() !== null;
  }

  private ensureWorker(): WorkerLike | null {
    if (this.worker) return this.worker;
    if (this.workerFailed) return null;
    try {
      const w = this.factory();
      if (!w) { this.workerFailed = true; return null; }
      this.workerStarted = false;
      // events of a worker that has been replaced are ignored
      w.onmessage = (ev) => { if (this.worker === w) this.onMessage(ev.data); };
      w.onerror = () => { if (this.worker === w) this.onWorkerFailure('The calculation worker crashed.', true); };
      this.worker = w;
      return w;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  /**
   * The worker failed or was stopped. A worker that never sent a message never started (`mayFallBack`): its jobs are
   * moved to the main thread and no worker is tried again. Otherwise the pending jobs resolve with `message`.
   */
  private onWorkerFailure(message: string, mayFallBack: boolean) {
    const w = this.worker;
    const started = this.workerStarted;
    this.worker = null;
    this.workerStarted = false;
    try { w?.terminate(); } catch { /* ignore */ }
    const jobs = [...this.pending.entries()];
    this.pending.clear();
    if (mayFallBack && !started) {
      this.workerFailed = true;
      for (const [, p] of jobs) p.runLocal();
      return;
    }
    for (const [id, p] of jobs) this.fail(id, p, message);
  }

  private fail(_id: number, p: Pending, message: string) {
    if (p.kind === 'solve') {
      (p.resolve as (r: SolverResult) => void)({ ...cancelledResult(p.Dmax), cancelled: false, errors: [message] });
    } else if (p.kind === 'fixes') {
      (p.resolve as (r: FixReport) => void)({ ...cancelledFixReport(p.target), cancelled: false, errors: [message] });
    } else if (p.kind === 'statFit') {
      (p.resolve as (r: StatisticalFit | null) => void)(null);
    } else if (p.kind === 'tolerance') {
      (p.resolve as (r: ToleranceResult) => void)({ ...cancelledToleranceResult(), cancelled: false, errors: [message] });
    } else {
      (p.resolve as (r: AdvisorResult) => void)(invalidAdvisor([message], p.target));
    }
  }

  private onMessage(m: WorkerResponse) {
    this.workerStarted = true;
    if (m.type === 'ready') return;
    const p = this.pending.get(m.id);
    if (!p) return; // cancelled or finished
    if (m.type === 'progress') {
      try { (p.onProgress as ((x: unknown) => void) | undefined)?.(m.progress); } catch { /* ignore UI errors */ }
    } else if (m.type === 'result') {
      this.pending.delete(m.id);
      (p.resolve as (r: unknown) => void)(m.result);
    } else if (m.type === 'error') {
      this.pending.delete(m.id);
      this.fail(m.id, p, m.message);
    }
  }

  private start<R, P>(
    kind: 'solve' | 'advise' | 'fixes' | 'tolerance' | 'statFit',
    req: (id: number) => WorkerRequest,
    fallback: (hooks: { onProgress?: (p: P) => void; shouldCancel: () => boolean }) => Promise<R>,
    cancelledValue: () => R,
    onProgress: ((p: P) => void) | undefined,
    target: number,
    Dmax: number,
  ): CalcJob<R> {
    const id = this.nextId++;
    let settled = false;
    let resolveOuter!: (r: R) => void;
    const promise = new Promise<R>((resolve) => { resolveOuter = resolve; });
    const settle = (r: R) => { if (!settled) { settled = true; resolveOuter(r); } };
    // main-thread run (no worker, or the worker never started); `stop` is its cancel flag
    let local = false;
    let stop = false;
    const runLocal = () => {
      local = true;
      fallback({ onProgress, shouldCancel: () => stop }).then(settle, () => settle(cancelledValue()));
    };

    const w = this.ensureWorker();
    if (w) {
      this.pending.set(id, { kind, resolve: settle as (r: never) => void, onProgress: onProgress as never, target, Dmax, runLocal });
      try {
        w.postMessage(req(id));
      } catch (err) {
        const p = this.pending.get(id);
        this.pending.delete(id);
        if (p) this.fail(id, p, `Could not start the calculation: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else runLocal();

    const cancel = () => {
      if (settled) return;
      if (local) { stop = true; settle(cancelledValue()); return; }
      if (!this.pending.delete(id)) return;
      try { w?.postMessage({ type: 'cancel', id }); } catch { /* ignore */ }
      settle(cancelledValue());
    };
    return { id, promise, cancel };
  }

  /**
   * Run the SPEC.md minimum-size solver. With "use tolerance Kc" on, the tolerance Kc cached on this thread is sent
   * along (the worker has its own, possibly empty, cache).
   */
  solve(inputs: GearboxInputs, optionsIn?: SolverOptions, onProgress?: (p: SolverProgress) => void): CalcJob<SolverResult> {
    const Dmax = optionsIn?.Dmax ?? 120;
    const options: SolverOptions | undefined = inputs.useToleranceKc === true && optionsIn?.toleranceKc === undefined
      ? { ...optionsIn, toleranceKc: getToleranceKc(inputs) }
      : optionsIn;
    return this.start<SolverResult, SolverProgress>(
      'solve',
      (id) => ({ type: 'solve', id, inputs, options }),
      (hooks) => solveMinimumSizeAsync(inputs, options, hooks),
      () => cancelledResult(Dmax),
      onProgress, 0.85, Dmax,
    );
  }

  /** Run the Design Advisor. */
  advise(inputs: GearboxInputs, optionsIn?: AdvisorOptions, onProgress?: (p: AdvisorProgress) => void): CalcJob<AdvisorResult> {
    const target = optionsIn?.target ?? 0.85;
    const options: AdvisorOptions | undefined = inputs.useToleranceKc === true && optionsIn?.toleranceKc === undefined
      ? { ...optionsIn, toleranceKc: getToleranceKc(inputs) }
      : optionsIn;
    return this.start<AdvisorResult, AdvisorProgress>(
      'advise',
      (id) => ({ type: 'advise', id, inputs, options }),
      (hooks) => adviseDesignAsync(inputs, options, hooks),
      () => cancelledAdvisorResult(target),
      onProgress, target, 120,
    );
  }

  /**
   * Search single-variable fixes for a design that is not green (src/calc/fixes.ts). With "use tolerance Kc" on, the
   * tolerance Kc cached on this thread is sent along (the worker has its own, possibly empty, cache).
   */
  fixes(inputs: GearboxInputs, optionsIn?: FixOptions, onProgress?: (p: FixProgress) => void): CalcJob<FixReport> {
    const target = optionsIn?.target ?? 0.85;
    const options: FixOptions | undefined = inputs.useToleranceKc === true && optionsIn?.toleranceKc === undefined
      ? { ...optionsIn, toleranceKc: getToleranceKc(inputs) }
      : optionsIn;
    return this.start<FixReport, FixProgress>(
      'fixes',
      (id) => ({ type: 'fixes', id, inputs, options }),
      (hooks) => suggestFixesAsync(inputs, options, hooks),
      () => cancelledFixReport(target),
      onProgress, target, 120,
    );
  }

  /** Machining tolerance analysis: backlash, binding, Monte Carlo Kc, stiffness, sensitivity (src/calc/tolerance.ts). */
  tolerance(inputs: GearboxInputs, options?: ToleranceOptions, onProgress?: (p: ToleranceProgress) => void): CalcJob<ToleranceResult> {
    return this.start<ToleranceResult, ToleranceProgress>(
      'tolerance',
      (id) => ({ type: 'tolerance', id, inputs, options }),
      (hooks) => analyzeToleranceAsync(inputs, options, hooks),
      () => cancelledToleranceResult(inputs),
      onProgress, 0.85, 120,
    );
  }

  /**
   * Statistical clearance fit (src/calc/tolerance.ts statisticalFitFor) in the worker. Resolves with null when it fails
   * or is cancelled.
   */
  statFit(inputs: GearboxInputs, spec: ToleranceSpec): CalcJob<StatisticalFit | null> {
    return this.start<StatisticalFit | null, never>(
      'statFit',
      (id) => ({ type: 'statFit', id, inputs, spec }),
      async () => {
        await new Promise((r) => setTimeout(r, 0));
        try { return statisticalFitFor(inputs, spec); } catch { return null; }
      },
      () => null,
      undefined, 0.85, 120,
    );
  }

  /** Stop the worker and fail any running jobs. The client can be used again afterwards. */
  terminate() {
    this.onWorkerFailure('Calculation stopped.', false);
    this.workerFailed = false;
  }
}

let shared: CalcClient | null = null;
/** One shared client for the whole app. */
export function getCalcClient(): CalcClient {
  if (!shared) shared = new CalcClient();
  return shared;
}

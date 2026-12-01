// Web Worker entry. The UI does not talk to this directly: use CalcClient from './workerClient'.
// Loaded with: new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })

import type { WorkerRequest, WorkerResponse } from './messages';
import { createWorkerHandler } from './workerCore';

interface WorkerScope {
  onmessage: ((ev: { data: WorkerRequest }) => void) | null;
  postMessage(msg: WorkerResponse): void;
}
const scope = self as unknown as WorkerScope;

const handle = createWorkerHandler({ post: (m) => scope.postMessage(m) });
scope.onmessage = (ev) => {
  void handle(ev.data);
};
// The module loaded: an error before this message means the worker never started, and the client falls back to the
// main thread instead of retrying a worker that cannot load.
scope.postMessage({ type: 'ready' });

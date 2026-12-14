import {vi} from 'vitest';
import {didAbort, getAbortPromise, getAbortSignal} from '../../core/common/abort';

/**
 * Backs the mocked abort accessors with one AbortController, so that they agree
 * with each other, as the real ones agree through one signal. Lets a test run
 * code that checks for abort without RLS.
 *
 * Requires `vi.mock('../core/common/abort')` in the test file.
 */
export function mockAbortState(): AbortController {
  const ac = new AbortController();
  const promise = new Promise<never>((_, reject) => {
    ac.signal.addEventListener('abort', () => reject(ac.signal.reason));
  });
  promise.catch(() => {}); // as initAbort does
  vi.mocked(getAbortSignal).mockReturnValue(ac.signal);
  vi.mocked(getAbortPromise).mockReturnValue(promise);
  vi.mocked(didAbort).mockImplementation(() => ac.signal.aborted);
  return ac;
}

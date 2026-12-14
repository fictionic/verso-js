import {describe, test, expect, vi, beforeEach} from 'vitest';

vi.mock('../core/common/tokenizeElements', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/common/tokenizeElements')>();
  return {
    ...actual,
    tokenizeElements: vi.fn(),
  };
});

// mocked so that the tests do not need RLS
vi.mock('../core/common/abort');

import {TOKEN, tokenizeElements, type PageElementToken} from '../core/common/tokenizeElements';
import {Root} from '../core/common/components/Root';
import {RootContainer} from '../core/common/components/RootContainer';
import {PageElementProcessor, type ProcessorOpts} from '../core/common/PageElementProcessor';
import {tick} from './util/promise';
import {mockAbortState} from './helpers/mockAbort';

const tokenizeElementsMock = vi.mocked(tokenizeElements);

let abortController: AbortController;

function rootToken(when: Promise<unknown>): PageElementToken {
  return {type: TOKEN.ROOT, element: <Root when={when}><div /></Root>};
}
function containerOpenToken(): PageElementToken {
  return {type: TOKEN.CONTAINER_OPEN, element: <RootContainer />};
}
function containerCloseToken(): PageElementToken {
  return {type: TOKEN.CONTAINER_CLOSE};
}
function foldToken(): PageElementToken {
  return {type: TOKEN.THE_FOLD};
}

beforeEach(() => {
  tokenizeElementsMock.mockReset();
  abortController = mockAbortState();
});

function makeProcessor(opts: Partial<ProcessorOpts<string | null>> = {}) {
  return new PageElementProcessor<string | null>({
    renderContainerOpen: opts.renderContainerOpen ?? (() => null),
    renderContainerClose: opts.renderContainerClose ?? (() => null),
    // `i` is the token index, not the root index: in [CO, root, CC] the root is R1
    renderRootElement: opts.renderRootElement ?? ((i) => `R${i}`),
    onLastProcessedRootIndex: opts.onLastProcessedRootIndex ?? (() => {}),
    onProcessedTheFoldIndex: opts.onProcessedTheFoldIndex ?? (() => {}),
    consumeRenderedElements: opts.consumeRenderedElements ?? (() => {}),
  });
}

describe('PageElementProcessor', () => {
  test('single root: processes and consumes after resolution', async () => {
    const dfd = Promise.withResolvers<void>();
    tokenizeElementsMock.mockReturnValue([rootToken(dfd.promise)]);

    const consumed: string[] = [];
    const onLastProcessedRootIndex = vi.fn();
    const processor = makeProcessor({
      onLastProcessedRootIndex,
      consumeRenderedElements: (rendered) => {
        for (const v of rendered) if (v !== null) consumed.push(v);
      },
    });

    const done = processor.process([]);
    await tick();
    expect(consumed).toEqual([]);
    expect(onLastProcessedRootIndex).not.toHaveBeenCalled();

    dfd.resolve();
    await done;

    expect(consumed).toEqual(['R0']);
    expect(onLastProcessedRootIndex).toHaveBeenCalledTimes(1);
    expect(onLastProcessedRootIndex).toHaveBeenCalledWith(0);
  });

  test('roots resolving in order: each consumed progressively', async () => {
    const dfds = [0, 1, 2].map(() => Promise.withResolvers<void>());
    tokenizeElementsMock.mockReturnValue(dfds.map(({promise}) => rootToken(promise)));

    const consumed: string[] = [];
    const processor = makeProcessor({
      consumeRenderedElements: (rendered) => {
        for (const v of rendered) if (v !== null) consumed.push(v);
      },
    });

    const done = processor.process([]);

    dfds[0]!.resolve();
    await tick();
    expect(consumed).toEqual(['R0']);

    dfds[1]!.resolve();
    await tick();
    expect(consumed).toEqual(['R0', 'R1']);

    dfds[2]!.resolve();
    await done;
    expect(consumed).toEqual(['R0', 'R1', 'R2']);
  });

  test('out of order resolution: drain blocks on first PENDING', async () => {
    const d0 = Promise.withResolvers<void>();
    const d1 = Promise.withResolvers<void>();
    tokenizeElementsMock.mockReturnValue([
      rootToken(d0.promise),
      rootToken(d1.promise),
    ]);

    const consumed: string[] = [];
    const processor = makeProcessor({
      consumeRenderedElements: (rendered) => {
        for (const v of rendered) if (v !== null) consumed.push(v);
      },
    });

    const done = processor.process([]);

    d1.resolve();
    await tick();
    expect(consumed).toEqual([]);

    d0.resolve();
    await done;
    expect(consumed).toEqual(['R0', 'R1']);
  });

  test('containers and roots: consumed in document order', async () => {
    const d0 = Promise.withResolvers<void>();
    tokenizeElementsMock.mockReturnValue([
      containerOpenToken(),
      rootToken(d0.promise),
      containerCloseToken(),
    ]);

    const consumed: string[] = [];
    const processor = makeProcessor({
      renderContainerOpen: () => 'CO',
      renderContainerClose: () => 'CC',
      consumeRenderedElements: (rendered) => {
        for (const v of rendered) if (v !== null) consumed.push(v);
      },
    });

    const done = processor.process([]);

    d0.resolve();
    await done;

    expect(consumed).toEqual(['CO', 'R1', 'CC']);
  });

  test('fold callback is invoked with correct index', async () => {
    tokenizeElementsMock.mockReturnValue([
      containerOpenToken(),
      foldToken(),
    ]);

    const onProcessedTheFoldIndex = vi.fn().mockResolvedValue(undefined);
    const processor = makeProcessor({
      renderContainerOpen: () => 'CO',
      onProcessedTheFoldIndex,
    });

    await processor.process([]);
    expect(onProcessedTheFoldIndex).toHaveBeenCalledTimes(1);
    expect(onProcessedTheFoldIndex).toHaveBeenCalledWith(1);
  });

  test('later roots resolving during the fold await: fold runs once and tokens are consumed in document order', async () => {
    // Regression guard: if the fold is marked PROCESSED before its await, or if
    // walk() is reentrant, the walks started by the root resolutions consume
    // the trailing tokens before 'CO'.
    const d0 = Promise.withResolvers<void>();
    const d1 = Promise.withResolvers<void>();
    const foldDfd = Promise.withResolvers<void>();

    tokenizeElementsMock.mockReturnValue([
      containerOpenToken(),
      foldToken(),
      rootToken(d0.promise),
      rootToken(d1.promise),
      containerCloseToken(),
    ]);

    const allConsumed: string[] = [];
    const onProcessedTheFoldIndex = vi.fn(() => foldDfd.promise);
    const processor = makeProcessor({
      renderContainerOpen: () => 'CO',
      renderContainerClose: () => 'CC',
      onProcessedTheFoldIndex,
      consumeRenderedElements: (rendered) => {
        for (const v of rendered) if (v !== null) allConsumed.push(v);
      },
    });

    const done = processor.process([]);
    await tick();
    expect(allConsumed).toEqual(['CO']);

    d0.resolve();
    d1.resolve();
    await tick();
    expect(allConsumed).toEqual(['CO']);
    expect(onProcessedTheFoldIndex).toHaveBeenCalledTimes(1);

    foldDfd.resolve();
    await done;
    expect(allConsumed).toEqual(['CO', 'R2', 'R3', 'CC']);
    expect(onProcessedTheFoldIndex).toHaveBeenCalledTimes(1);
  });

  test('fold flushes above-fold roots before invoking onProcessedTheFoldIndex', async () => {
    // The server fold callback writes hydrateRootsUpTo. If it runs before the
    // above-fold root is consumed, the client tries to hydrate that root before
    // its DOM arrives. To get there, the below-fold root must resolve first.
    const dA = Promise.withResolvers<void>();
    const dB = Promise.withResolvers<void>();
    const foldDfd = Promise.withResolvers<void>();

    tokenizeElementsMock.mockReturnValue([
      rootToken(dA.promise),
      foldToken(),
      rootToken(dB.promise),
    ]);

    const events: string[] = [];
    const processor = makeProcessor({
      onProcessedTheFoldIndex: (i) => {
        events.push(`fold(${i}):start`);
        return foldDfd.promise.then(() => { events.push(`fold(${i}):end`); });
      },
      onLastProcessedRootIndex: (i) => { events.push(`onLastProcessedRootIndex(${i})`); },
      consumeRenderedElements: (rendered) => {
        const labels = rendered.filter((v): v is string => v !== null);
        events.push(`consume(${labels.join(',')})`);
      },
    });

    const done = processor.process([]);

    dB.resolve();
    await tick();
    expect(events).toEqual([]);

    dA.resolve();
    await tick();

    expect(events).toEqual([
      'consume(R0)',
      'onLastProcessedRootIndex(0)',
      'fold(1):start',
    ]);

    foldDfd.resolve();
    await done;

    expect(events).toEqual([
      'consume(R0)',
      'onLastProcessedRootIndex(0)',
      'fold(1):start',
      'fold(1):end',
      'consume(R2)',
      'onLastProcessedRootIndex(2)',
    ]);
  });

  test('a root whose render throws while the loop waits on an earlier root rejects process()', async () => {
    const d0 = Promise.withResolvers<void>();
    const d1 = Promise.withResolvers<void>();
    tokenizeElementsMock.mockReturnValue([
      rootToken(d0.promise),
      rootToken(d1.promise),
    ]);

    const consumed: Array<string | null> = [];
    const processor = makeProcessor({
      renderRootElement: (i) => {
        if (i === 1) throw new Error('render boom');
        return `R${i}`;
      },
      consumeRenderedElements: (rendered) => {
        consumed.push(...rendered);
      },
    });

    const done = processor.process([]);
    done.catch(() => {}); // checked below

    d1.resolve(); // root 1's render throws now, while the loop waits on root 0
    await tick();
    d0.resolve();

    await expect(done).rejects.toThrow('render boom');
    expect(consumed).toEqual(['R0']);
  });

  test('after an abort, process() returns without a pending root; allRootsSettled waits for it', async () => {
    const d0 = Promise.withResolvers<void>();
    tokenizeElementsMock.mockReturnValue([rootToken(d0.promise)]);
    const processor = makeProcessor();

    const done = processor.process([]);
    await tick();
    abortController.abort();
    const {allRootsSettled} = await done; // d0 is still pending

    let settled = false;
    void allRootsSettled.then(() => { settled = true; });
    await tick();
    expect(settled).toBe(false);

    d0.resolve();
    await allRootsSettled;
  });

  test('abort: pending entries are skipped; rendered entries still flush', async () => {
    const d0 = Promise.withResolvers<void>();
    const d1 = Promise.withResolvers<void>();
    const d2 = Promise.withResolvers<void>();
    tokenizeElementsMock.mockReturnValue([
      rootToken(d0.promise),
      rootToken(d1.promise),
      rootToken(d2.promise),
    ]);

    const consumed: string[] = [];
    const processor = makeProcessor({
      consumeRenderedElements: (rendered) => {
        for (const v of rendered) if (v !== null) consumed.push(v);
      },
    });

    const done = processor.process([]);

    d1.resolve();
    await tick();
    expect(consumed).toEqual([]);

    abortController.abort();
    // app code that honors the abort signal settles soon after it
    d0.resolve();
    d2.resolve();
    await done;

    expect(consumed).toEqual(['R1']);
  });
});

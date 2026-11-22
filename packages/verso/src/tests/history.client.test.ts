import { describe, test, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { HistoryManager, VERSO_HISTORY_FRAME_KEY } from '../core/client/history';

describe('HistoryManager', () => {

  let addEventListener: MockInstance<typeof window.addEventListener>;

  beforeEach(() => {
    history.replaceState(null, '');
    addEventListener = vi.spyOn(window, 'addEventListener');
  });

  // HistoryManager has no way to remove its popstate listener
  afterEach(() => {
    for (const [type, listener] of addEventListener.mock.calls) {
      window.removeEventListener(type, listener);
    }
    addEventListener.mockRestore();
  });

  test('stampgFrame merges into an existing object state', () => {
    history.replaceState({ myKey: 'myValue' }, '');
    const manager = new HistoryManager(vi.fn());
    manager.stampFrame({ reuseDom: false });

    const state = window.history.state;
    expect(state.myKey).toBe('myValue');
    expect(state[VERSO_HISTORY_FRAME_KEY]).toBeDefined();
    expect(state[VERSO_HISTORY_FRAME_KEY].options.reuseDom).toBe(false);
  });

  test('stampgFrame clobbers non-object state', () => {
    history.replaceState('not an object', '');
    const manager = new HistoryManager(vi.fn());
    manager.stampFrame({ reuseDom: true });

    const state = window.history.state;
    expect(state[VERSO_HISTORY_FRAME_KEY]).toBeDefined();
    expect(state[VERSO_HISTORY_FRAME_KEY].options.reuseDom).toBe(true);
  });

  // a Forward pop into the new frame reuses the options used to navigate to it
  test.each([true, false])('pushFrame stores the navigation options (reuseDom: %s) and pushes the url', (reuseDom) => {
    const manager = new HistoryManager(vi.fn());
    manager.pushFrame('/new-page', { reuseDom });

    expect(window.history.state[VERSO_HISTORY_FRAME_KEY].options).toEqual({ reuseDom });
    expect(window.location.pathname).toBe('/new-page');
  });

  test('getNavigateOptions returns options for a verso frame', () => {
    const manager = new HistoryManager(vi.fn());
    manager.stampFrame({ reuseDom: true });

    const opts = manager.getNavigateOptions();
    expect(opts).not.toBeNull();
    expect(opts!.reuseDom).toBe(true);
  });

  test('getNavigateOptions returns null for a foreign (non-verso) state', () => {
    history.replaceState({ someOtherApp: true }, '');
    const manager = new HistoryManager(vi.fn());

    expect(manager.getNavigateOptions()).toBeNull();
  });

  test('onPopState ignores foreign frames', () => {
    const onPop = vi.fn();
    const manager = new HistoryManager(onPop);
    manager.installListener();

    window.dispatchEvent(new PopStateEvent('popstate', { state: { notVerso: true } }));

    expect(onPop).not.toHaveBeenCalled();
  });

  test('onPopState fires for a verso frame', () => {
    const onPop = vi.fn(async () => {});
    const manager = new HistoryManager(onPop);
    manager.installListener();

    const versoState = { [VERSO_HISTORY_FRAME_KEY]: { options: { reuseDom: false } } };
    window.dispatchEvent(new PopStateEvent('popstate', { state: versoState }));

    expect(onPop).toHaveBeenCalledTimes(1);
    expect(onPop).toHaveBeenCalledWith(expect.stringMatching(/^\//), { reuseDom: false });
  });

});

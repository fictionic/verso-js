import { describe, test, expect, vi, beforeEach, type MockInstance } from 'vitest';
import { ClientNavigationManager, type NavigationState, type StartNavigation } from '../core/client/navigation';
import { Resolver, type RouteResolution } from '../core/common/resolver';
import { getRLS } from '../core/common/RequestLocalStorage';
import { silenced } from '../util/promise';
import { tick, untilAborted } from './util/promise';
import { stubEndpoint, stubPage } from './helpers/stubHandlers';

const { setWindowLocation } = vi.hoisted(() => ({
  setWindowLocation: vi.fn<typeof import('../core/client/location').setWindowLocation>(),
}));
vi.mock('../core/client/location', () => ({ setWindowLocation }));

function makeResolution(routeName = 'home'): RouteResolution {
  return {
    kind: 'response',
    routeName,
    statusCode: 200,
    handler: stubPage(() => []),
  };
}

// a resolution that stays pending until its navigation is aborted, then
// rejects. models app code that honors the abort signal, as Fetch does.
function untilNavigationAborted(req: Request): Promise<never> {
  return untilAborted(req.signal);
}

function makeStart(
  url = 'http://localhost/',
  onSignal?: (s: AbortSignal) => void,
): StartNavigation {
  return (signal) => {
    onSignal?.(signal);
    return new Request(url, { signal });
  };
}

describe('ClientNavigationManager', () => {

  let manager: ClientNavigationManager;
  let resolver: Resolver;
  let resolveRoute: MockInstance<Resolver['resolveRoute']>;

  beforeEach(async () => {
    resolver = new Resolver({}, () => null, []);
    resolveRoute = vi.spyOn(resolver, 'resolveRoute');
    manager = new ClientNavigationManager(resolver);
    resolveRoute.mockResolvedValueOnce(makeResolution());
    await manager.requestNavigation(makeStart(), vi.fn(async () => {}));
    resolveRoute.mockClear();
  });

  describe('a single navigation', () => {
    test('sets pending state with the requested url while resolution is in flight', async () => {
      resolveRoute.mockImplementationOnce(untilNavigationAborted);
      const nav = manager.requestNavigation(makeStart('http://localhost/slow'), vi.fn(async () => {}));

      // setPending runs before requestNavigation yields
      const state = manager.getState();
      expect(state.status).toBe('pending');
      if (state.status === 'pending') {
        expect(state.requestedUrl).toBe('http://localhost/slow');
      }

      void nav;
    });

    test('commits and goes idle with the resolved route', async () => {
      resolveRoute.mockResolvedValueOnce(makeResolution('page-a'));
      const commit = vi.fn(async () => {});
      await manager.requestNavigation(makeStart('http://localhost/a'), commit);

      expect(commit).toHaveBeenCalledTimes(1);
      const state = manager.getState();
      expect(state.status).toBe('idle');
      if (state.status === 'idle') {
        expect(state.routeName).toBe('page-a');
        expect(state.location).toBe('http://localhost/a');
      }
    });
  });

  describe('hydration', () => {
    beforeEach(() => {
      manager = new ClientNavigationManager(resolver);
    });

    test('state is not readable before hydration', () => {
      expect(() => manager.getState()).toThrow('prior to hydration');
    });

    test('hydration is idle with the resolved route during commit, and never emits pending', async () => {
      const statuses: string[] = [];
      manager.subscribe(() => statuses.push(manager.getState().status));
      resolveRoute.mockResolvedValueOnce(makeResolution('home'));
      let stateInCommit: NavigationState | undefined;
      await manager.requestNavigation(makeStart('http://localhost/'), vi.fn(async () => {
        stateInCommit = manager.getState();
      }));
      expect(stateInCommit).toEqual({ status: 'idle', routeName: 'home', location: 'http://localhost/' });
      expect(statuses).not.toContain('pending');
    });

    test('a navigation that interrupts hydration before resolution emits pending, then idle', async () => {
      const statuses: string[] = [];
      manager.subscribe(() => statuses.push(manager.getState().status));
      resolveRoute.mockImplementationOnce(untilNavigationAborted);
      resolveRoute.mockResolvedValueOnce(makeResolution('page-b'));
      const hydration = manager.requestNavigation(makeStart(), vi.fn(async () => {}));
      const nav = manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
      await nav;
      await silenced(hydration);
      expect(statuses).toEqual(['pending', 'idle']);
      expect(manager.getState()).toMatchObject({ status: 'idle', routeName: 'page-b' });
    });

    test('a navigation that interrupts hydration during commit emits pending, then idle', async () => {
      const statuses: string[] = [];
      manager.subscribe(() => statuses.push(manager.getState().status));
      resolveRoute.mockResolvedValueOnce(makeResolution('home'));
      resolveRoute.mockResolvedValueOnce(makeResolution('page-b'));
      const commitGate = Promise.withResolvers<void>();
      const hydration = manager.requestNavigation(makeStart(), () => commitGate.promise);
      await tick(); // hydration resolves and enters commit
      const nav = manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
      commitGate.resolve(); // the interrupted hydration commit finishes
      await nav;
      await silenced(hydration);
      expect(statuses).toEqual(['idle', 'pending', 'idle']);
      expect(manager.getState()).toMatchObject({ status: 'idle', routeName: 'page-b' });
    });
  });

  describe('getPageResolution', () => {
    test('follows a same-origin redirect to the redirected route', async () => {
      // same-origin is relative to the jsdom location
      const redirectLocation = new URL('/new', window.location.origin).href;
      resolveRoute
        .mockResolvedValueOnce({ kind: 'response', routeName: 'old', statusCode: 302, redirectLocation, handler: stubPage(() => []) })
        .mockResolvedValueOnce(makeResolution('new'));
      const commit = vi.fn(async () => {});
      await manager.requestNavigation(makeStart('http://localhost/old'), commit);

      expect(resolveRoute).toHaveBeenCalledTimes(2);
      expect(commit).toHaveBeenCalledTimes(1);
      const state = manager.getState();
      expect(state.status).toBe('idle');
      if (state.status === 'idle') {
        expect(state.routeName).toBe('new');
        expect(state.location).toBe(redirectLocation);
      }
    });

    test('follows a cross-origin redirect by setting the window location, without commit or revert', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const redirectLocation = 'https://other.example.com/x';
      resolveRoute.mockResolvedValueOnce({ kind: 'response', routeName: 'old', statusCode: 302, redirectLocation, handler: stubPage(() => []) });
      const commit = vi.fn(async () => {});
      // never settles; the browser leaves the page
      void manager.requestNavigation(makeStart('http://localhost/old'), commit);
      await vi.waitFor(() => expect(setWindowLocation).toHaveBeenCalledWith(redirectLocation));
      await tick();
      expect(commit).not.toHaveBeenCalled();
      expect(manager.getState()).toEqual({ status: 'pending', requestedUrl: 'http://localhost/old' });
      info.mockRestore();
    });

    test('a navigation after a cross-origin redirect can start', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const redirectLocation = 'https://other.example.com/download';
      resolveRoute
        .mockResolvedValueOnce({ kind: 'response', routeName: 'old', statusCode: 302, redirectLocation, handler: stubPage(() => []) })
        .mockResolvedValueOnce(makeResolution('b'));
      const navA = manager.requestNavigation(makeStart('http://localhost/old'), vi.fn(async () => {}));
      await vi.waitFor(() => expect(setWindowLocation).toHaveBeenCalledWith(redirectLocation));

      // the page did not unload, for example because the url gave a download
      await manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
      await silenced(navA);

      expect(manager.getState()).toMatchObject({ status: 'idle', routeName: 'b' });
      info.mockRestore();
    });

    test('rejects a same-origin redirect loop at the max resolution depth', async () => {
      const redirectLocation = new URL('/loop', window.location.origin).href;
      let calls = 0;
      resolveRoute.mockImplementation(async () => {
        // guard so a broken depth check fails the test instead of hanging it
        if (++calls > 100) throw new Error('runaway redirect loop');
        return { kind: 'response', routeName: 'loop', statusCode: 302, redirectLocation, handler: stubPage(() => []) };
      });
      const commit = vi.fn(async () => {});
      await expect(
        manager.requestNavigation(makeStart('http://localhost/loop'), commit),
      ).rejects.toThrow('max resolution depth exceeded');
      expect(commit).not.toHaveBeenCalled();
    });
  });

  describe('failure before commit', () => {
    test.each<[string, () => Promise<RouteResolution>, string]>([
      ['a resolver error', async () => { throw new Error('boom'); }, 'boom'],
      ['no route match', async () => ({ kind: 'not-found' }), 'no route matched'],
      ['a resolution error', async () => ({ kind: 'error', cause: new Error('boom') }), 'Error during route resolution'],
      ['a status that forbids a body', async () => ({ kind: 'response', routeName: 'x', statusCode: 204, handler: stubPage(() => []) }), 'has no contents'],
      ['an endpoint', async () => ({ kind: 'response', routeName: 'x', statusCode: 200, handler: stubEndpoint() }), 'only supports page handlers'],
    ])('%s rejects and reverts to the previous idle state', async (_, resolve, message) => {
      const before = manager.getState();
      const statuses: string[] = [];
      manager.subscribe(() => statuses.push(manager.getState().status));
      resolveRoute.mockImplementationOnce(resolve);
      const commit = vi.fn(async () => {});
      await expect(
        manager.requestNavigation(makeStart('http://localhost/x'), commit),
      ).rejects.toThrow(message);
      expect(commit).not.toHaveBeenCalled();
      expect(statuses).toEqual(['pending', 'idle']);
      // the same object, so useSyncExternalStore sees no change from before the navigation
      expect(manager.getState()).toBe(before);
    });

    test('a resolution error rejects with the resolution cause', async () => {
      const cause = new Error('boom');
      resolveRoute.mockResolvedValueOnce({ kind: 'error', cause });
      await expect(
        manager.requestNavigation(makeStart('http://localhost/x'), vi.fn(async () => {})),
      ).rejects.toHaveProperty('cause', cause);
    });

    test('a failure after superseding another navigation reverts to the last settled state', async () => {
      const before = manager.getState();
      resolveRoute.mockImplementationOnce(untilNavigationAborted);
      resolveRoute.mockRejectedValueOnce(new Error('boom'));
      const navA = manager.requestNavigation(makeStart('http://localhost/a'), vi.fn(async () => {}));
      const navB = manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
      await expect(navB).rejects.toThrow('boom');
      await silenced(navA);
      expect(manager.getState()).toBe(before);
    });

    test('a superseded navigation does not revert', async () => {
      const statuses: string[] = [];
      manager.subscribe(() => statuses.push(manager.getState().status));
      resolveRoute.mockImplementationOnce(untilNavigationAborted);
      resolveRoute.mockResolvedValueOnce(makeResolution('page-b'));
      const navA = manager.requestNavigation(makeStart('http://localhost/a'), vi.fn(async () => {}));
      const navB = manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
      await navB;
      await silenced(navA);
      expect(statuses).toEqual(['pending', 'pending', 'idle']);
    });

    test('a commit failure does not revert', async () => {
      resolveRoute.mockResolvedValueOnce(makeResolution('page-x'));
      await expect(
        manager.requestNavigation(makeStart('http://localhost/x'), vi.fn(async () => {
          throw new Error('commit boom');
        })),
      ).rejects.toThrow('commit boom');
      expect(manager.getState()).toEqual({ status: 'pending', requestedUrl: 'http://localhost/x' });
    });
  });

  describe('supersession', () => {
    test('the superseded navigation does not commit or go idle; the winner does', async () => {
      const commitA = vi.fn(async () => {});
      const commitB = vi.fn(async () => {});

      resolveRoute.mockImplementationOnce(untilNavigationAborted);
      resolveRoute.mockResolvedValueOnce(makeResolution('page-b'));

      const navA = manager.requestNavigation(makeStart(), commitA);
      const navB = manager.requestNavigation(makeStart(), commitB);

      await navB;
      await navA;

      expect(commitA).not.toHaveBeenCalled();
      expect(commitB).toHaveBeenCalledTimes(1);
      const state = manager.getState();
      expect(state.status).toBe('idle');
      if (state.status === 'idle') {
        expect(state.routeName).toBe('page-b');
      }
    });

    test('requestNavigation for the superseded navigation resolves rather than rejects', async () => {
      resolveRoute.mockImplementationOnce(untilNavigationAborted);
      resolveRoute.mockResolvedValueOnce(makeResolution());

      const navA = manager.requestNavigation(makeStart(), vi.fn(async () => {}));
      const navB = manager.requestNavigation(makeStart(), vi.fn(async () => {}));

      await navB;
      await expect(navA).resolves.toBeUndefined();
    });

    test('the superseded navigation has its AbortSignal aborted synchronously', async () => {
      let signalA: AbortSignal | undefined;
      const startA = makeStart('http://localhost/', (s) => { signalA = s; });

      resolveRoute.mockImplementationOnce(untilNavigationAborted);
      resolveRoute.mockResolvedValueOnce(makeResolution());

      const navA = manager.requestNavigation(startA, vi.fn(async () => {}));
      expect(signalA).toBeDefined();
      expect(signalA!.aborted).toBe(false);

      const navB = manager.requestNavigation(makeStart(), vi.fn(async () => {}));
      expect(signalA!.aborted).toBe(true);

      await navB;
      await silenced(navA);
    });

    test('a navigation superseded during its commit does not go idle', async () => {
      const states: NavigationState[] = [];
      manager.subscribe(() => states.push(manager.getState()));
      const commitGate = Promise.withResolvers<void>();
      let committingA = false;
      resolveRoute
        .mockResolvedValueOnce(makeResolution('a'))
        .mockResolvedValueOnce(makeResolution('b'));

      const navA = manager.requestNavigation(makeStart('http://localhost/a'), async () => {
        committingA = true;
        await commitGate.promise;
      });
      await vi.waitFor(() => expect(committingA).toBe(true));
      const navB = manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
      commitGate.resolve();
      await navB;
      await silenced(navA);

      expect(states.map((s) => s.status)).toEqual(['pending', 'pending', 'idle']);
      expect(states).not.toContainEqual(expect.objectContaining({ status: 'idle', routeName: 'a' }));
    });

    test('a burst of requests runs only the first and the last; pending follows the newest', async () => {
      const states: NavigationState[] = [];
      manager.subscribe(() => states.push(manager.getState()));
      resolveRoute.mockImplementation(async (req) => {
        const path = new URL(req.url).pathname;
        if (path === '/a') return untilNavigationAborted(req);
        return makeResolution(path.slice(1));
      });
      const commitA = vi.fn(async () => {});
      const commitB = vi.fn(async () => {});
      const commitC = vi.fn(async () => {});

      const navA = manager.requestNavigation(makeStart('http://localhost/a'), commitA);
      const navB = manager.requestNavigation(makeStart('http://localhost/b'), commitB);
      const navC = manager.requestNavigation(makeStart('http://localhost/c'), commitC);
      await navC;
      await navB;
      await silenced(navA);

      expect(resolveRoute.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(['/a', '/c']);
      expect(commitA).not.toHaveBeenCalled();
      expect(commitB).not.toHaveBeenCalled();
      expect(commitC).toHaveBeenCalledTimes(1);
      expect(states).toEqual([
        { status: 'pending', requestedUrl: 'http://localhost/a' },
        { status: 'pending', requestedUrl: 'http://localhost/c' },
        { status: 'idle', routeName: 'c', location: 'http://localhost/c' },
      ]);
    });
  });

  describe('subscribe', () => {
    test('an unsubscribed listener gets no more emits', async () => {
      const listener = vi.fn();
      const unsubscribe = manager.subscribe(listener);
      unsubscribe();
      resolveRoute.mockResolvedValueOnce(makeResolution('a'));

      await manager.requestNavigation(makeStart('http://localhost/a'), vi.fn(async () => {}));

      expect(listener).not.toHaveBeenCalled();
    });
  });

  // the client RLS is one global, so the app code of an interrupted navigation
  // must settle before the next navigation starts
  describe('abandoned resolution', () => {
    test('a newer navigation waits for the abandoned resolution to settle', async () => {
      const gateA = Promise.withResolvers<void>();
      const commitA = vi.fn(async () => {});
      const commitB = vi.fn(async () => {});
      resolveRoute
        .mockImplementationOnce(async () => {
          await gateA.promise; // app code in A that has not stopped yet
          return makeResolution('a');
        })
        .mockResolvedValueOnce(makeResolution('b'));

      const navA = manager.requestNavigation(makeStart('http://localhost/a'), commitA);
      const navB = manager.requestNavigation(makeStart('http://localhost/b'), commitB);
      await tick();
      expect(resolveRoute).toHaveBeenCalledTimes(1); // B has not started

      gateA.resolve();
      await navB;
      await silenced(navA);

      expect(commitA).not.toHaveBeenCalled();
      expect(commitB).toHaveBeenCalledTimes(1);
      expect(manager.getState()).toMatchObject({ status: 'idle', routeName: 'b' });
    });

    test('an aborted navigation does not follow a redirect', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const gateA = Promise.withResolvers<void>();
      const redirectLocation = new URL('/a2', window.location.origin).href;
      resolveRoute.mockImplementation(async (req) => {
        const path = new URL(req.url).pathname;
        if (path === '/a') {
          await gateA.promise; // A's app code settles after B aborted A
          return { kind: 'response', routeName: 'a', statusCode: 302, redirectLocation, handler: stubPage(() => []) };
        }
        return makeResolution(path);
      });

      const navA = manager.requestNavigation(makeStart('http://localhost/a'), vi.fn(async () => {}));
      const navB = manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
      gateA.resolve();
      await navB;
      await silenced(navA);

      const requested = resolveRoute.mock.calls.map(([req]) => new URL(req.url).pathname);
      expect(requested).toEqual(['/a', '/b']);
      info.mockRestore();
    });

    test('a resolution that settles after a newer navigation started does not use its RLS', async () => {
      const RLS = getRLS<{ owner?: string }>();
      const gateA = Promise.withResolvers<void>();
      const gateB = Promise.withResolvers<void>();
      let ownerSeenByB: string | undefined;
      resolveRoute
        .mockImplementationOnce(async () => {
          await gateA.promise;
          RLS().owner = 'A'; // app code in A, after B started
          return makeResolution('a');
        })
        .mockImplementationOnce(async () => {
          RLS().owner = 'B';
          await gateB.promise;
          ownerSeenByB = RLS().owner;
          return makeResolution('b');
        });

      const navA = manager.requestNavigation(makeStart('http://localhost/a'), vi.fn(async () => {}));
      const navB = manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
      await tick(); // enough for B to start, if it does not wait for A
      gateA.resolve();
      await tick();
      gateB.resolve();
      await navB;
      await silenced(navA);

      expect(ownerSeenByB).toBe('B');
    });
  });

  describe('window.__versoNavigation', () => {
    describe('waitForIdle', () => {
      test('resolves immediately when no navigation is in flight', async () => {
        await expect(window.__versoNavigation.waitForIdle()).resolves.toBeUndefined();
      });

      test('stays pending during hydration until the first navigation settles', async () => {
        manager = new ClientNavigationManager(resolver);
        const wait = window.__versoNavigation.waitForIdle();
        let idle = false;
        void wait.then(() => { idle = true; });

        await tick();
        expect(idle).toBe(false);

        const resolution = Promise.withResolvers<RouteResolution>();
        resolveRoute.mockReturnValueOnce(resolution.promise);
        const nav = manager.requestNavigation(makeStart(), vi.fn(async () => {}));

        await tick();
        expect(resolveRoute).toHaveBeenCalledTimes(1);
        expect(idle).toBe(false);

        resolution.resolve(makeResolution());
        await nav;
        await expect(wait).resolves.toBeUndefined();
      });

      test('stays pending while a navigation is in flight and resolves when it settles', async () => {
        const resolution = Promise.withResolvers<RouteResolution>();
        resolveRoute.mockReturnValueOnce(resolution.promise);
        const nav = manager.requestNavigation(makeStart(), vi.fn(async () => {}));

        const wait = window.__versoNavigation.waitForIdle();
        let idle = false;
        void wait.then(() => { idle = true; });

        await tick();
        expect(resolveRoute).toHaveBeenCalledTimes(1);
        expect(idle).toBe(false);

        resolution.resolve(makeResolution());
        await nav;
        await expect(wait).resolves.toBeUndefined();
      });

      test('stays pending when a navigation interrupts hydration, until the navigation settles', async () => {
        manager = new ClientNavigationManager(resolver);
        const wait = window.__versoNavigation.waitForIdle();
        let idle = false;
        void wait.then(() => { idle = true; });
        const resolutionB = Promise.withResolvers<RouteResolution>();
        resolveRoute
          .mockImplementationOnce(untilNavigationAborted)
          .mockReturnValueOnce(resolutionB.promise);

        const hydration = manager.requestNavigation(makeStart(), vi.fn(async () => {}));
        const nav = manager.requestNavigation(makeStart('http://localhost/b'), vi.fn(async () => {}));
        // hydration is interrupted and has settled, and the navigation has started
        await vi.waitFor(() => expect(resolveRoute).toHaveBeenCalledTimes(2));
        await tick();
        expect(idle).toBe(false);

        resolutionB.resolve(makeResolution('b'));
        await nav;
        await silenced(hydration);
        await expect(wait).resolves.toBeUndefined();
      });
    });

    describe('waitForNextIdle', () => {
      test('resolves once the next navigation settles', async () => {
        const next = window.__versoNavigation.waitForNextIdle();

        resolveRoute.mockResolvedValueOnce(makeResolution('page-a'));
        await manager.requestNavigation(makeStart(), vi.fn(async () => {}));

        await expect(next).resolves.toBeUndefined();
      });

      test('waits for the superseding navigation to settle', async () => {
        const next = window.__versoNavigation.waitForNextIdle();
        let idle = false;
        void next.then(() => { idle = true; });

        const resolutionB = Promise.withResolvers<RouteResolution>();
        resolveRoute.mockImplementationOnce(untilNavigationAborted);
        resolveRoute.mockReturnValueOnce(resolutionB.promise);

        const navA = manager.requestNavigation(makeStart(), vi.fn(async () => {}));
        const navB = manager.requestNavigation(makeStart(), vi.fn(async () => {}));

        await navA;
        await tick();
        expect(resolveRoute).toHaveBeenCalledTimes(2);
        expect(idle).toBe(false);

        resolutionB.resolve(makeResolution('page-b'));
        await navB;
        await expect(next).resolves.toBeUndefined();
      });
    });
  });

});

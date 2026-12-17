import {describe, test, expect, beforeEach, afterEach, onTestFinished, vi} from 'vitest';
import {useState, type ReactElement} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {ReactRootManager} from '../core/client/roots';
import {BodyElementTransitioner} from '../core/client/transitioners/body';
import {RootContainer} from '../core/common/components/RootContainer';
import {Root} from '../core/common/components/Root';
import {tick} from './util/promise';
import {PAGE_ROOT_ELEMENT_ATTR, PAGE_ELEMENT_TOKEN_IDX_ATTR} from '../core/common/constants';
import {mockAbortState} from './helpers/mockAbort';

// mocked so that the tests do not need RLS
vi.mock('../core/common/abort');

let abortController: AbortController;

async function mount(manager: ReactRootManager, elements: ReactElement[]) {
  await new BodyElementTransitioner(manager, {reuseDom: false}).transitionElements(elements);
}

async function transition(manager: ReactRootManager, elements: ReactElement[], reuseDom: boolean) {
  await new BodyElementTransitioner(manager, {reuseDom}).transitionElements(elements);
}

const rootNodes = (): HTMLElement[] =>
  Array.from(document.body.querySelectorAll<HTMLElement>(`[${PAGE_ROOT_ELEMENT_ATTR}]`));

function Counter({label}: {label: string}) {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount((c) => c + 1)}>{label}:{count}</button>;
}

// a root DOM node with no React root, as a skipped hydration leaves it
function plantLostRoot(index: number, text: string): HTMLElement {
  const node = document.createElement('div');
  node.setAttribute(PAGE_ELEMENT_TOKEN_IDX_ATTR, String(index));
  node.setAttribute(PAGE_ROOT_ELEMENT_ATTR, '');
  node.textContent = text;
  document.body.appendChild(node);
  return node;
}

function Boom(): never {
  throw new Error('boom');
}

// react 19 sends an uncaught render error to reportError, which fires a window
// error event. this collects those errors and stops jsdom from reporting them.
function catchWindowErrors(): unknown[] {
  const errors: unknown[] = [];
  const onError = (e: ErrorEvent) => {
    e.preventDefault();
    errors.push(e.error);
  };
  window.addEventListener('error', onError);
  onTestFinished(() => window.removeEventListener('error', onError));
  return errors;
}

// mounts a Counter and clicks it once, so its state is 1
async function mountClickedCounter(manager: ReactRootManager) {
  await mount(manager, [<Counter label="A" />]);
  const button = rootNodes()[0]!.querySelector('button')!;
  flushSync(() => button.click());
  expect(button.textContent).toBe('A:1');
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  // the transitioner calls flushSync outside act(), so opt out of the act() warning
  (globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = false;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  abortController = mockAbortState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BodyElementTransitioner', () => {
  describe('fresh path (reuseDom: false)', () => {
    test('renders roots into the body in document order', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<div>A</div>, <div>B</div>]);
      expect(rootNodes().map((n) => n.textContent)).toEqual(['A', 'B']);
    });

    test("wraps a RootContainer's children in a div carrying its props", async () => {
      const manager = new ReactRootManager();
      await mount(manager, [
        <RootContainer id="c" className="wrap">
          <div>INNER</div>
        </RootContainer>,
      ]);
      const container = document.body.querySelector('div#c.wrap');
      expect(container).not.toBeNull();
      expect(container!.querySelector(`[${PAGE_ROOT_ELEMENT_ATTR}]`)?.textContent).toBe('INNER');
    });

    test('a fresh transition tears down the previous page and renders anew', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<div>OLD</div>]);
      const oldNode = rootNodes()[0]!;

      await transition(manager, [<div>NEW</div>], false);

      const roots = rootNodes();
      expect(roots).toHaveLength(1);
      expect(roots[0]).not.toBe(oldNode);
      expect(document.body.contains(oldNode)).toBe(false);
      expect(roots[0]!.textContent).toBe('NEW');
    });

    test('a fresh transition to a page with no elements tears down the previous page', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<div>OLD</div>]);
      const oldNode = rootNodes()[0]!;

      await transition(manager, [], false);

      expect(rootNodes()).toHaveLength(0);
      expect(document.body.contains(oldNode)).toBe(false);
    });

    test('resets React component state', async () => {
      const manager = new ReactRootManager();
      await mountClickedCounter(manager);

      await transition(manager, [<Counter label="B" />], false);

      expect(rootNodes()[0]!.textContent).toBe('B:0');
    });

    test('a root that throws during render is reported and left empty; later roots still render', async () => {
      const manager = new ReactRootManager();
      const errors = catchWindowErrors();

      await mount(manager, [<Boom />, <div>B</div>]);

      expect(errors).toEqual([expect.objectContaining({message: 'boom'})]);
      expect(rootNodes().map((n) => n.innerHTML)).toEqual(['', '<div>B</div>']);
    });
  });

  describe('reuse path (reuseDom: true), matching shape', () => {
    test('reuses the existing DOM node and reconciles new content in place', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<div>A</div>]);
      const node = rootNodes()[0];

      await transition(manager, [<div>B</div>], true);

      const after = rootNodes()[0];
      expect(after).toBe(node);
      expect(after!.textContent).toBe('B');
    });

    test('keeps React component state in a reused root', async () => {
      const manager = new ReactRootManager();
      await mountClickedCounter(manager);

      await transition(manager, [<Counter label="B" />], true);

      // new props, old state
      expect(rootNodes()[0]!.textContent).toBe('B:1');
    });

    test('updates a reused container\'s attrs in place', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [
        <RootContainer id="c" className="old">
          <div>X</div>
        </RootContainer>,
      ]);
      const container = document.body.querySelector('#c') as HTMLElement;

      await transition(
        manager,
        [
          <RootContainer id="c" className="new">
            <div>X</div>
          </RootContainer>,
        ],
        true,
      );

      expect(document.body.querySelector('#c')).toBe(container);
      expect(container.className).toBe('new');
    });

    test("replaces a reused root's attrs with the new attrs", async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<Root id="x" className="old"><div>A</div></Root>]);
      const node = rootNodes()[0]!;

      await transition(manager, [<Root className="new"><div>B</div></Root>], true);

      expect(rootNodes()[0]).toBe(node);
      expect(node.className).toBe('new');
      expect(node.hasAttribute('id')).toBe(false);
      expect(node.getAttribute(PAGE_ELEMENT_TOKEN_IDX_ATTR)).toBe('0');
      expect(node.hasAttribute(PAGE_ROOT_ELEMENT_ATTR)).toBe(true);
      expect(node.textContent).toBe('B');
    });

    test('a reused root that throws during render is reported and left empty; later roots are still reused', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<div>A</div>, <div>B</div>]);
      const [node0, node1] = rootNodes();
      const errors = catchWindowErrors();

      await transition(manager, [<Boom />, <div>B2</div>], true);

      expect(errors).toEqual([expect.objectContaining({message: 'boom'})]);
      expect(rootNodes()).toEqual([node0, node1]);
      expect(node0!.innerHTML).toBe('');
      expect(node1!.innerHTML).toBe('<div>B2</div>');
    });
  });

  describe('reuse path bail-out cascade', () => {
    test('new page has more elements: prefix reused, extra appended fresh', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<div>A</div>]);
      const node0 = rootNodes()[0];

      await transition(manager, [<div>A2</div>, <div>B2</div>], true);

      const roots = rootNodes();
      expect(roots).toHaveLength(2);
      expect(roots[0]).toBe(node0);
      expect(roots[0]!.textContent).toBe('A2');
      expect(roots[1]).not.toBe(node0);
      expect(roots[1]!.textContent).toBe('B2');
    });

    test('new page has fewer elements: trailing old nodes are cleared', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<div>A</div>, <div>B</div>]);
      const [node0, node1] = rootNodes();

      await transition(manager, [<div>C</div>], true);

      const roots = rootNodes();
      expect(roots).toHaveLength(1);
      expect(roots[0]).toBe(node0);
      expect(roots[0]!.textContent).toBe('C');
      expect(document.body.contains(node1!)).toBe(false);
    });

    test('kind mismatch: tears down from the mismatch and re-renders fresh', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [
        <RootContainer id="c">
          <div>INNER</div>
        </RootContainer>,
      ]);
      expect(document.body.querySelector('#c')).not.toBeNull();

      await transition(manager, [<div>ROOT</div>], true);

      expect(document.body.querySelector('#c')).toBeNull();
      const roots = rootNodes();
      expect(roots).toHaveLength(1);
      expect(roots[0]!.textContent).toBe('ROOT');
    });

    test('a lost React root: tears down from that root and re-renders fresh', async () => {
      const manager = new ReactRootManager();
      const lostNode = plantLostRoot(0, 'A');
      // root 1 has a React root, so the teardown must unmount it
      const nodeB = document.createElement('div');
      nodeB.setAttribute(PAGE_ELEMENT_TOKEN_IDX_ATTR, '1');
      nodeB.setAttribute(PAGE_ROOT_ELEMENT_ATTR, '');
      document.body.appendChild(nodeB);
      const rootB = createRoot(nodeB);
      manager.registerReactRoot(rootB, 1);
      flushSync(() => rootB.render(<div>B</div>));
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});

      await transition(manager, [<div>A2</div>, <div>B2</div>], true);

      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('could not find existing ReactRoot for element 0'));
      expect(document.body.contains(lostNode)).toBe(false);
      expect(document.body.contains(nodeB)).toBe(false);
      expect(rootNodes().map((n) => n.textContent)).toEqual(['A2', 'B2']);
      // registerReactRoot logs if the old root 1 was not unmounted
      expect(error).not.toHaveBeenCalled();
    });

    test('a lost React root after a reused root: keeps the prefix', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [<div>A</div>]);
      const node0 = rootNodes()[0]!;
      const lostNode = plantLostRoot(1, 'B');

      await transition(manager, [<div>A2</div>, <div>B2</div>], true);

      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('could not find existing ReactRoot for element 1'));
      const roots = rootNodes();
      expect(roots).toHaveLength(2);
      expect(roots[0]).toBe(node0);
      expect(roots[0]!.textContent).toBe('A2');
      expect(roots[1]).not.toBe(lostNode);
      expect(document.body.contains(lostNode)).toBe(false);
      expect(roots[1]!.textContent).toBe('B2');
    });

    test('a container that closes early: removes the extra child and goes on outside the container', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [
        <RootContainer id="c">
          <div>A</div>
          <div>B</div>
        </RootContainer>,
      ]);
      const container = document.body.querySelector('#c') as HTMLElement;
      const [nodeA, nodeB] = rootNodes();
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await transition(manager, [
        <RootContainer id="c">
          <div>A2</div>
        </RootContainer>,
        <div>D</div>,
      ], true);

      expect(document.body.querySelector('#c')).toBe(container);
      expect(rootNodes()[0]).toBe(nodeA);
      expect(nodeA!.textContent).toBe('A2');
      expect(document.body.contains(nodeB!)).toBe(false);
      expect(Array.from(container.children)).toEqual([nodeA]);
      const [, nodeD] = Array.from(document.body.children);
      expect(document.body.children).toHaveLength(2);
      expect(nodeD!.textContent).toBe('D');
    });

    test('a container with more children: appends the new child into the container', async () => {
      const manager = new ReactRootManager();
      await mount(manager, [
        <RootContainer id="c">
          <div>A</div>
        </RootContainer>,
        <div>X</div>,
      ]);
      const container = document.body.querySelector('#c') as HTMLElement;
      const [nodeA, nodeX] = rootNodes();
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await transition(manager, [
        <RootContainer id="c">
          <div>A2</div>
          <div>B2</div>
        </RootContainer>,
      ], true);

      expect(document.body.querySelector('#c')).toBe(container);
      expect(document.body.contains(nodeX!)).toBe(false);
      expect(Array.from(document.body.children)).toEqual([container]);
      expect(Array.from(container.children).map((n) => n.textContent)).toEqual(['A2', 'B2']);
      expect(container.children[0]).toBe(nodeA);
    });
  });

  describe('abort', () => {
    test('an already-aborted signal short-circuits: no DOM mutation', async () => {
      const manager = new ReactRootManager();
      abortController.abort();

      await transition(manager, [<div>A</div>], false);

      expect(rootNodes()).toHaveLength(0);
    });

    // the browser has no AsyncLocalStorage, so root work must settle before the
    // next navigation replaces the RLS
    test('after an abort, the transition waits for a pending root to settle', async () => {
      const manager = new ReactRootManager();
      const gate = Promise.withResolvers<void>();
      let done = false;
      const transitioning = transition(manager, [<Root when={gate.promise}><div>A</div></Root>], false)
        .then(() => { done = true; });
      await tick();

      abortController.abort();
      await tick();
      expect(done).toBe(false);

      gate.resolve();
      await transitioning;
      expect(done).toBe(true);
    });

    test('an abort while waiting on a root does not mount a later root that already rendered', async () => {
      const manager = new ReactRootManager();
      const gate = Promise.withResolvers<void>();
      const transitioning = transition(manager, [
        <Root when={gate.promise}><div>A</div></Root>,
        <div>B</div>, // renders at once, but waits behind A
      ], false);
      await tick();

      abortController.abort();
      gate.resolve(); // app code that honors the signal settles
      await transitioning;

      expect(rootNodes()).toHaveLength(0);
    });
  });
});

import type {ReactElement} from 'react';
import {TOKEN, tokenizeElements, type PageElementToken} from '../common/tokenizeElements';
import {scheduleRootRender} from './components/Root';
import type {MaybePromise} from '../../util/promise';
import type {RenderableHTMLAttributes} from './components/attrs';
import {didAbort, getAbortPromise} from './abort';
import {exhaustive} from '../../util/invariant';

export type ProcessorOpts<RenderedElement> = {
  renderContainerOpen: (index: number, attrs: RenderableHTMLAttributes) => RenderedElement,
  renderContainerClose: (index: number) => RenderedElement,
  renderRootElement: (index: number, element: ReactElement, attrs: RenderableHTMLAttributes) => RenderedElement,
  onLastProcessedRootIndex?: (index: number) => void,
  onProcessedTheFoldIndex?: (index: number) => MaybePromise<void>,
  consumeRenderedElements: (renderedElements: RenderedElement[]) => void,
};

type Slot<RenderedElement> = {
  token: PageElementToken;
  index: number;
  promise: Promise<void>;
  ready: boolean;
  rendered: RenderedElement | null;
}

export type ProcessResult = {
  allRootsSettled: Promise<void>;
};

/**
 * The algorithm for processing Page.getElements().
 * Server-side, used for streaming SSR.
 * Client-side, used for SPA transitions.
 *
 * The basic flow is:
 * - Kick off all the Root render promises at once, creating a slot for each
 *   that tracks the promise and the result.
 * - Loop through each slot. If it is ready, process the result into a buffer.
 *   If it's pending, flush the buffer and wait.
 * - If/when we hit TheFold, immediately flush the buffer.
 * - At the end, flush the remains of the buffer.
 *
 * This ensures that all elements are processed in order (a core Verso
 * principle), while getting them out the door as soon as possible.
 *
 * (This is quite different from the event-driven algorithm in react-server's
 * writeBody.js, but it produces the same behavior.)
 */
export class PageElementProcessor<RenderedElement> {
  private buffer: RenderedElement[];
  private lastProcessedRootIndex: number | null;
  private processedTheFoldIndex: number | null;

  constructor(private opts: ProcessorOpts<RenderedElement>) {
    this.buffer = [];
    this.lastProcessedRootIndex = null;
    this.processedTheFoldIndex = null;
  }

  async process(elements: ReactElement[]): Promise<ProcessResult> {
    const tokens = tokenizeElements(elements);

    const slots = tokens.map((t, i) => this.createSlot(t, i));

    const aborted = getAbortPromise().catch(() => {});

    for (const slot of slots) {
      if (!slot.ready && !didAbort()) {
        // we're blocked waiting for a root. send out what we have so far.
        // (without this, we would only stream at the fold and at the end.)
        await this.flushBuffer();
        // wait for the root to resolve and render, but stop waiting on abort.
        await Promise.race([slot.promise, aborted]);
      }
      if (slot.ready) {
        await this.processRenderedSlot(slot);
      }
      // if the slot is not ready at this point, it must be that it was a root
      // and that we aborted. in this case the caller shouldn't expect any
      // more elements beyond what we have already processed.
    }
    // send out what's left.
    await this.flushBuffer();
    // allow the caller to wait on any still-pending roots even if the abort
    // signal has tripped.
    return {
      allRootsSettled: Promise.allSettled(slots.map(s => s.promise)).then(() => {}),
    };
  }

  private createSlot(token: PageElementToken, index: number): Slot<RenderedElement> {
    type BaseSlot = Pick<Slot<RenderedElement>, 'token' | 'index' | 'promise'>;
    const baseSlot: BaseSlot = {
      token,
      index,
      promise: Promise.resolve(),
    };
    switch (token.type) {
      case TOKEN.ROOT: {
        const { promise: whenPromise, attrs } = scheduleRootRender(token.element, index);
        const slot: Slot<RenderedElement> = {
          ...baseSlot,
          ready: false,
          rendered: null,
        };
        slot.promise = whenPromise.then((reactElement) => {
          if (didAbort()) {
            // if we're aborting, don't render anything else; leave 'ready' false
            return;
          }
          slot.rendered = this.opts.renderRootElement(index, reactElement, attrs);
          slot.ready = true; // important to set this only after the render succeeds
        });
        slot.promise.catch(() => {});
        // ^attach an error handler to each promise right away to prevent
        // unhandled rejections that happen before we've attached the actual
        // promise handlers.
        return slot;
      }
      case TOKEN.CONTAINER_OPEN: {
        const { children: _children, ...attrs } = token.element.props;
        return {
          ...baseSlot,
          ready: true,
          rendered: this.opts.renderContainerOpen(index, attrs),
        };
      }
      case TOKEN.CONTAINER_CLOSE:
        return {
          ...baseSlot,
          ready: true,
          rendered: this.opts.renderContainerClose(index),
        };
      case TOKEN.THE_FOLD:
        return {
          ...baseSlot,
          ready: true,
          rendered: null,
        };
      default:
        exhaustive(token);
    }
  }

  private async processRenderedSlot(slot: Slot<RenderedElement>) {
    if (slot.token.type === TOKEN.THE_FOLD) {
      this.processedTheFoldIndex = slot.index;
      await this.flushBuffer(); // notify about the fold right away
      return;
    }
    this.buffer.push(slot.rendered!); // it'd be nice if ts could know that this must be truthy here
    slot.rendered = null; // GC
    if (slot.token.type === TOKEN.ROOT) {
      this.lastProcessedRootIndex = slot.index;
    }
  }

  private async flushBuffer() {
    if (this.buffer.length) {
      this.opts.consumeRenderedElements(this.buffer);
      this.buffer.splice(0, this.buffer.length);
    }
    if (this.lastProcessedRootIndex !== null) {
      this.opts.onLastProcessedRootIndex?.(this.lastProcessedRootIndex);
      this.lastProcessedRootIndex = null;
    }
    if (this.processedTheFoldIndex !== null) {
      await this.opts.onProcessedTheFoldIndex?.(this.processedTheFoldIndex);
      this.processedTheFoldIndex = null;
    }
  }

}

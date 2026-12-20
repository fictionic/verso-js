import type {ReactElement} from "react";
import {renderToString} from "react-dom/server";
import {didAbort} from "../../common/abort";
import type {RenderableHTMLAttributes} from "../../common/components/attrs";
import type {CacheableRequest, CacheEntryData} from "../../common/fetch/cache";
import {Fetch} from "../../common/fetch/Fetch";
import {
  getScriptAttrs,
  type Script,
  type StandardizedPage,
} from "../../common/handler/Page";
import {PageElementProcessor} from "../../common/PageElementProcessor";
import {marshallBody} from "../../common/util/body";
import type {PipeWriter} from "../../common/util/ServerClientPipe";
import {
  CLIENT_MANIFEST_KEY,
  FETCH_CACHE_KEY,
  FN_ABORT_HYDRATION,
  FN_HYDRATE_ROOTS_UP_TO,
  FN_RECEIVE_LATE_DATA_ARRIVAL,
  FN_RECEIVE_LATE_DATA_EVICTION,
  FN_SIGNAL_END_OF_DATA,
  FN_SIGNAL_END_OF_ELEMENTS,
  REQUEST_DATA_KEY,
  VersoPipe,
  type VersoPipeSchema,
} from "../../common/VersoPipe";
import {getServerStash} from "../stash";
import type {BufferedWriter} from "./BufferedWriter";
import {renderOpenTag} from "./htmlUtil";
import {
  renderContainerCloseToString,
  renderContainerOpenToString,
  renderRootToString,
} from "./renderElement";

export class PageBodyWriter {
  // for transporting data to the client over the http response
  private writeablePipe: PipeWriter<VersoPipeSchema>;
  // for waiting until all server-side api calls resolve, even ones that don't block render
  private lateArrivalsDfd: PromiseWithResolvers<void>;
  // for writing html from getElements
  private pageElementProcessor: PageElementProcessor<string>;
  // for sending signals to the client over the pipe
  private haveBootstrapped: boolean;
  private lastRootIndex: number;

  constructor(private page: StandardizedPage, private buffer: BufferedWriter) {
    this.writeablePipe = VersoPipe.writer(buffer.write);
    this.lateArrivalsDfd = Promise.withResolvers<void>();
    this.haveBootstrapped = false;
    this.lastRootIndex = 0;
    this.pageElementProcessor = new PageElementProcessor<string>({
      renderContainerOpen: renderContainerOpenToString,
      renderContainerClose: renderContainerCloseToString,
      renderRootElement: this.renderRootElement.bind(this),
      onLastProcessedRootIndex: this.onRoot.bind(this),
      onProcessedTheFoldIndex: this.onTheFold.bind(this),
      consumeRenderedElements: (rendered) => {
        rendered.forEach(this.buffer.write);
      },
    });
  }

  async writeHtmlBody() {
    this.writeablePipe.init(); // send down the pipe init script

    this.buffer.write(await this.renderBodyOpen());

    await this.pageElementProcessor.process(this.page.getElements());

    this.signalEndOfElements();

    if (!this.haveBootstrapped && !didAbort()) {
      // if TheFold wasn't declared, then it's after the last root
      await this.onTheFold(this.lastRootIndex + 1);
    }

    if (didAbort()) {
      if (this.haveBootstrapped) {
        this.abortHydration();
      }
      this.buffer.flush();
    }

    await this.wrapUpLateArrivals();
    this.writeablePipe.callFn(FN_SIGNAL_END_OF_DATA, []);
    this.buffer.write('</body>');
  }

  private renderRootElement(i: number, element: ReactElement, attrs: RenderableHTMLAttributes) {
    let rootInnerHTML;
    try {
      rootInnerHTML = renderToString(element);
    } catch (err) {
      console.error(`[verso] renderToString failed for element ${i}; rendering empty div`, err);
      // we can't bail out the response; we've already sent the status code.
      // we could opt to just render nothing; but then the client wouldn't be
      // able to hydrate into anything. it's maybe better to give the client
      // _something_ to hydrate into, in case the render failure was caused by
      // an error that only happens in the server. react will complain about the
      // mismatch but the root should still be functional. or if the error
      // happens in the client too, it will be more discoverable in the browser
      // console.
      rootInnerHTML = '';
    }
    return renderRootToString(i, rootInnerHTML, attrs);
  }

  private onRoot(index: number) {
    // send the rendered html right away
    this.buffer.flush();
    if (this.haveBootstrapped) {
      // then send down any wakeup signals
      this.hydrateRootsUpTo(index);
      this.buffer.flush();
    }
    this.lastRootIndex = index;
  };

  private async onTheFold(index: number) {
    if (this.haveBootstrapped) {
      console.warn(`[verso] unexpected additional TheFold at index ${index}`);
      return;
    }
    await this.bootstrapClient(index);
    this.lateArrivalsDfd.resolve(this.setupLateArrivals());
    this.haveBootstrapped = true;
  };

  private async renderBodyOpen() {
    const bodyClasses = await this.page.getBodyClasses();
    return renderOpenTag('body', bodyClasses.length ? { class: bodyClasses.join(' ') } : {});
  }

  private hydrateRootsUpTo(index: number) {
    this.writeablePipe.callFn(FN_HYDRATE_ROOTS_UP_TO, [index]);
  }

  private async bootstrapClient(theFoldIndex: number) {
    const fetchCache = Fetch.getServerCache()!.dehydrate();
    this.writeablePipe.writeValue(FETCH_CACHE_KEY, fetchCache);
    const request = getServerStash().request;
    this.writeablePipe.writeValue(REQUEST_DATA_KEY, {
      method: request.method,
      url: request.url,
      body: await marshallBody(request.clone()),
    });
    const manifest = getServerStash().manifest;
    if (manifest) {
      this.writeablePipe.writeValue(CLIENT_MANIFEST_KEY, manifest);
    }
    for (const script of await this.page.getScripts()) {
      this.buffer.write(renderScript(script));
    }
    this.hydrateRootsUpTo(theFoldIndex - 1);
    this.buffer.flush();
  }

  private async setupLateArrivals(): Promise<void> {
    const pending = Fetch.getServerCache()!.getPending();
    if (pending.length === 0) return Promise.resolve();
    await Promise.allSettled(
      pending.map(async ({ request, resultPromise }) => {
        const result = await resultPromise;
        if (result.kind === 'eviction') {
          // late arrival wasn't marshallable... bummer
          this.receiveLateEviction(request);
        } else {
          this.receiveLateArrival(request, result.data);
        }
        this.buffer.flush();
      })
    );
  }

  private signalEndOfElements() {
    this.writeablePipe.callFn(FN_SIGNAL_END_OF_ELEMENTS, []);
  }

  private receiveLateArrival(request: CacheableRequest, data: CacheEntryData) {
    this.writeablePipe.callFn(FN_RECEIVE_LATE_DATA_ARRIVAL, [request, data]);
  }

  private receiveLateEviction(request: CacheableRequest) {
    this.writeablePipe.callFn(FN_RECEIVE_LATE_DATA_EVICTION, [request]);
  }

  private wrapUpLateArrivals() {
    if (didAbort()) return Promise.resolve();
    // we don't have to race against the abort promise here because
    // our fetch() calls are automatically wired up to the abort signal
    return this.lateArrivalsDfd.promise;
  }

  private abortHydration() {
    this.writeablePipe.callFn(FN_ABORT_HYDRATION, []);
  }

}

function renderScript(script: Script): string {
  const text = 'text' in script ? escapeScriptText(script.text) : '';
  return `${renderOpenTag('script', getScriptAttrs(script))}${text}</script>\n`;
}

// ensure that the strings '<script' and '</script' within script text are not
// parsed as HTML tags. do this the same way React does: replace the 's' in
// 'script' with '\u0073'. this does not affect the semantics of any JS in the
// script text.
function escapeScriptText(text: string): string {
  return text.replace(/(<\/|<)(s)(cript)/gi, (_, prefix, s, suffix) =>
    `${prefix}${s === 's' ? '\\u0073' : '\\u0053'}${suffix}`);
}

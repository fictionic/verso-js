import {Fetch} from "../common/fetch/Fetch";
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
} from "../common/VersoPipe";
import {getScriptAttrs, type Script, type StandardizedPage} from "../common/handler/Page";
import {renderOpenTag, writeHeader} from "./writeHeader";
import {
  renderContainerOpenToString,
  renderContainerCloseToString,
  renderRootToString,
} from "./renderElement";
import type {CacheableRequest, CacheEntryData} from "../common/fetch/cache";
import type {HandlerResponse} from "./dispatchHandler";
import {getServerStash} from "./stash";
import {PageElementProcessor} from "../common/PageElementProcessor";
import {renderToString} from "react-dom/server";
import {marshallBody} from "../common/util/body";
import {didAbort} from "../common/abort";

export function handlePage(page: StandardizedPage): HandlerResponse {
  const { readable, writable } = new TransformStream<Uint8Array>();

  const writer = writable.getWriter();
  const { write, flush, close } = buffered(writer);

  // for transporting data to the client over the http response
  const writeablePipe = VersoPipe.writer(write);

  // for waiting until all server-side api calls resolve, even ones that don't block render
  const lateArrivalsDfd = Promise.withResolvers<void>();

  async function writePage() {
    write(`<!DOCTYPE html><html lang="en"><head>`);
    await writeHeader(page, write);
    write(`</head>`);
    flush(); // initiate preloads asap

    writeablePipe.init(); // send down the pipe init script

    write(await renderBodyOpen());

    // this is where the fun begins...

    let haveBootstrapped = false;

    let lastRootIndex = 0;
    function onRoot(index: number) {
      // send the rendered html right away
      flush();
      if (haveBootstrapped) {
        // then send down any wakeup signals
        hydrateRootsUpTo(index);
        flush();
      }
      lastRootIndex = index;
    };

    async function onTheFold(index: number) {
      if (haveBootstrapped) {
        console.warn(`writePage: unexpected additional TheFold at index ${index}`);
        return;
      }
      await bootstrapClient(index);
      lateArrivalsDfd.resolve(setupLateArrivals());
      haveBootstrapped = true;
    };

    const processor = new PageElementProcessor<string>({
      renderContainerOpen: renderContainerOpenToString,
      renderContainerClose: renderContainerCloseToString,
      renderRootElement: (i, element, attrs) => {
        let rootInnerHTML;
        try {
          rootInnerHTML = renderToString(element);
        } catch (err) {
          console.error(`[writeBody] renderToString failed for element ${i}; rendering empty div`, err);
          // we can't bail out the response; we've already sent the status code.
          // we could opt to just render nothing; but then the client wouldn't be able to hydrate into anything.
          // it's maybe better to give the client _something_ to hydrate into, in case the render failure was
          // caused by an error that only happens in the server. react will complain about the mismatch but the
          // root should still be functional. or if the error happens in the client too, it will be more
          // discoverable in the browser console
          rootInnerHTML = '';
        }
        return renderRootToString(i, rootInnerHTML, attrs);
      },
      onLastProcessedRootIndex: onRoot,
      onProcessedTheFoldIndex: onTheFold,
      consumeRenderedElements: (rendered) => {
        rendered.forEach(write);
      },
    });

    await processor.process(page.getElements());

    signalEndOfElements();

    if (!haveBootstrapped && !didAbort()) {
      // if TheFold wasn't declared, then it's after the last root
      await onTheFold(lastRootIndex + 1);
    }

    if (didAbort()) {
      if (haveBootstrapped) {
        abortHydration();
      }
      flush();
    }

    await wrapUpLateArrivals();
    writeablePipe.callFn(FN_SIGNAL_END_OF_DATA, []);
    write('</body></html>');
    close();
  }

  async function renderBodyOpen() {
    const bodyClasses = await page.getBodyClasses();
    return renderOpenTag('body', bodyClasses.length ? { class: bodyClasses.join(' ') } : {});
  }

  function hydrateRootsUpTo(index: number) {
    writeablePipe.callFn(FN_HYDRATE_ROOTS_UP_TO, [index]);
  }

  async function bootstrapClient(theFoldIndex: number) {
    const fetchCache = Fetch.getServerCache()!.dehydrate();
    writeablePipe.writeValue(FETCH_CACHE_KEY, fetchCache);
    const request = getServerStash().request;
    writeablePipe.writeValue(REQUEST_DATA_KEY, {
      method: request.method,
      url: request.url,
      body: await marshallBody(request.clone()),
    });
    const manifest = getServerStash().manifest;
    if (manifest) {
      writeablePipe.writeValue(CLIENT_MANIFEST_KEY, manifest);
    }
    for (const script of await page.getScripts()) {
      write(renderScript(script));
    }
    hydrateRootsUpTo(theFoldIndex - 1);
    flush();
  }

  async function setupLateArrivals(): Promise<void> {
    const pending = Fetch.getServerCache()!.getPending();
    if (pending.length === 0) return Promise.resolve();
    await Promise.allSettled(
      pending.map(async ({ request, resultPromise }) => {
        const result = await resultPromise;
        if (result.kind === 'eviction') {
          // late arrival wasn't marshallable... bummer
          receiveLateEviction(request);
        } else {
          receiveLateArrival(request, result.data);
        }
        flush();
      })
    );
  }

  function signalEndOfElements() {
    writeablePipe.callFn(FN_SIGNAL_END_OF_ELEMENTS, []);
  }

  function receiveLateArrival(request: CacheableRequest, data: CacheEntryData) {
    writeablePipe.callFn(FN_RECEIVE_LATE_DATA_ARRIVAL, [request, data]);
  }

  function receiveLateEviction(request: CacheableRequest) {
    writeablePipe.callFn(FN_RECEIVE_LATE_DATA_EVICTION, [request]);
  }

  function wrapUpLateArrivals() {
    if (didAbort()) return Promise.resolve();
    // we don't have to race against the abort promise here because
    // our fetch() calls are automatically wired up to the abort signal
    return lateArrivalsDfd.promise;
  }

  function abortHydration() {
    writeablePipe.callFn(FN_ABORT_HYDRATION, []);
  }


  void writePage().catch((err) => {
    console.error("[verso] unexpected error writing page", err);
  }).then(() => {
    close();
  });

  return {
   contentType: 'text/html; charset=utf-8',
   body: readable,
  };
};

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

const encoder = new TextEncoder();

function buffered(writer: WritableStreamDefaultWriter) {
  let writeBuffer = '';
  let closed = false; // guard against write-after-close
  function write(chunk: string) {
    if (closed) return;
    writeBuffer += chunk;
  }
  function flush() {
    if (closed) return;
    if (writeBuffer.length === 0) return;
    void writer.write(encoder.encode(writeBuffer));
    writeBuffer = '';
  }
  function close() {
    if (closed) return;
    flush()
    closed = true;
    void writer.close();
  }
  return { write, flush, close };
}


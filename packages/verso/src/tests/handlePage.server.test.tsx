import type {FC, ReactElement} from "react";
import {describe, test, expect, vi, beforeEach, afterEach} from "vitest";
import {definePage} from "../core/common/handler/Page";
import {Root, makeRootComponent} from "../core/common/components/Root";
import {RootContainer} from "../core/common/components/RootContainer";
import {TheFold} from "../core/common/components/TheFold";
import {Fetch} from "../core/common/fetch/Fetch";
import {nativeFetch} from "../core/common/fetch/nativeFetch";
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
} from "../core/common/VersoPipe";
import type {RoutesMap} from "../core/config";
import type {ClientManifest} from "@verso-js/contract";
import {
  collectChunks,
  findPipeCalls,
  findPipeEvents,
  findPipeValue,
  parseHtml,
  responseBodyAsString,
  run,
  streamReader,
  type RunRouteOpts,
} from "./helpers/serveResponseHarness";
import {untilAborted} from "./util/promise";

// nativeFetch captures globalThis.fetch at import, so a global stub has no effect
vi.mock("../core/common/fetch/nativeFetch", () => ({nativeFetch: vi.fn()}));

const routes: RoutesMap = {home: {path: "/", handler: "H"}};

function req(controller?: AbortController, path = "/"): Request {
  return new Request(`http://localhost${path}`, controller ? {signal: controller.signal} : undefined);
}

function okPage(elements: ReactElement[]) {
  return definePage(() => ({
    getRouteDirective: () => ({kind: "ok"}),
    getElements: () => elements,
  }));
}

function slowRoot(when: Promise<unknown>, marker: string): ReactElement {
  return <Root when={when}>{marker}</Root>;
}


// the fetchCache write marks the bootstrap point
function bootstrapOffset(html: string): number {
  const event = findPipeEvents(html).find((e) => e.kind === "data" && e.key === FETCH_CACHE_KEY);
  if (!event) throw new Error("no fetchCache bootstrap write found");
  return event.offset;
}

// the stream closes even if writePage throws, so an aborted page must also
// show that it ended correctly
function expectPageEnd(html: string) {
  expect(html.endsWith("</body></html>")).toBe(true);
  const fns = findPipeCalls(html).map((c) => c.fn);
  expect(fns).toContain(FN_SIGNAL_END_OF_ELEMENTS);
  expect(fns.at(-1)).toBe(FN_SIGNAL_END_OF_DATA);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("handlePage rendering", () => {
  describe("Basic rendering", () => {
    test("one Root renders DOCTYPE, head, and a data-verso-root div with the content", async () => {
      const response = await run(req(), routes, okPage([<div>HELLO</div>]));
      const body = await responseBodyAsString(response);
      expect(body).toContain("<!DOCTYPE html>");
      const doc = parseHtml(body);
      expect(doc.querySelector("head")).not.toBeNull();
      const root = doc.querySelector("div[data-verso-root]");
      expect(root).not.toBeNull();
      expect(root?.textContent).toBe("HELLO");
    });

    test("body classes render as <body class=...>", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [<div>X</div>],
        getBodyClasses: () => ["alpha", "beta"],
      }));
      const body = await responseBodyAsString(await run(req(), routes, page));
      expect(parseHtml(body).body.className).toBe("alpha beta");
    });

    test("body classes are escaped in the class attribute", async () => {
      const evil = 'x" onload="alert(1)';
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [<div>X</div>],
        getBodyClasses: () => [evil, "<b>&"],
      }));
      const body = await responseBodyAsString(await run(req(), routes, page));
      const bodyEl = parseHtml(body).body;
      expect(bodyEl.className).toBe(`${evil} <b>&`);
      expect(bodyEl.getAttributeNames()).toEqual(["class"]);
    });

    test("no body classes -> <body> carries no class attribute", async () => {
      const body = await responseBodyAsString(await run(req(), routes, okPage([<div>X</div>])));
      expect(parseHtml(body).body.hasAttribute("class")).toBe(false);
    });
  });

  describe("Multi-root", () => {
    test("two roots render in document order", async () => {
      const body = await responseBodyAsString(
        await run(req(), routes, okPage([<div>FIRST</div>, <div>SECOND</div>])),
      );
      expect(body.indexOf("FIRST")).toBeLessThan(body.indexOf("SECOND"));
      expect(body.indexOf("FIRST")).toBeGreaterThanOrEqual(0);
    });

    test("a slow root does not block a fast root that precedes it", async () => {
      const dfd = Promise.withResolvers<void>();
      const response = await run(req(), routes, okPage([<div>FASTA</div>, slowRoot(dfd.promise, "SLOWB")]));
      const sr = streamReader(response);
      await sr.readUntil((t) => t.includes("FASTA"));
      expect(sr.text()).not.toContain("SLOWB");
      dfd.resolve();
      await sr.readAll();
      expect(sr.text()).toContain("SLOWB");
    });

    test("a slow root blocks a fast root that follows it (ordering guarantee)", async () => {
      const dfd = Promise.withResolvers<void>();
      const response = await run(req(), routes, okPage([slowRoot(dfd.promise, "SLOWA"), <div>FASTB</div>]));
      const sr = streamReader(response);
      await sr.readUntil((t) => t.includes("</head>"));
      expect(await sr.raceOpen()).toBe("open");
      expect(sr.text()).not.toContain("FASTB");
      dfd.resolve();
      await sr.readAll();
      const body = sr.text();
      expect(body.indexOf("SLOWA")).toBeLessThan(body.indexOf("FASTB"));
    });

    test("makeRootComponent custom root renders correctly", async () => {
      const Custom = makeRootComponent<{label: string}>(
        ({label}) => <span>{label}</span>,
        () => ({id: "custom-root"}),
      );
      const body = await responseBodyAsString(
        await run(req(), routes, okPage([<Custom label="CUSTOMROOT" />])),
      );
      const doc = parseHtml(body);
      const root = doc.querySelector("div[data-verso-root]#custom-root");
      expect(root).not.toBeNull();
      expect(root?.querySelector("span")?.textContent).toBe("CUSTOMROOT");
    });

    test("RootContainer wraps its children in a <div> with the container's props", async () => {
      const page = okPage([
        <RootContainer id="my-container" className="wrap">
          <div>INNER</div>
        </RootContainer>,
      ]);
      const body = await responseBodyAsString(await run(req(), routes, page));
      const container = parseHtml(body).querySelector("div#my-container.wrap");
      expect(container).not.toBeNull();
      expect(container?.querySelector("div[data-verso-root]")?.textContent).toBe("INNER");
    });

    test("nested RootContainer elements produce nested wrapper divs", async () => {
      const page = okPage([
        <RootContainer id="outer">
          <RootContainer id="inner">
            <div>DEEP</div>
          </RootContainer>
        </RootContainer>,
      ]);
      const body = await responseBodyAsString(await run(req(), routes, page));
      const inner = parseHtml(body).querySelector("div#outer > div#inner");
      expect(inner).not.toBeNull();
      expect(inner?.querySelector("div[data-verso-root]")?.textContent).toBe("DEEP");
    });

    test("empty RootContainer renders an open+close div with no inner roots", async () => {
      const page = okPage([<RootContainer id="empty" />]);
      const body = await responseBodyAsString(await run(req(), routes, page));
      const container = parseHtml(body).querySelector("div#empty");
      expect(container).not.toBeNull();
      expect(container?.querySelector("div[data-verso-root]")).toBeNull();
    });
  });

  describe("Scripts", () => {
    test("external scripts render <script src> with async/defer", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [<div>X</div>],
        getScripts: () => [{src: "/app.js", async: true, defer: true}],
      }));
      const body = await responseBodyAsString(await run(req(), routes, page));
      const script = parseHtml(body).querySelector('script[src="/app.js"]');
      expect(script).not.toBeNull();
      expect(script?.hasAttribute("async")).toBe(true);
      expect(script?.hasAttribute("defer")).toBe(true);
    });

    test("inline scripts render <script> with the text field as content", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [<div>X</div>],
        getScripts: () => [{text: "console.log('inline-script-body')"}],
      }));
      const body = await responseBodyAsString(await run(req(), routes, page));
      const script = parseHtml(body).querySelector("script[data-verso-script-element]");
      expect(script).not.toBeNull();
      expect(script?.textContent).toContain("console.log('inline-script-body')");
    });

    test("inline script text with </script> does not close the element early", async () => {
      const value = "</script><div id=injected></div>"; // no quotes around id attribute because they would get escaped
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [<div>X</div>],
        getScripts: () => [{text: `var s = ${JSON.stringify(value)};`}],
      }));
      const body = await responseBodyAsString(await run(req(), routes, page));
      const doc = parseHtml(body);
      expect(doc.getElementById("injected")?.outerHTML).toBeUndefined();
      const script = doc.querySelector("script[data-verso-script-element]");
      // the escaped text must still evaluate to the original value
      expect(new Function(`${script?.textContent}; return s;`)()).toBe(value);
    });

    test("inline script text with <!--<script> does not swallow later elements", async () => {
      const value = "<!--<script>";
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [<div>X</div>],
        getScripts: () => [{text: `var s = ${JSON.stringify(value)};`}, {src: "/after.js"}],
      }));
      const body = await responseBodyAsString(await run(req(), routes, page));
      const doc = parseHtml(body);
      expect(doc.querySelector('script[src="/after.js"]')).not.toBeNull();
      const script = doc.querySelector("script[data-verso-script-element]:not([src])");
      expect(new Function(`${script?.textContent}; return s;`)()).toBe(value);
    });

    test("script type attribute is included when set", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [<div>X</div>],
        getScripts: () => [{src: "/mod.js", type: "module"}],
      }));
      const body = await responseBodyAsString(await run(req(), routes, page));
      expect(parseHtml(body).querySelector('script[src="/mod.js"]')?.getAttribute("type")).toBe("module");
    });
  });

  describe("Render errors", () => {
    test("a root that throws during renderToString renders an empty <div> fallback", async () => {
      const Boom: FC = () => {
        throw new Error("render boom");
      };
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const body = await responseBodyAsString(await run(req(), routes, okPage([<Boom />])));
      const root = parseHtml(body).querySelector("div[data-verso-root]");
      expect(root).not.toBeNull();
      expect(root?.textContent).toBe("");
      expect(errorSpy).toHaveBeenCalled();
    });
  });

  describe("TheFold and bootstrap", () => {
    test("each separately-arriving post-fold root emits its own hydrateRootsUpTo(N)", async () => {
      // token indices: 0=PRE, 1=fold, 2=POST1, 3=POST2. Roots in the same flush
      // share one hydrateRootsUpTo call, so POST2 is slow to force a second flush.
      const dfd = Promise.withResolvers<void>();
      const page = okPage([<div>PRE</div>, <TheFold />, <div>POST1</div>, slowRoot(dfd.promise, "POST2")]);
      const sr = streamReader(await run(req(), routes, page));
      await sr.readUntil((t) =>
        findPipeCalls(t).some((c) => c.fn === FN_HYDRATE_ROOTS_UP_TO && c.args[0] === 2),
      );
      dfd.resolve();
      await sr.readAll();
      const hydrateArgs = findPipeCalls(sr.text())
        .filter((c) => c.fn === FN_HYDRATE_ROOTS_UP_TO)
        .map((c) => c.args[0]);
      expect(hydrateArgs).toContain(2);
      expect(hydrateArgs).toContain(3);
    });

    test("no TheFold declared -> synthetic bootstrap after the last root", async () => {
      const body = await responseBodyAsString(await run(req(), routes, okPage([<div>ONLYROOT</div>])));
      expect(body.indexOf("ONLYROOT")).toBeLessThan(bootstrapOffset(body));
    });

    test("a second TheFold logs a warning and is ignored (one bootstrap only)", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const page = okPage([<div>A</div>, <TheFold />, <div>B</div>, <TheFold />]);
      const body = await responseBodyAsString(await run(req(), routes, page));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("additional TheFold"));
      const fetchCacheWrites = findPipeEvents(body).filter(
        (e) => e.kind === "data" && e.key === FETCH_CACHE_KEY,
      );
      expect(fetchCacheWrites).toHaveLength(1);
      expect(body).toContain("A");
      expect(body).toContain("B");
    });

    test("client manifest is streamed through the pipe when present", async () => {
      const manifest: ClientManifest = {
        global: {scripts: ["/g.js"], stylesheets: ["/g.css"]},
        routes: {home: {scripts: ["/home.js"], stylesheets: []}},
      };
      const opts: RunRouteOpts = {manifest};
      const body = await responseBodyAsString(
        await run(req(), routes, okPage([<div>X</div>, <TheFold />]), opts),
      );
      expect(findPipeValue(body, CLIENT_MANIFEST_KEY)).toEqual(manifest);
    });

    test("no manifest (dev default) -> no clientManifest data write", async () => {
      const body = await responseBodyAsString(
        await run(req(), routes, okPage([<div>X</div>, <TheFold />])),
      );
      expect(findPipeValue(body, CLIENT_MANIFEST_KEY)).toBeUndefined();
    });

    test("the request data for a GET page load has the method, the url, and a null body", async () => {
      const body = await responseBodyAsString(await run(req(undefined, "/?q=1"), routes, okPage([<div>X</div>])));
      expect(findPipeValue(body, REQUEST_DATA_KEY)).toEqual({
        method: "GET",
        url: "http://localhost/?q=1",
        body: null,
      });
    });

    test("the request data holds a POST body, even after app code reads getRequest().body", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const postRoutes: RoutesMap = {home: {path: "/", handler: "H", method: "POST"}};
      const page = definePage(({getRequest}) => ({
        getRouteDirective: async () => {
          await new Response(getRequest().body).text(); // reads the stream to the end
          return {kind: "ok"};
        },
        getElements: () => [<div>X</div>],
      }));
      const request = new Request("http://localhost/", {
        method: "POST",
        body: "a=1",
        headers: {"Content-Type": "application/x-www-form-urlencoded"},
      });
      const body = await responseBodyAsString(await run(request, postRoutes, page));
      expect(errorSpy).not.toHaveBeenCalled();
      expect(findPipeValue(body, REQUEST_DATA_KEY)).toEqual({
        method: "POST",
        url: "http://localhost/",
        body: {text: "a=1"},
      });
    });
  });

  describe("Streaming chunk ordering", () => {
    test("first chunk ends at </head>", async () => {
      const sr = streamReader(await run(req(), routes, okPage([<div>X</div>])));
      await sr.readOne();
      expect(sr.chunks[0]?.trimEnd().endsWith("</head>")).toBe(true);
    });

    test("stream remains open while a pending root exists", async () => {
      const dfd = Promise.withResolvers<void>();
      const sr = streamReader(await run(req(), routes, okPage([slowRoot(dfd.promise, "SLOW")])));
      await sr.readUntil((t) => t.includes("</head>"));
      expect(await sr.raceOpen()).toBe("open");
      expect(sr.isDone()).toBe(false);
      dfd.resolve();
      await sr.readAll();
      expect(sr.isDone()).toBe(true);
    });

    test("stream closes after all roots are written and bootstrap completes", async () => {
      const sr = streamReader(await run(req(), routes, okPage([<div>ROOTX</div>])));
      await sr.readAll();
      expect(sr.isDone()).toBe(true);
      const body = sr.text();
      expect(body).toContain("ROOTX");
      expect(findPipeValue(body, FETCH_CACHE_KEY)).not.toBeUndefined();
      expect(body.trimEnd().endsWith("</html>")).toBe(true);
    });

    test("the bootstrap chunk arrives after pre-fold and before post-fold chunks", async () => {
      const chunks = await collectChunks(
        await run(req(), routes, okPage([<div>PREFOLD</div>, <TheFold />, <div>POSTFOLD</div>])),
      );
      const preIdx = chunks.findIndex((c) => c.includes("PREFOLD"));
      const bootIdx = chunks.findIndex((c) => findPipeValue(c, FETCH_CACHE_KEY) !== undefined);
      const postIdx = chunks.findIndex((c) => c.includes("POSTFOLD"));
      expect(preIdx).toBeGreaterThanOrEqual(0);
      expect(preIdx).toBeLessThan(bootIdx);
      expect(bootIdx).toBeLessThan(postIdx);
    });

    test("hydrateRootsUpTo(N) appears in a chunk after root N's chunk", async () => {
      const chunks = await collectChunks(
        await run(req(), routes, okPage([<div>PRE</div>, <TheFold />, <div>POSTROOT</div>])),
      );
      const rootChunk = chunks.findIndex((c) => c.includes("POSTROOT"));
      const hydrateChunk = chunks.findIndex((c) =>
        findPipeCalls(c).some((p) => p.fn === FN_HYDRATE_ROOTS_UP_TO && p.args[0] === 2),
      );
      expect(rootChunk).toBeGreaterThanOrEqual(0);
      expect(hydrateChunk).toBeGreaterThan(rootChunk);
    });
  });

  describe("Render abort", () => {
    test("pending roots are skipped; the page still closes, and logs no error", async () => {
      const errSpy = vi.spyOn(console, "error");
      const controller = new AbortController();
      const sr = streamReader(
        await run(req(controller), routes, okPage([<div>FASTA</div>, slowRoot(untilAborted(controller.signal), "SLOWB")])),
      );
      await sr.readUntil((t) => t.includes("FASTA"));
      controller.abort();
      await sr.readAll();
      expect(sr.isDone()).toBe(true);
      const body = sr.text();
      expect(body).toContain("FASTA");
      expect(body).not.toContain("SLOWB");
      expectPageEnd(body);
      // the root's when-promise rejects because of the abort, which is expected
      expect(errSpy).not.toHaveBeenCalled();
    });

    test("abort after bootstrap emits an abortHydration() call", async () => {
      const controller = new AbortController();
      const sr = streamReader(
        await run(
          req(controller),
          routes,
          okPage([<div>PREFOLD</div>, <TheFold />, slowRoot(untilAborted(controller.signal), "SLOW")]),
        ),
      );
      await sr.readUntil((t) => findPipeValue(t, FETCH_CACHE_KEY) !== undefined);
      controller.abort();
      await sr.readAll();
      expect(findPipeCalls(sr.text()).some((c) => c.fn === FN_ABORT_HYDRATION)).toBe(true);
    });

    // the failsafe abort must end the page even if app code is stuck, for
    // example in a promise deadlock that no abort signal can break
    test("a root that never settles does not hold the page open after an abort", async () => {
      const controller = new AbortController();
      const stalled = new Promise<never>(() => {});
      const sr = streamReader(
        await run(req(controller), routes, okPage([<div>FASTA</div>, slowRoot(stalled, "STALLED")])),
      );
      await sr.readUntil((t) => t.includes("FASTA"));
      controller.abort();
      await sr.readAll();
      expect(sr.isDone()).toBe(true);
      expect(sr.text()).not.toContain("STALLED");
      expectPageEnd(sr.text());
    });

    test("abort before bootstrap emits no abortHydration() call", async () => {
      const controller = new AbortController();
      const sr = streamReader(
        await run(req(controller), routes, okPage([slowRoot(untilAborted(controller.signal), "SLOW")])),
      );
      await sr.readUntil((t) => t.includes("</head>"));
      controller.abort();
      await sr.readAll();
      expect(sr.isDone()).toBe(true);
      expect(findPipeCalls(sr.text()).some((c) => c.fn === FN_ABORT_HYDRATION)).toBe(false);
      expectPageEnd(sr.text());
    });
  });

  describe("Late arrivals", () => {
    beforeEach(() => {
      vi.mocked(nativeFetch).mockReset();
    });

    test("a fetch pending at the fold emits receiveLateDataArrival after the fold", async () => {
      const fetchDfd = Promise.withResolvers<Response>();
      vi.mocked(nativeFetch).mockReturnValueOnce(fetchDfd.promise);
      const page = definePage(() => ({
        getRouteDirective: () => {
          void Fetch.fetch("/api/data");
          return {kind: "ok"};
        },
        getElements: () => [<div>ROOT</div>, <TheFold />],
      }));
      const sr = streamReader(await run(req(), routes, page));
      // resolve only after the fold, so the fetch is a late arrival
      await sr.readUntil((t) => findPipeValue(t, FETCH_CACHE_KEY) !== undefined);
      fetchDfd.resolve(new Response("late data", {headers: {"content-type": "text/plain"}}));
      await sr.readAll();
      const arrival = findPipeCalls(sr.text()).find((c) => c.fn === FN_RECEIVE_LATE_DATA_ARRIVAL);
      expect(arrival?.args).toEqual([
        {url: "/api/data", method: "GET", body: null},
        {response: {body: {text: "late data"}, status: 200}, error: null, requesters: 1},
      ]);
    });

    test("a fetch pending at the fold that is evicted later emits receiveLateDataEviction, not late data", async () => {
      const fetchDfd = Promise.withResolvers<Response>();
      vi.mocked(nativeFetch).mockReturnValueOnce(fetchDfd.promise);
      const page = definePage(() => ({
        getRouteDirective: () => {
          void Fetch.fetch("/api/data");
          return {kind: "ok"};
        },
        getElements: () => [<div>ROOT</div>, <TheFold />],
      }));
      const sr = streamReader(await run(req(), routes, page));
      // resolve only after the fold, so the fetch is a late arrival.
      // a binary body is evicted from the cache.
      await sr.readUntil((t) => findPipeValue(t, FETCH_CACHE_KEY) !== undefined);
      fetchDfd.resolve(new Response("bytes", {headers: {"content-type": "application/octet-stream"}}));
      await sr.readAll();
      const calls = findPipeCalls(sr.text());
      expect(calls.some((c) => c.fn === FN_RECEIVE_LATE_DATA_ARRIVAL)).toBe(false);
      const eviction = calls.find((c) => c.fn === FN_RECEIVE_LATE_DATA_EVICTION);
      expect(eviction?.args[0]).toEqual({url: "/api/data", method: "GET", body: null});
    });

    test("a fetch pending at the fold that fails later emits receiveLateDataArrival with the error", async () => {
      const fetchDfd = Promise.withResolvers<Response>();
      vi.mocked(nativeFetch).mockReturnValueOnce(fetchDfd.promise);
      const page = definePage(() => ({
        getRouteDirective: () => {
          void Fetch.fetch("/api/data").catch(() => {});
          return {kind: "ok"};
        },
        getElements: () => [<div>ROOT</div>, <TheFold />],
      }));
      const sr = streamReader(await run(req(), routes, page));
      // reject only after the fold, so the failure is a late arrival
      await sr.readUntil((t) => findPipeValue(t, FETCH_CACHE_KEY) !== undefined);
      fetchDfd.reject(new Error("late boom"));
      await sr.readAll();
      const arrival = findPipeCalls(sr.text()).find((c) => c.fn === FN_RECEIVE_LATE_DATA_ARRIVAL);
      expect(arrival?.args).toEqual([
        {url: "/api/data", method: "GET", body: null},
        {response: null, error: {name: "Error", message: "late boom"}, requesters: 1},
      ]);
    });

    test("no pending fetches at the fold -> no late-arrival calls", async () => {
      const body = await responseBodyAsString(
        await run(req(), routes, okPage([<div>ROOT</div>, <TheFold />])),
      );
      expect(findPipeCalls(body).some((c) => c.fn === FN_RECEIVE_LATE_DATA_ARRIVAL)).toBe(false);
    });

    test("abort while waiting for late arrivals -> page finishes without them", async () => {
      vi.mocked(nativeFetch).mockReturnValueOnce(new Promise<Response>(() => {}));
      const controller = new AbortController();
      const page = definePage(() => ({
        getRouteDirective: () => {
          void Fetch.fetch("/api/data");
          return {kind: "ok"};
        },
        // the pending root keeps the page open, so the abort comes while the fetch is pending
        getElements: () => [<TheFold />, slowRoot(untilAborted(controller.signal), "SLOW")],
      }));
      const sr = streamReader(await run(req(controller), routes, page));
      await sr.readUntil((t) => findPipeValue(t, FETCH_CACHE_KEY) !== undefined);
      controller.abort();
      await sr.readAll();
      expect(sr.isDone()).toBe(true);
      expect(findPipeCalls(sr.text()).some((c) => c.fn === FN_RECEIVE_LATE_DATA_ARRIVAL)).toBe(false);
    });
  });

  describe("End-of-data signal", () => {
    const callFns = (html: string): string[] =>
      findPipeEvents(html).flatMap((e) => (e.kind === "call" ? [e.fn] : []));

    test("end-of-data is the terminal pipe call, after roots-complete and all late arrivals", async () => {
      const fetchDfd = Promise.withResolvers<Response>();
      vi.mocked(nativeFetch).mockReturnValueOnce(fetchDfd.promise);
      const page = definePage(() => ({
        getRouteDirective: () => {
          void Fetch.fetch("/api/data");
          return {kind: "ok"};
        },
        getElements: () => [<div>ROOT</div>, <TheFold />],
      }));
      const sr = streamReader(await run(req(), routes, page));
      // resolve only after the fold, so the fetch is a late arrival
      await sr.readUntil((t) => findPipeValue(t, FETCH_CACHE_KEY) !== undefined);
      fetchDfd.resolve(new Response("late data", {headers: {"content-type": "text/plain"}}));
      await sr.readAll();
      const fns = callFns(sr.text());

      const endIdx = fns.indexOf(FN_SIGNAL_END_OF_DATA);
      const endOfElementsIdx = fns.indexOf(FN_SIGNAL_END_OF_ELEMENTS);
      const lastLateIdx = fns.lastIndexOf(FN_RECEIVE_LATE_DATA_ARRIVAL);

      expect(fns.filter((f) => f === FN_SIGNAL_END_OF_DATA)).toHaveLength(1);
      expect(fns.at(-1)).toBe(FN_SIGNAL_END_OF_DATA);
      expect(endOfElementsIdx).toBeGreaterThanOrEqual(0);
      expect(lastLateIdx).toBeGreaterThanOrEqual(0);
      expect(endIdx).toBeGreaterThan(endOfElementsIdx);
      expect(endIdx).toBeGreaterThan(lastLateIdx);
    });

    test("end-of-data is still emitted once as the terminal call with no late arrivals", async () => {
      const fns = callFns(
        await responseBodyAsString(await run(req(), routes, okPage([<div>ROOT</div>, <TheFold />]))),
      );
      expect(fns.filter((f) => f === FN_SIGNAL_END_OF_DATA)).toHaveLength(1);
      expect(fns.at(-1)).toBe(FN_SIGNAL_END_OF_DATA);
    });
  });
});

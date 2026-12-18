import type {ClientManifest} from "@verso-js/contract";
import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";

vi.mock("../core/common/fetch/nativeFetch", () => ({nativeFetch: vi.fn()}));

import {nativeFetch} from "../core/common/fetch/nativeFetch";
import {ScriptTransitioner} from "../core/client/transitioners/scripts";
import {StyleTransitioner} from "../core/client/transitioners/styles";
import {
  DEV_ROUTE_CSS_PATH,
  DEV_VITE_STYLE_ID_ATTR,
  PAGE_HEADER_SCRIPT_ELEMENT_ATTR,
  PAGE_HEADER_STYLE_ELEMENT_ATTR,
} from "../core/common/constants";
import type {Stylesheet} from "../core/common/handler/Page";
import {devOnly} from "../userland/testing/dev";
import {tick} from "./util/promise";

// in prod, a transition to a route that is not in the manifest throws
const manifest: ClientManifest = {
  global: {scripts: [], stylesheets: ["/shared.css"]},
  routes: {
    a: {scripts: [], stylesheets: []},
    b: {scripts: [], stylesheets: ["/page-b.css"]},
  },
};

afterEach(() => {
  document.head.innerHTML = "";
});

// jsdom never loads a <link>, so its `sheet` is always null. a loaded link has
// a sheet, so set one by hand.
function markLoaded(link: HTMLLinkElement) {
  Object.defineProperty(link, "sheet", {value: {}, configurable: true});
}

// jsdom never fires `load` for <link>, so fire it by hand after the appends
async function settleStyles(promise: Promise<() => void>): Promise<() => void> {
  await tick();
  document.head.querySelectorAll("link").forEach((link) => {
    markLoaded(link);
    link.dispatchEvent(new Event("load"));
  });
  return promise;
}

function styleLinks(): HTMLLinkElement[] {
  return Array.from(
    document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  );
}

function hasStyleHref(href: string): boolean {
  return styleLinks().some((n) => n.getAttribute("href") === href);
}

// loaded: false makes a link that failed, or is still loading, at hydration
function seedServerStyle(href: string, loaded = true): HTMLLinkElement {
  const link = document.createElement("link");
  link.setAttribute("rel", "stylesheet");
  link.setAttribute("href", href);
  link.setAttribute(PAGE_HEADER_STYLE_ELEMENT_ATTR, "");
  if (loaded) markLoaded(link);
  document.head.appendChild(link);
  return link;
}

describe("StyleTransitioner", () => {
  test("page-specific stylesheet is added on transition to a route that needs it, and removed on transition away", async () => {
    const t = new StyleTransitioner(manifest);

    await settleStyles(t.transitionStyles("b", []));
    expect(hasStyleHref("/page-b.css")).toBe(true);

    const cleanup = await settleStyles(t.transitionStyles("a", []));
    expect(hasStyleHref("/page-b.css")).toBe(true);
    cleanup();
    expect(hasStyleHref("/page-b.css")).toBe(false);
  });

  test("a stylesheet shared by both routes persists across the transition (same node stays in the DOM)", async () => {
    const sharedNode = seedServerStyle("/shared.css");
    const t = new StyleTransitioner(manifest);
    t.readServerStyles();

    const cleanup = await settleStyles(t.transitionStyles("b", []));
    cleanup();

    const sharedAfter = styleLinks().filter(
      (n) => n.getAttribute("href") === "/shared.css",
    );
    expect(sharedAfter).toHaveLength(1);
    expect(sharedAfter[0]).toBe(sharedNode);
    expect(document.head.contains(sharedNode)).toBe(true);
  });

  // e.g. a short network failure, then a navigation to another page of the
  // same route
  test("a stylesheet that failed to load is loaded again on the next transition that needs it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t = new StyleTransitioner(manifest);

    const first = t.transitionStyles("b", []);
    await tick();
    const failedNode = styleLinks().find((n) => n.getAttribute("href") === "/page-b.css")!;
    failedNode.dispatchEvent(new Event("error"));
    await settleStyles(first);

    await settleStyles(t.transitionStyles("b", []));

    const pageB = styleLinks().filter((n) => n.getAttribute("href") === "/page-b.css");
    expect(pageB).toHaveLength(1);
    expect(pageB[0]).not.toBe(failedNode);
  });

  // async module scripts do not wait for stylesheets, so at hydration a server
  // link can have failed already, or still be loading
  test("a server stylesheet with no sheet at hydration is loaded again on the next transition that needs it", async () => {
    const serverNode = seedServerStyle("/shared.css", false);
    const t = new StyleTransitioner(manifest);
    t.readServerStyles();

    await settleStyles(t.transitionStyles("a", []));

    const shared = styleLinks().filter((n) => n.getAttribute("href") === "/shared.css");
    expect(shared).toHaveLength(1);
    expect(shared[0]).not.toBe(serverNode);
    expect(document.head.contains(serverNode)).toBe(false);
  });

  test("a stylesheet listed two times in one transition gives one link, and the transition settles", async () => {
    const t = new StyleTransitioner(manifest);

    await settleStyles(t.transitionStyles("b", [{href: "/page-b.css"}]));

    expect(styleLinks().filter((n) => n.getAttribute("href") === "/page-b.css")).toHaveLength(1);
  });

  test("a stylesheet listed two times in one transition that fails to load leaves no node behind", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t = new StyleTransitioner(manifest);

    const transitioning = t.transitionStyles("b", [{href: "/page-b.css"}]);
    await tick();
    styleLinks().find((n) => n.getAttribute("href") === "/page-b.css")!.dispatchEvent(new Event("error"));
    await settleStyles(transitioning);

    expect(hasStyleHref("/page-b.css")).toBe(false);
  });

  test("puts stylesheets in the order global, route, page, and moves server nodes into place", async () => {
    const pageB = seedServerStyle("/page-b.css");
    const shared = seedServerStyle("/shared.css");
    const t = new StyleTransitioner(manifest);
    t.readServerStyles();

    await settleStyles(t.transitionStyles("b", [{href: "/page.css"}, {text: ".x{}"}]));

    const nodes = Array.from(document.head.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style'));
    expect(nodes.map((n) => n.getAttribute("href") ?? n.textContent)).toEqual([
      "/shared.css",
      "/page-b.css",
      "/page.css",
      ".x{}",
    ]);
    expect(nodes[0]).toBe(shared);
    expect(nodes[1]).toBe(pageB);
  });

  test("a server <style> with the same text is reused, not added again", async () => {
    const serverNode = document.createElement("style");
    serverNode.setAttribute(PAGE_HEADER_STYLE_ELEMENT_ATTR, "");
    serverNode.textContent = ".x{}";
    document.head.appendChild(serverNode);
    const t = new StyleTransitioner(manifest);
    t.readServerStyles();

    await settleStyles(t.transitionStyles("a", [{text: ".x{}"}]));

    const styles = document.head.querySelectorAll("style");
    expect(styles).toHaveLength(1);
    expect(styles[0]).toBe(serverNode);
  });

  describe("inline style text that contains </style", () => {
    const TEXT = 'a::after{content:"</style>"}';

    test("a server <style> is reused, not added again", async () => {
      // the server writes "</style" as "<\/style", so that the text does not
      // close the tag
      const serverNode = document.createElement("style");
      serverNode.setAttribute(PAGE_HEADER_STYLE_ELEMENT_ATTR, "");
      serverNode.textContent = 'a::after{content:"<\\/style>"}';
      document.head.appendChild(serverNode);
      const t = new StyleTransitioner(manifest);
      t.readServerStyles();

      await settleStyles(t.transitionStyles("a", [{text: TEXT}]));

      const styles = document.head.querySelectorAll("style");
      expect(styles).toHaveLength(1);
      expect(styles[0]).toBe(serverNode);
    });

    test("a new <style> gets the full text", async () => {
      const t = new StyleTransitioner(manifest);

      await settleStyles(t.transitionStyles("a", [{text: TEXT}]));

      const styles = document.head.querySelectorAll("style");
      expect(styles).toHaveLength(1);
      expect(styles[0]!.textContent).toBe(TEXT);
    });
  });
});

describe("ScriptTransitioner", () => {
  test("a script needed by both routes is not re-added on a there-and-back transition", () => {
    const t = new ScriptTransitioner();
    const routeA = [{src: "/app.js"}, {src: "/a.js"}];
    const routeB = [{src: "/app.js"}, {src: "/b.js"}];

    t.transitionScripts(routeA);
    t.transitionScripts(routeB);
    t.transitionScripts(routeA);

    expect(document.head.querySelectorAll('script[src="/app.js"]')).toHaveLength(1);
    expect(document.head.querySelectorAll('script[src="/a.js"]')).toHaveLength(1);
    expect(document.head.querySelectorAll('script[src="/b.js"]')).toHaveLength(1);
  });

  test("readServerScripts seeds server-rendered scripts so they are not re-added", () => {
    const seeded = document.createElement("script");
    seeded.setAttribute("src", "/app.js");
    seeded.setAttribute(PAGE_HEADER_SCRIPT_ELEMENT_ATTR, "");
    document.head.appendChild(seeded);

    const t = new ScriptTransitioner();
    t.readServerScripts();

    t.transitionScripts([{src: "/app.js"}]);

    const appScripts = document.head.querySelectorAll<HTMLScriptElement>(
      'script[src="/app.js"]',
    );
    expect(appScripts).toHaveLength(1);
    expect(appScripts[0]).toBe(seeded);
  });
});

// every dev transition fetches route CSS, so nativeFetch is mocked to return none
devOnly(() => {
  const VITE_A = "/abs/a.css";

  const fetchMock = vi.mocked(nativeFetch);

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => Response.json({stylesheets: []}));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function viteStylesheet(viteId: string, href = "/ignored.css"): Stylesheet {
    return {href, dataAttr: {name: DEV_VITE_STYLE_ID_ATTR, value: viteId}};
  }

  function plantViteStyle(viteId: string): HTMLStyleElement {
    const style = document.createElement("style");
    style.setAttribute(DEV_VITE_STYLE_ID_ATTR, viteId);
    style.innerHTML = ".x{}";
    document.head.appendChild(style);
    return style;
  }

  test("adopts Vite's injected <style> instead of creating a <link>", async () => {
    const planted = plantViteStyle(VITE_A);
    const t = new StyleTransitioner(manifest);

    await t.transitionStyles("a", [viteStylesheet(VITE_A)]);

    expect(document.head.querySelectorAll("link").length).toBe(0);
    const styles = document.head.querySelectorAll(
      `style[${DEV_VITE_STYLE_ID_ATTR}="${VITE_A}"]`,
    );
    expect(styles).toHaveLength(1);
    expect(styles[0]).toBe(planted);
  });

  test("missing Vite style is logged and skipped (rejected, not added)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = new StyleTransitioner(manifest);

    const cleanup = await t.transitionStyles("a", [viteStylesheet(VITE_A)]);

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(`could not find vite style ${VITE_A}`),
    );
    expect(document.head.querySelectorAll("link, style").length).toBe(0);
    expect(typeof cleanup).toBe("function");
  });

  test("keys by Vite dev id, not href: a seeded node persists across differing hrefs", async () => {
    const planted = plantViteStyle(VITE_A);
    planted.setAttribute(PAGE_HEADER_STYLE_ELEMENT_ATTR, "");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = new StyleTransitioner(manifest);
    t.readServerStyles();

    await t.transitionStyles("a", [viteStylesheet(VITE_A, "/completely-different.css")]);

    const styles = document.head.querySelectorAll(
      `style[${DEV_VITE_STYLE_ID_ATTR}="${VITE_A}"]`,
    );
    expect(styles).toHaveLength(1);
    expect(styles[0]).toBe(planted);
    expect(document.head.querySelectorAll("link").length).toBe(0);
    // keying by href would cause a failed lookup, which logs an error
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("teardown disables the node and keeps it in the DOM (does not remove it)", async () => {
    const planted = plantViteStyle(VITE_A);
    const t = new StyleTransitioner(manifest);

    await t.transitionStyles("a", [viteStylesheet(VITE_A)]);
    expect(planted.disabled).toBe(false);

    const cleanup = await t.transitionStyles("b", []);
    cleanup();

    // Vite keeps the node in its sheetsMap for hot reload
    expect(document.head.contains(planted)).toBe(true);
    expect(planted.disabled).toBe(true);
  });

  // in dev, the server sends a <link> with the vite id. a disabled <link> has no
  // sheet, so the prod check for a failed server stylesheet must not run here.
  test("re-enables a disabled server <link> on transition back (does not replace it)", async () => {
    const link = document.createElement("link");
    link.setAttribute("rel", "stylesheet");
    link.setAttribute("href", "/ignored.css");
    link.setAttribute(DEV_VITE_STYLE_ID_ATTR, VITE_A);
    link.setAttribute(PAGE_HEADER_STYLE_ELEMENT_ATTR, "");
    document.head.appendChild(link);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = new StyleTransitioner(manifest);
    t.readServerStyles();

    const cleanup = await t.transitionStyles("b", []);
    cleanup();
    expect(link.disabled).toBe(true);

    await t.transitionStyles("a", [viteStylesheet(VITE_A)]);

    expect(document.head.contains(link)).toBe(true);
    expect(link.disabled).toBe(false);
    // a replaced link would make the transition look for an injected vite
    // <style>, which is not there, and log an error
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("re-enables a previously-disabled node on transition back", async () => {
    const planted = plantViteStyle(VITE_A);
    const t = new StyleTransitioner(manifest);

    await t.transitionStyles("a", [viteStylesheet(VITE_A)]);
    const cleanup = await t.transitionStyles("b", []);
    cleanup();
    expect(planted.disabled).toBe(true);

    await t.transitionStyles("a", [viteStylesheet(VITE_A)]);
    expect(planted.disabled).toBe(false);
    expect(
      document.head.querySelectorAll(`style[${DEV_VITE_STYLE_ID_ATTR}="${VITE_A}"]`),
    ).toHaveLength(1);
  });

  test("skips global manifest stylesheets in dev (Vite owns global styles)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = new StyleTransitioner(manifest);

    await t.transitionStyles("a", []);

    expect(document.head.querySelector('link[href="/shared.css"]')).toBeNull();
    expect(document.head.querySelectorAll("link").length).toBe(0);
    // /shared.css has no vite id, so a lookup for it would fail and log an error
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("fetches per-route CSS from the dev endpoint with the route name encoded", async () => {
    const t = new StyleTransitioner(manifest);

    await t.transitionStyles("blog/post", []);

    expect(fetchMock).toHaveBeenCalledWith(
      `${DEV_ROUTE_CSS_PATH}?route=${encodeURIComponent("blog/post")}`,
    );
  });

  test("a failed route-CSS fetch is logged and yields no stylesheets (no throw)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    const t = new StyleTransitioner(manifest);

    const cleanup = await t.transitionStyles("a", []);

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("failed to fetch dev route stylesheets"),
      expect.anything(),
    );
    expect(typeof cleanup).toBe("function");
    expect(document.head.querySelectorAll("link, style").length).toBe(0);
  });
});

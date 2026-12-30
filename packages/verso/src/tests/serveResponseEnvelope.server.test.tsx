import {describe, test, expect, vi, afterEach} from "vitest";
import {definePage} from "../core/common/handler/Page";
import {defineEndpoint} from "../core/common/handler/Endpoint";
import {defineMiddleware} from "../core/common/handler/Middleware";
import {setCookie} from "../core/common/cookies";
import type {RoutesMap} from "../core/config";
import {parseHtml, responseBodyAsString, run} from "./helpers/serveResponseHarness";

const routes: RoutesMap = {home: {path: "/", handler: "H"}};

function req(path = "/"): Request {
  return new Request(`http://localhost${path}`);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("serveResponse envelope", () => {
  describe("Dispatch passthrough", () => {
    test("URL matching no route -> 404 fallback (body 'Not found')", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [],
      }));
      const response = await run(req("/missing"), routes, page);
      expect(response.status).toBe(404);
      expect(await responseBodyAsString(response)).toBe("Not found");
    });
  });

  describe("Status & redirect headers", () => {
    test("200 directive -> status 200", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      expect(response.status).toBe(200);
    });

    test("redirect directive -> status matches and Location carries the directive's location", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "redirect", code: 302, location: "/elsewhere"}),
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/elsewhere");
    });

    test("a handler's getHeaders rides a redirect", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "redirect", code: 302, location: "/login"}),
        getHeaders: () => new Headers({"Cache-Control": "no-store"}),
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/login");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    });

    test("a redirect replaces a Location from getHeaders, and warns", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "redirect", code: 302, location: "/login"}),
        getHeaders: () => new Headers({"Location": "/other"}),
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      expect(response.headers.get("Location")).toBe("/login");
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Location"));
    });

    test("a status directive keeps a Location from getHeaders (201 Created)", async () => {
      const endpoint = defineEndpoint(() => ({
        getRouteDirective: () => ({kind: "status", code: 201}),
        getHeaders: () => new Headers({"Location": "/items/7"}),
        getContentType: () => "application/json",
        getResponseData: () => "{}",
      }));
      const response = await run(req(), routes, endpoint);
      expect(response.status).toBe(201);
      expect(response.headers.get("Location")).toBe("/items/7");
    });
  });

  describe("Header accumulation", () => {
    test("handler getHeaders values appear in the response headers", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getHeaders: () => new Headers({"X-Handler": "handler-value"}),
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      expect(response.headers.get("X-Handler")).toBe("handler-value");
    });

    test("middleware getHeaders accumulate WITH the handler's headers (both present)", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getHeaders: () => new Headers({"X-Handler": "handler-value"}),
        getElements: () => [],
      }));
      const mw = defineMiddleware("all", () => ({
        getHeaders: (next) => {
          const headers = next();
          headers.append("X-Middleware", "mw-value");
          return headers;
        },
      }));
      const response = await run(req(), routes, page, {globalMiddleware: [mw]});
      expect(response.headers.get("X-Handler")).toBe("handler-value");
      expect(response.headers.get("X-Middleware")).toBe("mw-value");
    });

    test("Set-Cookie and Location coexist on a redirect (no clobbering)", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => {
          setCookie("sid", "abc");
          return {kind: "redirect", code: 302, location: "/login"};
        },
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/login");
      expect(response.headers.get("Set-Cookie")).toContain("sid=abc");
    });
  });

  describe("Cookies", () => {
    test("a cookie set during getRouteDirective appears as a Set-Cookie header", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => {
          setCookie("session", "xyz");
          return {kind: "ok"};
        },
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      expect(response.headers.get("Set-Cookie")).toContain("session=xyz");
    });

    test("multiple cookies produce multiple Set-Cookie headers", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => {
          setCookie("a", "1");
          setCookie("b", "2");
          return {kind: "ok"};
        },
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      const setCookies = response.headers.getSetCookie();
      expect(setCookies).toHaveLength(2);
      expect(setCookies.some((c) => c.startsWith("a=1"))).toBe(true);
      expect(setCookies.some((c) => c.startsWith("b=2"))).toBe(true);
    });
  });

  describe("Content-Type (cross-handler symmetry)", () => {
    test("page handler -> Content-Type is text/html; charset=utf-8", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getElements: () => [],
      }));
      const response = await run(req(), routes, page);
      expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    });

    test("endpoint with getContentType -> that Content-Type", async () => {
      const endpoint = defineEndpoint(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getContentType: () => "application/json",
        getResponseData: () => "",
      }));
      const response = await run(req(), routes, endpoint);
      expect(response.headers.get("Content-Type")).toBe("application/json");
    });
  });

  describe("Errors", () => {
    test("kind 'error' resolution -> handleError returns 500 'Internal Server Error'", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => {
          throw new Error("directive boom");
        },
        getElements: () => [],
      }));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await run(req(), routes, page);
      expect(response.status).toBe(500);
      expect(await responseBodyAsString(response)).toBe("Internal Server Error");
    });

    // the head is resolved before the status is sent
    test("a head method that throws (getTitle) -> 500", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getTitle: (): string => {
          throw new Error("title boom");
        },
        getElements: () => [],
      }));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await run(req(), routes, page);
      expect(response.status).toBe(500);
      expect(await responseBodyAsString(response)).toBe("Internal Server Error");
    });

    test("a head method that rejects (getStylesheets) -> 500", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getStylesheets: async () => {
          throw new Error("stylesheets boom");
        },
        getElements: () => [],
      }));
      vi.spyOn(console, "error").mockImplementation(() => {});
      const response = await run(req(), routes, page);
      expect(response.status).toBe(500);
      expect(await responseBodyAsString(response)).toBe("Internal Server Error");
    });
  });

  describe("Non-2XX bodies", () => {
    test("404 page status directive -> the full page streams", async () => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "status", code: 404}),
        getElements: () => [<div>not found</div>],
      }));
      const response = await run(req(), routes, page);
      expect(response.status).toBe(404);
      const body = await responseBodyAsString(response);
      expect(body).toContain("<!DOCTYPE html>");
      expect(parseHtml(body).querySelector("div[data-verso-root]")?.textContent).toBe("not found");
    });

    test("404 endpoint status directive -> the endpoint data is the body", async () => {
      const endpoint = defineEndpoint(() => ({
        getRouteDirective: () => ({kind: "status", code: 404}),
        getContentType: () => "application/json",
        getResponseData: () => '{"error":"not found"}',
      }));
      const response = await run(req(), routes, endpoint);
      expect(response.status).toBe(404);
      expect(await responseBodyAsString(response)).toBe('{"error":"not found"}');
    });
  });

  describe("Statuses that forbid a body", () => {
    test.each([204, 205, 304])("page status %i -> handler headers, no body, no Content-Type", async (code) => {
      const page = definePage(() => ({
        getRouteDirective: () => ({kind: "status", code}),
        getHeaders: () => new Headers({"Cache-Control": "no-store"}),
        getElements: () => [<div>unused</div>],
      }));
      const response = await run(req(), routes, page);
      expect(response.status).toBe(code);
      expect(response.body).toBeNull();
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("Content-Type")).toBeNull();
    });
  });
});

import {describe, test, expect, vi, afterEach} from "vitest";
import {defineEndpoint} from "../core/common/handler/Endpoint";
import type {RoutesMap} from "../core/config";
import {responseBodyAsString, run, streamReader} from "./helpers/serveResponseHarness";

const routes: RoutesMap = {home: {path: "/", handler: "H"}};

function req(path = "/"): Request {
  return new Request(`http://localhost${path}`);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("handleEndpoint responses", () => {
  test("string body is returned verbatim", async () => {
    const endpoint = defineEndpoint(() => ({
      getRouteDirective: () => ({kind: "ok"}),
      getContentType: () => "text/plain",
      getResponseData: () => "hello, endpoint",
    }));
    const response = await run(req(), routes, endpoint);
    expect(await responseBodyAsString(response)).toBe("hello, endpoint");
  });

  test("ArrayBuffer body passes its bytes through", async () => {
    const source = "buffer-payload";
    const buffer = new TextEncoder().encode(source).buffer;
    const endpoint = defineEndpoint(() => ({
      getRouteDirective: () => ({kind: "ok"}),
      getContentType: () => "application/octet-stream",
      getResponseData: () => buffer,
    }));
    const response = await run(req(), routes, endpoint);
    expect(await responseBodyAsString(response)).toBe(source);
  });

  test("ReadableStream body passes through incrementally (not buffered)", async () => {
    const encoder = new TextEncoder();
    const transform = new TransformStream<Uint8Array, Uint8Array>();
    const writer = transform.writable.getWriter();
    const endpoint = defineEndpoint(() => ({
      getRouteDirective: () => ({kind: "ok"}),
      getContentType: () => "text/plain",
      getResponseData: () => transform.readable,
    }));
    const response = await run(req(), routes, endpoint);
    const sr = streamReader(response);

    // a write resolves only after its chunk is read, so read before we await it
    const w1 = writer.write(encoder.encode("CHUNK1"));
    await sr.readUntil((t) => t.includes("CHUNK1"));
    await w1;
    expect(sr.text()).toContain("CHUNK1");
    expect(sr.text()).not.toContain("CHUNK2");
    expect(sr.isDone()).toBe(false);

    const w2 = writer.write(encoder.encode("CHUNK2"));
    await sr.readUntil((t) => t.includes("CHUNK2"));
    await w2;
    expect(sr.text()).toBe("CHUNK1CHUNK2");

    await writer.close();
    await sr.readAll();
    expect(sr.isDone()).toBe(true);
    expect(sr.text()).toBe("CHUNK1CHUNK2");
  });

  test("a Promise body resolves to its value", async () => {
    const endpoint = defineEndpoint(() => ({
      getRouteDirective: () => ({kind: "ok"}),
      getContentType: () => "text/plain",
      getResponseData: async () => "async body",
    }));
    const response = await run(req(), routes, endpoint);
    expect(response.status).toBe(200);
    expect(await responseBodyAsString(response)).toBe("async body");
  });

  describe("getResponseData fails before any data", () => {
    test("a sync throw gives a 500", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const endpoint = defineEndpoint(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getContentType: () => "text/plain",
        getResponseData: (): string => {
          throw new Error("data boom");
        },
      }));
      const response = await run(req(), routes, endpoint);
      expect(response.status).toBe(500);
      expect(await responseBodyAsString(response)).toBe("Internal Server Error");
    });

    test("an async rejection gives a 500", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const endpoint = defineEndpoint(() => ({
        getRouteDirective: () => ({kind: "ok"}),
        getContentType: () => "text/plain",
        getResponseData: async (): Promise<string> => {
          throw new Error("data boom");
        },
      }));
      const response = await run(req(), routes, endpoint);
      expect(response.status).toBe(500);
      expect(await responseBodyAsString(response)).toBe("Internal Server Error");
    });
  });
});

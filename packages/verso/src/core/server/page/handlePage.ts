import {type StandardizedPage} from "../../common/handler/Page";
import type {HandlerResponse} from "../dispatchHandler";
import {writeHtmlHeader} from "./writeHtmlHeader";
import {PageBodyWriter} from "./PageBodyWriter";
import {BufferedWriter} from "./BufferedWriter";

export async function handlePage(page: StandardizedPage): Promise<HandlerResponse> {
  const { readable, writable } = new TransformStream<Uint8Array>();

  const buffer = new BufferedWriter(writable.getWriter());

  buffer.write('<!DOCTYPE html><html lang="en">');

  await writeHtmlHeader(page, buffer.write);
  // exceptions from writeHeader will propagate into a 500.
  // we haven't flushed the response buffer yet, so this is safe.

  buffer.flush(); // TTFB

  // stream the body down gradually as Roots resolve.
  void (async () => {
    try {
      await new PageBodyWriter(page, buffer).writeHtmlBody();
      buffer.write('</html>');
    } catch (err) {
      console.error("[verso] unexpected error writing page", err);
    } finally {
      buffer.close();
    }
  })();

  return {
   contentType: 'text/html; charset=utf-8',
   body: readable,
  };
};

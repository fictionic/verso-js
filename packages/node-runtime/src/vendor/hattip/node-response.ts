// Vendored from @hattip/adapter-node@0.0.49 (src/response.ts).
// Upstream: github.com/hattipjs/hattip @ 15aa5ae4d
// Local changes:
// - Removed:
//   - Deno detection + Headers.prototype.set monkey-patch
//   - rawBodySymbol import + branch
// - Renamed:
//   - sendResponse -> sendWebResponse
// - Fixed:
//   - trigger `failure` instead of `reject` on 'error', so the listener
//     is properly removed (upstream leaks one listener per drain wait)
//   - send the head and the buffered chunks when the setImmediate window
//     closes, not when the next chunk arrives (upstream holds them while the
//     stream waits, which delays the first byte of a streamed response)
//
// MIT (c) Fatih Aygün -- see ./LICENSE.

import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Send a fetch API Response into a Node.js HTTP response stream.
 */
export async function sendWebResponse(
	req: IncomingMessage,
	res: ServerResponse,
	fetchResponse: Response,
): Promise<void> {
	const controller = new AbortController();
	const signal = controller.signal;

	req.once("close", () => {
		controller.abort();
	});

	res.once("close", () => {
		controller.abort();
	});

	const hasContentLength = fetchResponse.headers.has("Content-Length");

	const body = fetchResponse.body;
	if (!body) {
		if (!hasContentLength) {
			res.setHeader("Content-Length", "0");
		}
		writeHead(fetchResponse, res, req);
		res.end();
		return;
	}

	const chunks: Uint8Array[] = [];
	let bufferWritten = false;
	let bodyEnded = false;

	setImmediate(() => {
		if (bodyEnded) return;
		writeHead(fetchResponse, res, req);
		for (const chunk of chunks) res.write(chunk);
		chunks.length = 0;
		bufferWritten = true;
	});

	try {
		// @ts-expect-error -- bogus error: lib.dom.d.ts's ReadableStream doesn't declare [Symbol.asyncIterator], but undici (Node's actual ReadableStream impl) supports async iteration.
		for await (const chunk of body) {
			if (signal.aborted) {
				body.cancel().catch(() => {});
				return;
			}
			if (bufferWritten) {
				await writeAndAwait(chunk, res, signal);
				if (signal.aborted) {
					body.cancel().catch(() => {});
					return;
				}
			} else {
				chunks.push(chunk);
			}
		}
	} finally {
		bodyEnded = true;
	}

	if (signal.aborted) return;

	if (bufferWritten) {
		res.end();
		return;
	}

	// We were able to read the whole body before setImmediate. Write at once.
	const buffer = Buffer.concat(chunks);

	if (!hasContentLength) {
		res.setHeader("Content-Length", buffer.length);
	}
	writeHead(fetchResponse, res, req);
	res.end(buffer);
}

function writeHead(
	fetchResponse: Response,
	nodeResponse: ServerResponse,
	nodeRequest: IncomingMessage,
) {
	nodeResponse.statusCode = fetchResponse.status;
	if (nodeRequest.httpVersionMajor === 1 && fetchResponse.statusText) {
		nodeResponse.statusMessage = fetchResponse.statusText;
	}

	const uniqueHeaderNames = new Set(fetchResponse.headers.keys());

	for (const key of uniqueHeaderNames) {
		if (key === "set-cookie") {
			const setCookie = fetchResponse.headers.getSetCookie!();
			nodeResponse.setHeader("set-cookie", setCookie);
		} else {
			nodeResponse.setHeader(key, fetchResponse.headers.get(key)!);
		}
	}
}

async function writeAndAwait(
	chunk: Uint8Array,
	res: ServerResponse,
	signal: AbortSignal,
) {
	const written = (res.write as any)(chunk);
	if (!written) {
		await new Promise<void>((resolve, reject) => {
			function cleanup() {
				res.off("drain", success);
				res.off("error", failure);
				signal.removeEventListener("abort", success);
			}

			function success() {
				cleanup();
				resolve();
			}

			function failure(reason: unknown) {
				cleanup();
				reject(reason);
			}

			res.once("drain", success);
			res.once("error", failure);
			signal.addEventListener("abort", success);
		});
	}
}

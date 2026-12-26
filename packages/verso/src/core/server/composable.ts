import type {Serve} from "@verso-js/contract";
import type {MaybePromise} from "../../util/promise";

export type ComposableCtx = Readonly<{
  /**
   * The Request from upstream.
   */
  request: Request;
  /**
   * The IP address from upstream.
   */
  ip: string | null;
  /**
   * The URL of the Request.
   */
  url: URL;
}>;

/**
 * Pass to `next` to modify the downstream context.
 */
export type DownstreamOverrides = Omit<ComposableCtx,
  'url' // url is a derived property of request
>;

export type Next = (overrides?: Partial<DownstreamOverrides>) => Promise<Response>;

export type Composable = (ctx: ComposableCtx, next: Next) => MaybePromise<Response>;

export const compose = (composables: Composable[], final: Serve): Serve => {
  type Reducer = (downstream: Serve, composable: Composable) => Serve;
  const reducer: Reducer = (downstream, composable) => {
    return async (request, info) => {
      let calledNext = false;
      const next: Next = (overrides) => {
        if (calledNext) {
          throw new Error("[verso] cannot call next() more than once");
        }
        calledNext = true;
        const downstreamRequest = overrides?.request ?
          // ensure that the upstream abort signal always propagates.
          withMergedSignal(overrides.request, request.signal)
          : request;
        return downstream(downstreamRequest, {
          ip: overrides?.ip !== undefined ? overrides.ip : info.ip, // allow setting ip to null
        });
      };
      const ctx: ComposableCtx = Object.freeze({
        request,
        url: new URL(request.url),
        ip: info.ip,
      });
      return composable(ctx, next);
    };
  };
  return composables.reduceRight<Serve>(reducer, final);
}

function withMergedSignal(request: Request, upstreamSignal: AbortSignal): Request {
  return new Request(request, {
    signal: AbortSignal.any([upstreamSignal, request.signal]),
  });
}

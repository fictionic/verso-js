import type {AnyStandardizedHandler} from "../common/handler/RouteHandler";
import {handleEndpoint} from "./handleEndpoint";
import {handlePage} from "./page/handlePage";
import {exhaustive} from "../../util/invariant";

export type HandlerResponse = {
  contentType: string;
  body: BodyInit;
};

export async function dispatchHandler(handler: AnyStandardizedHandler): Promise<HandlerResponse> {
  switch(handler.type) {
    case 'page':
      // we can start streaming a page response right away.
      return handlePage(handler);
    case 'endpoint':
      // with an endpoint, we have to wait until the responsedata promise is
      // resolved. if it rejects, that's a 500 (handled by composeServer).
      return await handleEndpoint(handler);
    default:
      exhaustive(handler);
  }
}

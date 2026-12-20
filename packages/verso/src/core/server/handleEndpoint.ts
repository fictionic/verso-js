import type {StandardizedEndpoint} from "../common/handler/Endpoint";
import type {HandlerResponse} from "./dispatchHandler";

export async function handleEndpoint(endpoint: StandardizedEndpoint): Promise<HandlerResponse> {
  const data = await endpoint.getResponseData();
  return {
    contentType: endpoint.getContentType(),
    body: data,
  };
}

import type {Composable} from "./composable";

export type ServerInterceptor = Composable;

export function defineServerInterceptors(interceptors: ServerInterceptor[]): ServerInterceptor[] {
  return interceptors;
}

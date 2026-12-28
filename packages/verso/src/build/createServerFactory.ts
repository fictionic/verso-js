import type {RouteHandlerDefinition} from "../core/common/handler/RouteHandler";
import type {MiddlewareDefinition} from "../entries";
import type {RoutesMap, ServerSettings} from "../core/config";
import {makeLinkStylesheet, type Script, type Stylesheet} from "../core/common/handler/Page";
import {createViteBundleLoader, makeAsyncScript} from "./ViteBundleLoader";
import {Resolver, type GetRouteHandler} from "../core/common/resolver";
import {CLIENT_BUNDLE_URL_PREFIX, clientAssetUrlToPath} from "./paths";
import {composeServer} from "../core/server/composeServer";
import {readDeploymentSettings} from "../core/server/deployment";
import type {Server, ServerFactory, ServerRuntime} from "@verso-js/contract";
import {lookup as lookupMimeType} from 'mrmime';
import type {Composable} from "../core/server/composable";

type CreateServerFactoryOpts = {
  routes: RoutesMap,
  middleware: MiddlewareDefinition[],
  routeHandlers: {
    [routeName: string]: RouteHandlerDefinition<any, any, any>;
  },
  settings: ServerSettings,
  resolvedInterceptors: Composable[],
};

export function createServerFactory({
  routes,
  middleware,
  routeHandlers,
  settings,
  resolvedInterceptors,
}: CreateServerFactoryOpts): ServerFactory {
  return (runtime: ServerRuntime): Server => {
    // first create the resolver
    const { manifest } = runtime;
    const globalScripts: Script[] = manifest.global.scripts.map(makeAsyncScript);
    const globalStylesheets: Stylesheet[] = manifest.global.stylesheets.map(makeLinkStylesheet);
    const routeScriptUrls: Record<string, string[]> = {};
    const routeStylesheets: Record<string, Stylesheet[]> = {};
    for (const [routeName, assets] of Object.entries(manifest.routes)) {
      routeScriptUrls[routeName] = assets.scripts;
      routeStylesheets[routeName] = assets.stylesheets.map(makeLinkStylesheet);
    }
    const bundleLoader = createViteBundleLoader({
      getGlobalScripts: () => globalScripts,
      getGlobalStylesheets: () => globalStylesheets,
      getRouteScriptUrls: (routeName) => routeScriptUrls[routeName] ?? [],
      getRouteStylesheets: (routeName) => routeStylesheets[routeName] ?? [],
    });
    // systemMiddleware has to come first, so bundles are fetched before any userland assets
    const systemMiddleware = [bundleLoader];
    const globalMiddleware = [...systemMiddleware, ...middleware];
    const getRouteHandler: GetRouteHandler = (routeName: string) => routeHandlers[routeName] ?? null;
    const resolver = new Resolver(routes, getRouteHandler, globalMiddleware);

    // then create the bundle serving endpoint
    const { loadBundle } = runtime;
    const serveBundles: Composable = async ({ url }, next) => {
      if (url.pathname.startsWith(CLIENT_BUNDLE_URL_PREFIX)) {
        const basename = clientAssetUrlToPath(url.pathname);
        const contents = await loadBundle(basename);
        if (!contents) {
          return new Response("Bundle file not found", {
            status: 404,
          });
        }
        const contentType = lookupMimeType(basename) ?? 'application/octet-stream';
        // @ts-expect-error -- bogus error: lib.dom.d.ts defines BufferSource as ArrayBufferView<ArrayBuffer>, but undici (Node's actual Response impl) accepts ArrayBufferLike
        return new Response(contents, {
          headers: {
            'Content-Type': contentType,
            'Cache-Control': 'public, max-age=31536000, immutable', // chunks are content-hashed
          },
        });
      }
      return next();
    }

    // now we can wire it all together
    return composeServer({
      resolver,
      manifest,
      serveInternal: serveBundles,
      settings,
      deployment: {
        ...readDeploymentSettings(runtime.getEnv),
        allowLoopbackHosts: runtime.allowLoopbackHosts ?? false,
      },
      resolvedInterceptors,
    });
  }
}

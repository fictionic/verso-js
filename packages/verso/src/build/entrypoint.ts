import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {fillClientSettings, fillServerConfig, type VersoConfig} from '../core/config';
import {VERSO_ENTRY} from './paths';
import type {ServerFactory} from '@verso-js/contract';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BOOTSTRAPCLIENT_PATH = path.resolve(__dirname, VERSO_ENTRY.bootstrapClient);
const CREATESERVERFACTORY_PATH = path.resolve(__dirname, VERSO_ENTRY.createServerFactory);

export interface EntrypointGenerator {
  generateClientEntrypoint(): string;
  generateServerEntrypoint(): string;
}

export function createEntrypointGenerator(
  baseImportPath: string,
  versoConfig: VersoConfig,
): EntrypointGenerator {

  const { routes, middleware, server: unfilledServerConfig, client: unfilledClientSettings } = versoConfig;
  const {
    settings: serverSettings,
    interceptorsPath: serverInterceptorsPath,
  } = fillServerConfig(unfilledServerConfig)
  const clientSettings = fillClientSettings(unfilledClientSettings);
  const middlewareResolvedPath = middleware ?
    path.resolve(baseImportPath, middleware) : null;

  return {
    generateClientEntrypoint(): string {
      const pageImporterEntries = Object.entries(routes)
        .map(([routeName, routeConfig]) => {
          // clientside, we generate lazy-loaders so each page is only imported when routed to
          // TODO: ensure that the requested routes's loader is module-preloaded
          const handlerPath = routeConfig.handler;
          const absolutePagePath = path.resolve(baseImportPath, handlerPath);
          return `${quote(routeName)}: async () => (await import(${quote(absolutePagePath)})).default`;
        });

      return `
${renderImportDefaultAs('bootstrapClient', BOOTSTRAPCLIENT_PATH)}

const routes = ${JSON.stringify(routes)};

const clientSettings = ${JSON.stringify(clientSettings)};

const pageLoaders = {
  ${pageImporterEntries.join(',\n  ')}
};

${renderImportDefaultAsWithFallback('middleware', middlewareResolvedPath, '[]')}

bootstrapClient(routes, pageLoaders, middleware, clientSettings);
`.trim();
    },

    generateServerEntrypoint(): string {
      const routeHandlerArray = Object.entries(routes)
        .map(([routeName, routeConfig]) => {
          const handlerPath = routeConfig.handler;
          return {
            routeName,
            modulePath: path.resolve(baseImportPath, handlerPath),
          };
        });
      const routeHandlerModulePaths = routeHandlerArray.map(({ modulePath }) => modulePath);
      const {
        importStatements: routeHandlerImportStatements,
        importNames: routeHandlerImportNames,
      } = generateStaticImports(routeHandlerModulePaths, 'handler');
      const routeHandlerImportEntries = routeHandlerArray
        .map(({ routeName }, i) => `${quote(routeName)}: ${routeHandlerImportNames[i]}`);

      const serverInterceptorsResolvedPath = serverInterceptorsPath ?
        path.resolve(baseImportPath, serverInterceptorsPath) : null;

      return `
${renderImportDefaultAs('createServerFactory', CREATESERVERFACTORY_PATH)}

const routes = ${JSON.stringify(routes)};

${routeHandlerImportStatements.join('\n')}
const routeHandlers = {
  ${routeHandlerImportEntries.join(',\n  ')}
};

${renderImportDefaultAsWithFallback('middleware', middlewareResolvedPath, '[]')}

${renderImportDefaultAsWithFallback('resolvedInterceptors', serverInterceptorsResolvedPath, '[]')}

const settings = ${JSON.stringify(serverSettings)};

export default createServerFactory({
  routes,
  routeHandlers,
  middleware,
  settings,
  resolvedInterceptors,
});
`.trim();
    }
  };
};

export type ServerEntry = {
  default: ServerFactory;
};

function quote(s: string) {
  return JSON.stringify(s);
}

function renderImportDefaultAs(importName: string, modulePath: string): string {
  return `import ${importName} from ${quote(modulePath)};`;
}

function renderImportDefaultAsWithFallback(importName: string, modulePath: string | null, fallback: string): string {
  return modulePath ?
    renderImportDefaultAs(importName, modulePath)
    : `const ${importName} = ${fallback};`;
}

type StaticImports = {
  importStatements: string[];
  importNames: string[];
};
function generateStaticImports(modulePaths: string[], key: string): StaticImports {
  const importStatements: string[] = [];
  const importNames: string[] = [];
  modulePaths.forEach((modulePath, i) => {
    const importName = `${key}_${i}`;
    importNames.push(importName);
    importStatements.push(renderImportDefaultAs(importName, modulePath));
  });
  return {
    importStatements,
    importNames,
  };
}


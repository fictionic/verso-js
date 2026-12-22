import {createFileLoader, type PathFilter} from "./file";

export type StaticCacheOptions = {
  maxAge?: number;
  immutable?: boolean;
  etag?: boolean;
};

export type StaticFileServer = {
  tryServeStatic: (req: Request) => Response | null;
};

const staticPathFilter: PathFilter = (p: string) => {
  // filter out all dotfiles except for .well-known.
  // note that this applies to the relative file paths the loader sees, not to
  // the url paths under staticDir, so there is no leading slash.
  const segments = p.split('/');
  // this isn't exactly the same as what sirv does. sirv serves any file within
  // any directory named .well-known, even something like
  // .foo/bar/.well-known/baz -- but it's not clear this is intentional.
  if (segments[0] === '.well-known') return true;
  if (segments.some(s => s.startsWith('.'))) return false;
  return true;
}

export function createStaticFileServer(rootDir: string, cacheOpts: StaticCacheOptions): StaticFileServer {
  // the static dir is always present, guaranteed by the verso build.
  const staticFileLoader = createFileLoader(rootDir, {
    scanDotfiles: true, // for /.well-known
    pathFilter: staticPathFilter,
  });
  return {
    tryServeStatic: (req: Request) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const { pathname: rawPathname } = new URL(req.url);
        let pathname: string;
        try {
          // use decodeURI instead of decodeURIComponent to match sirv, used by
          // vite's dev server and the node preview server. the only difference
          // is that decodeURI does not decode reserved URI characters (e.g. #,
          // &, +, /, etc.). so a request for, e.g., /foo%23bar would not be
          // decoded to /foo#bar, and would likely 404. see sirv#180.
          pathname = decodeURI(rawPathname);
        } catch {
          return null; // invalid percent-encoding. fall through to verso.
        }
        // strip leading path separator, since the file loader doesn't put those in the key
        const normalizedPathname = pathname.replace(/^\/+/, '');
        const loaded = staticFileLoader.loadFile(normalizedPathname);
        if (loaded) {
          if (cacheOpts.etag && req.headers.get('If-None-Match') === loaded.etag) {
            return new Response(null, { status: 304 });
          }
          return new Response(loaded.file, {
            headers: makeHeaders(loaded.etag, cacheOpts),
          });
        }
      }
      return null;
    },
  };
}

function makeHeaders(fileEtag: string, opts: StaticCacheOptions): Headers {
  const headers = new Headers();
  const { maxAge, immutable, etag } = opts;
  if (typeof maxAge === 'number') {
    let cacheControl: string;
    if (maxAge > 0) {
      cacheControl = `public, max-age=${maxAge}`;
      if (immutable) {
        cacheControl += ', immutable';
      }
    } else {
      // match sirv's implementation
      cacheControl = 'public, max-age=0, must-revalidate';
    }
    headers.append('Cache-Control', cacheControl);
  }
  if (etag) {
    headers.append('ETag', fileEtag);
  }
  return headers;
}


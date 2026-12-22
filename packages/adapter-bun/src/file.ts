import path from "node:path";
import type {BunFile} from "bun";

export type LoadedFile = {
  file: BunFile;
  etag: string;
}

export interface FileLoader {
  loadFile: (pathname: string) => LoadedFile | null;
}

export type PathFilter = (p: string) => boolean;

export type FilterOpts = {
  /**
   * Whether dotfiles are scanned from the filesystem at all.
   * Default false.
   */
  scanDotfiles?: boolean;
  /**
   * Function that indicates whether a scanned file path should be loadable.
   * Default: all paths are allowed.
   */
  pathFilter?: PathFilter;
};

export function createFileLoader(rootDir: string, filterOpts?: FilterOpts): FileLoader {
  const filesMap: Map<string, BunFile> = new Map();
  const glob = new Bun.Glob('**/*');
  const { scanDotfiles, pathFilter } = filterOpts ?? {};
  const paths = glob.scanSync({ cwd: rootDir, dot: scanDotfiles ?? false });
  for (const p of paths) {
    if (pathFilter && !pathFilter(p)) continue;
    filesMap.set(p, Bun.file(path.join(rootDir, p)));
  }
  return {
    loadFile: (pathname: string) => {
      // we only return files that we found in the initial walk,
      // so there's no risk of a leak from a ../ path segment
      const file = filesMap.get(pathname);
      if (!file) return null;
      return {
        file,
        etag: `W/"${file.size}-${file.lastModified}"`,
      }
    },
  };
}

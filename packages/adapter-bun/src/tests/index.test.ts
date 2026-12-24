import { describe, expect, test } from 'bun:test';
import type { BuildPaths } from '@verso-js/contract';
import { bun, type BunAdapterOptions } from '../index';

const PATHS: BuildPaths = {
  serverEntryBasename: 'server/entry.mjs',
  clientManifestBasename: 'manifest.mjs',
  clientBundleDirBasename: 'client',
  staticDirBasename: 'static',
};

async function emittedEntry(opts?: BunAdapterOptions): Promise<string> {
  let entry: string | undefined;
  await bun(opts).adapt({
    paths: PATHS,
    writeEntry: (contents) => {
      entry = contents;
      return Promise.resolve();
    },
  });
  return entry!;
}

describe('bun adapter entry', () => {
  // bootBun requires staticCacheOpts. an undefined value made every static hit throw.
  test('with no staticCacheOpts, the entry passes an empty object', async () => {
    expect(await emittedEntry()).toContain('staticCacheOpts: {},');
  });

  test('the entry passes the given staticCacheOpts', async () => {
    expect(await emittedEntry({ staticCacheOpts: { maxAge: 60 } })).toContain('staticCacheOpts: {"maxAge":60},');
  });
});

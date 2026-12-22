import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createFileLoader } from '../file';

let tmpDir: string;
let rootDir: string;

beforeAll(() => {
  tmpDir = mkdtempSync(path.join(tmpdir(), 'verso-file-loader-'));
  rootDir = path.join(tmpDir, 'root');
  mkdirSync(path.join(rootDir, 'a', 'b'), { recursive: true });
  writeFileSync(path.join(rootDir, 'top.txt'), 'top');
  writeFileSync(path.join(rootDir, 'a', 'b', 'nested.txt'), 'nested');
  writeFileSync(path.join(rootDir, '.hidden'), 'hidden');
  // a file outside rootDir, for the ../ test
  writeFileSync(path.join(tmpDir, 'outside.txt'), 'outside');
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('createFileLoader', () => {
  test('loads nested files by their relative path', async () => {
    const loader = createFileLoader(rootDir);
    expect(await loader.loadFile('a/b/nested.txt')?.file.text()).toBe('nested');
  });

  test('an unknown path gives null', () => {
    expect(createFileLoader(rootDir).loadFile('nope.txt')).toBeNull();
  });

  test('a path outside rootDir gives null', () => {
    expect(createFileLoader(rootDir).loadFile('../outside.txt')).toBeNull();
  });

  test('skips dotfiles by default', () => {
    expect(createFileLoader(rootDir).loadFile('.hidden')).toBeNull();
  });

  test('the etag is weak, from the file size and mtime', () => {
    const loaded = createFileLoader(rootDir).loadFile('top.txt')!;
    expect(loaded.etag).toBe(`W/"3-${loaded.file.lastModified}"`);
  });
});

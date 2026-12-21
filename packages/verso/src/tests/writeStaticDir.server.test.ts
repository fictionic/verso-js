import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { writeStaticDir } from '../build/staticDir';

let tmpDir: string;
let publicDir: string;
let dest: string;

beforeEach(() => {
  tmpDir = mkdtempSync(path.join(tmpdir(), 'verso-static-dir-'));
  publicDir = path.join(tmpDir, 'public');
  dest = path.join(tmpDir, 'dist', 'static');
  mkdirSync(path.join(publicDir, '.well-known'), { recursive: true });
  writeFileSync(path.join(publicDir, 'robots.txt'), 'User-agent: *');
  writeFileSync(path.join(publicDir, '.well-known', 'security.txt'), 'Contact: mailto:security@example.com');
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

// all file paths under dir, relative to it
function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

describe('writeStaticDir', () => {
  test('copies the publicDir, with its dotfiles', () => {
    writeStaticDir(publicDir, dest);
    expect(listFiles(dest)).toEqual([path.join('.well-known', 'security.txt'), 'robots.txt']);
  });

  test('with no publicDir, makes an empty static dir', () => {
    writeStaticDir(null, dest);
    expect(listFiles(dest)).toEqual([]);
  });

  test('with a publicDir that does not exist, makes an empty static dir', () => {
    writeStaticDir(path.join(tmpDir, 'missing'), dest);
    expect(listFiles(dest)).toEqual([]);
  });

  describe('a rebuild removes the static files of the previous build', () => {
    beforeEach(() => {
      mkdirSync(dest, { recursive: true });
      writeFileSync(path.join(dest, 'stale.txt'), 'old');
    });

    test('with a publicDir', () => {
      writeStaticDir(publicDir, dest);
      expect(listFiles(dest)).not.toContain('stale.txt');
    });

    test('with no publicDir', () => {
      writeStaticDir(null, dest);
      expect(listFiles(dest)).toEqual([]);
    });

    test('with a publicDir that does not exist', () => {
      writeStaticDir(path.join(tmpDir, 'missing'), dest);
      expect(listFiles(dest)).toEqual([]);
    });
  });
});

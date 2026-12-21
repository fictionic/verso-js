import {cpSync, existsSync, mkdirSync, rmSync} from "node:fs";

export function writeStaticDir(publicDir: string | null, staticDir: string) {
  // ensure there is always a static dir in the build output, so runtime
  // adapters don't have to handle the case where it's missing
  rmSync(staticDir, { recursive: true, force: true });
  mkdirSync(staticDir, { recursive: true });
  if (publicDir && existsSync(publicDir)) {
    cpSync(publicDir, staticDir, { recursive: true });
  }
}

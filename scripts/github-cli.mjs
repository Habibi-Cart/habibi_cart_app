import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function githubCli() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const candidates = [
    path.join(root, 'build/tools/gh/bin/gh.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'GitHub CLI/gh.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft/WinGet/Links/gh.exe')
  ].filter(Boolean);
  return candidates.find(file => existsSync(file)) || 'gh';
}

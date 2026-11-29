import { spawn } from 'node:child_process';
import { githubCli } from './github-cli.mjs';

// Run interactively in the user's terminal. GitHub CLI manages authentication
// locally; the build scripts never read or embed the token.
const child = spawn(githubCli(), ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'], {
  stdio: 'inherit', windowsHide: true
});
child.once('error', () => {
  console.error('Install GitHub CLI first: winget install --id GitHub.cli --exact');
  process.exitCode = 1;
});
child.once('exit', code => { process.exitCode = code || 0; });

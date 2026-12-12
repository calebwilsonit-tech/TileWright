// Builds the Linux AppImage and tar.gz with electron-builder, using the Electron this repository already runs on
// (package.json `electronDist`) so Electron itself is not downloaded. Extra arguments go to electron-builder,
// e.g. `npm run dist:linux -- --linux tar.gz` to skip the AppImage.
import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

const TRIES = Number(process.env.DIST_TRIES ?? 3);
const say = (text) => process.stdout.write(`[dist-linux] ${text}\n`);
const run = () =>
  new Promise((resolve) => {
    const child = spawn('npx', ['electron-builder', '--linux', '--publish', 'never', ...process.argv.slice(2)], { stdio: 'inherit' });
    child.on('exit', (code) => resolve(code ?? 1));
  });

let code = 1;
for (let attempt = 1; attempt <= TRIES && code !== 0; attempt++) {
  say(`electron-builder, try ${attempt} of ${TRIES}`);
  code = await run();
}
say(code === 0 ? `Done. The AppImage and tar.gz are in ${path.resolve('release')}` : 'The build did not finish. Run `npm run dist:linux` again.');
process.exit(code);

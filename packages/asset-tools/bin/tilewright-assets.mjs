#!/usr/bin/env node
/* global console, process, URL */
// The command line front of the asset tools. Run `npm run build -w @tilewright/asset-tools` once first.
import { existsSync } from 'node:fs';

const built = new URL('../dist/cli.mjs', import.meta.url);
if (!existsSync(built)) {
  console.error('Build the asset tools first: npm run build -w @tilewright/asset-tools');
  process.exit(1);
}
const { main } = await import(built.href);
await main();

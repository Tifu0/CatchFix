#!/usr/bin/env node
import { publishSourceMaps } from './publish.ts';

const cleaned = await publishSourceMaps({
  root: process.cwd(),
  directory: process.argv[2] ?? '.next',
  environment: process.env,
  print: (line) => process.stdout.write(`${line}\n`),
});
// A build that would publish source code must not go on.
process.exitCode = cleaned ? 0 : 1;

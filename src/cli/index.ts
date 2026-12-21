#!/usr/bin/env node
//! Punto de entrada de la CLI headless: `node dist/cli/index.js --scan-once ...`

import { main } from '../core/cli.ts';

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e) => {
    console.error(`error inesperado: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    process.exitCode = 1;
  });

#!/usr/bin/env node
import { runCli } from "../src/cli.js";

const argv = process.argv.slice(2);
const jsonMode = argv.includes("--json");

runCli(argv).catch((err) => {
  if (jsonMode) {
    console.error(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
  } else {
    console.error(`\nError: ${err.message}`);
  }
  process.exitCode = 1;
});

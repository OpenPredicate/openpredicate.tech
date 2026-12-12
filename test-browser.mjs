/**
 * test-browser.mjs — lib/browser.mjs must fail fast, never hang.
 *
 * `npm run test:layout` once ran for more than five minutes on a Mac with no
 * output: the debugging port was fixed, a Chrome orphaned by an interrupted
 * run held it, and every wait was unbounded. These tests stand in fake
 * "Chrome" binaries for each way a browser can fail to be driven, and check
 * that launch() rejects within seconds, saying why. No real browser needed.
 *
 *   node --test test-browser.mjs
 */

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { findChrome, launch } from "./lib/browser.mjs";

const dir = mkdtempSync(join(tmpdir(), "op-fake-chrome-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** An executable that runs `body` as a Node script, standing in for Chrome. */
function fakeChrome(name, body) {
  const path = join(dir, name);
  writeFileSync(path, `#!${process.execPath}\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** Run `fn` with CHROME_PATH set, and time how long launch() takes to give up. */
async function withChrome(binary, fn) {
  const previous = process.env.CHROME_PATH;
  process.env.CHROME_PATH = binary;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = previous;
  }
}

async function rejection(promise) {
  const started = Date.now();
  const error = await promise.then(
    () => assert.fail("launch() succeeded with a browser that cannot be driven"),
    (e) => e,
  );
  return { error, seconds: (Date.now() - started) / 1000 };
}

// Each test has a hard timeout so that a regression fails instead of hanging.
const opts = { timeout: 20_000 };

test("a CHROME_PATH that does not exist is an error, not a fallback", opts, async () => {
  const missing = join(dir, "no-such-chrome");
  await withChrome(missing, async () => {
    assert.throws(() => findChrome(), /CHROME_PATH is .*no-such-chrome, which does not exist/);
    const { error } = await rejection(launch());
    assert.match(error.message, /does not exist/);
  });
});

test(
  "a browser that exits at once fails at once, with its exit code and output",
  opts,
  async () => {
    const binary = fakeChrome(
      "exits",
      `process.stderr.write("profile is locked\\n"); process.exit(3);`,
    );
    await withChrome(binary, async () => {
      const { error, seconds } = await rejection(launch());
      assert.ok(seconds < 3, `took ${seconds}s to notice Chrome had exited`);
      assert.match(error.message, /exited \(code 3\) before DevTools came up/);
      assert.match(error.message, /profile is locked/);
    });
  },
);

test("a browser that never opens a DevTools port fails at the deadline", opts, async () => {
  const binary = fakeChrome("silent", `setInterval(() => {}, 1000);`);
  await withChrome(binary, async () => {
    const { error, seconds } = await rejection(launch({ startupMs: 1000 }));
    assert.ok(seconds < 3, `took ${seconds}s to give up`);
    assert.match(error.message, /did not expose a DevTools page within 1s/);
  });
});

test("a DevTools port that accepts and never answers fails at the deadline", opts, async () => {
  // What an orphaned or wedged Chrome looks like from outside: the port is
  // open, and requests to it sit there forever.
  const wedged = createServer(() => {});
  await new Promise((ok) => wedged.listen(0, "127.0.0.1", ok));
  const { port } = wedged.address();
  const binary = fakeChrome(
    "wedged",
    `process.stderr.write("DevTools listening on ws://127.0.0.1:${port}/devtools/browser/x\\n");
     setInterval(() => {}, 1000);`,
  );
  try {
    await withChrome(binary, async () => {
      const { error, seconds } = await rejection(launch({ startupMs: 1500 }));
      assert.ok(seconds < 4, `took ${seconds}s to give up`);
      assert.match(error.message, /did not expose a DevTools page within 1.5s/);
    });
  } finally {
    wedged.closeAllConnections();
    wedged.close();
  }
});

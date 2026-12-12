/**
 * browser.mjs — just enough of the Chrome DevTools Protocol to measure a page.
 *
 * The layout tests need a real engine: viewport width, computed colour and box
 * geometry cannot be asserted from HTML. Hand-rolled rather than pulling in a
 * driver, to keep this repo's dependency list as short as it already is — it is
 * one WebSocket and four commands.
 *
 * Chrome's own `--window-size` silently clamps to 500px, which is useless for a
 * phone-width check, so the viewport is set through Emulation instead. That
 * clamp is the reason these tests exist in this form: a screenshot at
 * `--window-size=390` is not a 390px render, and trusting one hides real bugs.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Where Chrome tends to be. CHROME_PATH wins, which is how CI pins it. */
const CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/**
 * The Chrome to drive, or null. A CHROME_PATH that points nowhere is an error,
 * not a hint: falling back to some other Chrome would hide the typo.
 */
export function findChrome() {
  const pinned = process.env.CHROME_PATH;
  if (pinned) {
    if (!existsSync(pinned)) throw new Error(`CHROME_PATH is ${pinned}, which does not exist.`);
    return pinned;
  }
  return CANDIDATES.find((p) => existsSync(p)) ?? null;
}

/** How long Chrome gets to come up, and each DevTools command to answer. */
const STARTUP_MS = 15_000;
const COMMAND_MS = 15_000;

/** Reject with `message` unless `promise` settles within `ms`. */
function within(ms, promise, message) {
  let timer;
  const deadline = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(message)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Launch headless Chrome and return a handle with `measure()` and `close()`.
 *
 * Every wait is bounded. The suite once hung for minutes, silently, on a Mac:
 * the debugging port was fixed, so a Chrome orphaned by an interrupted run kept
 * it, and the next run sent its requests to that one and waited for answers
 * that never came. Now Chrome picks a free port and says which on stderr, and
 * anything that cannot be driven fails within seconds, saying why.
 *
 * @param {object} [opts]
 * @param {number} [opts.startupMs] how long to wait for DevTools to come up
 */
export async function launch({ startupMs = STARTUP_MS } = {}) {
  const binary = findChrome();
  if (!binary) throw new Error("No Chrome found. Set CHROME_PATH to a Chrome or Chromium binary.");

  const profile = mkdtempSync(join(tmpdir(), "op-browser-"));
  const child = spawn(
    binary,
    [
      "--headless",
      "--disable-gpu",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      // A fresh profile on macOS can stop at a Keychain prompt nobody sees.
      "--use-mock-keychain",
      // CI containers frequently lack the kernel namespaces Chrome's sandbox
      // wants, and /dev/shm is often tiny. Loosened only there, and only ever
      // pointed at a build this repo just produced.
      ...(process.env.CI ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
      // 0: Chrome picks a free port and prints it, so a leftover Chrome can
      // never answer in this one's place.
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  // Keep reading stderr for Chrome's whole life: a full pipe would block it.
  // The tail goes into error messages.
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  const said = () => (stderr.trim() ? `\nChrome said:\n${stderr.trim()}` : "");

  const exited = new Promise((ok) => child.once("exit", (code, signal) => ok({ code, signal })));
  // An interrupted run must not leave Chrome behind.
  const reap = () => child.kill("SIGKILL");
  process.once("exit", reap);

  const removeProfile = async () => {
    process.off("exit", reap);
    // SIGTERM first: Chrome then stops its helper processes too. Killed
    // outright, the helpers outlive it and keep writing into the profile.
    child.kill("SIGTERM");
    await within(3000, exited, "").catch(() => child.kill("SIGKILL"));
    await within(2000, exited, "").catch(() => {});
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  };

  let starting = true;
  try {
    const listening = new Promise((ok) => {
      child.stderr.on("data", () => {
        const port = stderr.match(/DevTools listening on ws:\/\/[^:/]+:(\d+)\//)?.[1];
        if (port) ok(Number(port));
      });
    });
    // Both are only ever raced against; marked handled so that Chrome exiting
    // at close() is not an unhandled rejection.
    const died = exited.then(({ code, signal }) => {
      throw new Error(
        `Chrome (${binary}) exited (${signal ?? `code ${code}`}) before DevTools came up.${said()}`,
      );
    });
    const failedToStart = new Promise((_, fail) =>
      child.once("error", (error) =>
        fail(new Error(`Could not start ${binary}: ${error.message}`)),
      ),
    );
    died.catch(() => {});
    failedToStart.catch(() => {});

    const ready = (async () => {
      const port = await Promise.race([listening, died, failedToStart]);
      // The page target can appear a moment after the port opens. `starting`
      // stops this loop once the deadline below has given up on it.
      while (starting) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
            signal: AbortSignal.timeout(1000),
          });
          const page = (await response.json()).find((t) => t.type === "page");
          if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
        } catch {}
        await sleep(100);
      }
    })();
    ready.catch(() => {});

    const socketUrl = await within(
      startupMs,
      ready,
      `Chrome (${binary}) did not expose a DevTools page within ${startupMs / 1000}s.${said()}`,
    ).finally(() => {
      starting = false;
    });

    const ws = new WebSocket(socketUrl);
    await within(
      startupMs,
      new Promise((ok, fail) => {
        ws.onopen = ok;
        ws.onerror = () => fail(new Error(`Could not attach to Chrome at ${socketUrl}`));
      }),
      `Chrome's DevTools socket did not open within ${startupMs / 1000}s`,
    );

    let nextId = 0;
    const pending = new Map();
    const events = new Set();
    ws.onmessage = (message) => {
      const msg = JSON.parse(message.data);
      if (msg.id && pending.has(msg.id)) {
        const { ok, fail } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? fail(new Error(msg.error.message)) : ok(msg.result);
      } else if (msg.method) {
        events.add(msg.method);
      }
    };
    ws.onclose = () => {
      for (const { fail } of pending.values())
        fail(new Error(`Chrome closed the DevTools connection.${said()}`));
      pending.clear();
    };
    const send = (method, params = {}) => {
      const id = ++nextId;
      const reply = new Promise((ok, fail) => {
        pending.set(id, { ok, fail });
        ws.send(JSON.stringify({ id, method, params }));
      });
      return within(
        COMMAND_MS,
        reply,
        `Chrome did not answer ${method} within ${COMMAND_MS / 1000}s`,
      ).finally(() => pending.delete(id));
    };

    await send("Page.enable");
    await send("Runtime.enable");

    return handle(send, events, ws, removeProfile);
  } catch (error) {
    starting = false;
    await removeProfile();
    throw error;
  }
}

function handle(send, events, ws, removeProfile) {
  return {
    /**
     * Load `url` at a given viewport and evaluate `expression` in the page.
     *
     * @param {string} url
     * @param {object} opts
     * @param {number} opts.width    CSS pixels; set through Emulation, not the window
     * @param {number} [opts.height]
     * @param {string} opts.expression an expression whose value is returned
     * @param {boolean} [opts.dark]  emulate prefers-color-scheme: dark
     *
     * There is deliberately no `hover` option: setEmulatedMedia accepts the
     * feature and changes nothing, so `(hover: none)` is verified through the
     * CSSOM in page-audit.mjs instead.
     */
    async measure(url, { width, height = 900, expression, dark = false }) {
      await send("Emulation.setEmulatedMedia", {
        features: dark ? [{ name: "prefers-color-scheme", value: "dark" }] : [],
      });
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width < 700,
      });

      events.delete("Page.loadEventFired");
      await send("Page.navigate", { url });
      for (let i = 0; i < 60 && !events.has("Page.loadEventFired"); i++) await sleep(50);
      // Fonts and the deferred scripts settle a frame or two after load.
      await sleep(250);

      const { result, exceptionDetails } = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (exceptionDetails) throw new Error(`In-page error: ${exceptionDetails.text}`);
      return result.value;
    },

    async close() {
      try {
        ws.close();
      } catch {}
      // Wait for Chrome to exit: a lingering Chrome keeps the parent's event
      // loop alive (hanging the runner after the last assertion), and deleting
      // the profile while it still writes there fails with ENOTEMPTY.
      await removeProfile();
    },
  };
}

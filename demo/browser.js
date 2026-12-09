import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function startServer() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const rel = url.pathname === "/" ? "/demo/index.html" : decodeURIComponent(url.pathname);
      if (rel.includes("..")) {
        res.writeHead(400);
        res.end();
        return;
      }
      const body = await readFile(join(ROOT, rel));
      res.writeHead(200, { "content-type": TYPES[extname(rel)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForChrome(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
    } catch {
      // Chrome is still binding the port.
    }
    await delay(100);
  }
  throw new Error("Chrome hat nicht gestartet");
}

function cdpSocket(ws) {
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result || {});
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

/**
 * One headless Chrome and a static server for demo/index.html.
 * `fn` receives a page helper.
 */
export async function withBrowser(fn) {
  const server = await startServer();
  const profile = await mkdtemp(join(tmpdir(), "anwesenheit-chrome-"));
  const port = 9400 + Math.floor(Math.random() * 400);
  const chrome = spawn("/usr/local/bin/google-chrome", [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--force-color-profile=srgb",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdio: "ignore" });

  try {
    await waitForChrome(port);
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((res) => res.json());
    const page = targets.find((target) => target.type === "page");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    const send = cdpSocket(ws);
    await send("Page.enable");
    await send("Runtime.enable");

    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) {
        const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
        throw new Error(detail || "Runtime.evaluate failed");
      }
      return result.result?.value;
    };

    let metrics = { width: 390, height: 800, deviceScaleFactor: 2, mobile: true };
    const applyMetrics = async (next) => {
      metrics = { ...metrics, ...next };
      await send("Emulation.setDeviceMetricsOverride", metrics);
    };

    const open = async (theme, width) => {
      await applyMetrics({
        width,
        height: 900,
        deviceScaleFactor: 2,
        mobile: width < 700,
      });
      await send("Page.navigate", { url: `${server.url}/demo/index.html?theme=${theme}` });
      const deadline = Date.now() + 8000;
      let text = "";
      while (Date.now() < deadline) {
        text = await evaluate(`document.querySelector("anwesenheit-card")?.shadowRoot?.textContent || ""`);
        if (text.includes("Mira") && !text.includes("Laden")) break;
        await delay(40);
      }
      if (!text.includes("Mira")) throw new Error(`Karte hat nicht gerendert: ${text.slice(0, 200)}`);
      await delay(40);
    };

    const fit = async () => {
      const height = await evaluate(`Math.ceil(document.querySelector(".wrap").getBoundingClientRect().height + 8)`);
      await applyMetrics({ height: Math.max(height, 200) });
      await delay(80);
    };

    const screenshot = async (file) => {
      await fit();
      const shot = await send("Page.captureScreenshot", { format: "png" });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(file, Buffer.from(shot.data, "base64"));
    };

    await fn({ evaluate, open, screenshot, fit });
    try { ws.close(); } catch { /* socket already gone */ }
  } finally {
    try { chrome.kill("SIGKILL"); } catch { /* already exited */ }
    await delay(200);
    try { await server.close(); } catch { /* already closed */ }
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

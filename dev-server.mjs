// Serves ./public locally with the same headers Vercel will send (read from vercel.json).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./public", import.meta.url));
const config = JSON.parse(await readFile(new URL("./vercel.json", import.meta.url), "utf8"));
const headers = Object.fromEntries(config.headers[0].headers.map((h) => [h.key, h.value]));
const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".wav": "audio/wav",
};
const port = Number(process.env.PORT) || 3000;

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = normalize(join(root, path.endsWith("/") ? path + "index.html" : path));
    if (!file.startsWith(root + sep)) throw new Error("outside public");
    const body = await readFile(file);
    res.writeHead(200, { ...headers, "Cache-Control": "no-cache", "Content-Type": types[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404, headers).end("Not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`Open http://localhost:${port}`));

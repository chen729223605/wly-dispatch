import './prepare-ui.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const assets = { '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'],
  '/resource-names.mjs': ['resource-names.mjs', 'text/javascript'],
  '/app.mjs': ['app.mjs', 'text/javascript'], '/catalog.mjs': ['catalog.mjs', 'text/javascript'] };
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (request.method !== 'GET' || !Object.hasOwn(assets, pathname)) {
    response.writeHead(404).end();
    return;
  }
  const [file, mime] = assets[pathname];
  try {
    const content = await readFile(new URL(`../desktop/src-tauri/ui-dist/${file}`, import.meta.url));
    response.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': 'no-store' }).end(content);
  } catch { response.writeHead(500).end(); }
});
server.listen(Number(process.env.WLY_PREVIEW_PORT) || 4187, '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}/?preview`);
});

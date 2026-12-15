// 验证扩展产物能否被 Chrome 加载并注入 content script。
//
// 前提：需要 Chrome for Testing：
//   npx @puppeteer/browsers install chrome@stable --path .browsers
//
// 用法（CFT_PATH 必须指到可执行文件本身，不是 .app 目录）：
//   CFT_PATH="$PWD/.browsers/chrome/mac_arm-159.0.8154.59/chrome-mac-arm64/\
//   Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
//   node scripts/verify-inject.mjs
//
// 两个必须知道的平台事实（见 docs/research/local-verification-env.md）：
// 1. Chrome 137+ 的 --load-extension 已被忽略（正式版与 Chrome for Testing 都是），
//    必须用 CDP 的 Extensions.loadUnpacked。
// 2. 本机非 headless 下 page target 会 Inspector.targetCrashed，必须 --headless=new。

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const CHROME = process.env.CFT_PATH;
if (!CHROME) {
  console.error('缺少 CFT_PATH 环境变量（要指向 Chrome for Testing 可执行文件）');
  process.exit(2);
}
if (!existsSync(CHROME) || !statSync(CHROME).isFile()) {
  console.error(`CFT_PATH 不是一个文件：${CHROME}\n要指到 .app/Contents/MacOS/ 下的可执行文件，不是 .app 目录`);
  process.exit(2);
}
try {
  accessSync(CHROME, constants.X_OK);
} catch {
  console.error(`CFT_PATH 不可执行：${CHROME}`);
  process.exit(2);
}

const extPath = `${repoRoot}dist`;
if (!existsSync(`${extPath}/manifest.json`)) {
  console.error(`未找到 ${extPath}/manifest.json，请先 npm run build`);
  process.exit(2);
}

const DEVTOOLS_PORT = Number(process.env.CDP_PORT ?? 9911);
const HTTP_PORT = Number(process.env.FIXTURE_PORT ?? 8765);
const profile = `/tmp/lal-profile-${Date.now()}`;

const fixture = `<!doctype html><meta charset="utf-8"><title>LAL verify</title>
<h1>注入验证页</h1><p>content script 生效时 html 上会出现 data-lal-injected。</p>`;

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(fixture);
});
await new Promise((res, rej) => {
  server.once('error', err => rej(new Error(
    `fixture 服务无法监听 ${HTTP_PORT}：${err.code === 'EADDRINUSE' ? '端口被占用，用 FIXTURE_PORT 换一个' : err.message}`,
  )));
  server.listen(HTTP_PORT, '127.0.0.1', res);
}).catch(err => {
  console.error(err.message);
  process.exit(2);
});

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${DEVTOOLS_PORT}`,
  '--remote-allow-origins=*',
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  'about:blank',
], { stdio: 'ignore' });

const cleanup = () => {
  chrome.kill();
  server.close();
};

function connect(url) {
  const ws = new WebSocket(url);
  return new Promise((res, rej) => {
    ws.addEventListener('open', () => res(ws), { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
}

function client(ws) {
  let nextId = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else if (m.method) events.push(m.method);
  });
  const send = (method, params = {}, timeoutMs = 8000) => {
    const id = ++nextId;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      pending.set(id, m => { clearTimeout(timer); resolve(m); });
    });
  };
  return { send, events, ws };
}

let browserWs;
for (let i = 0; i < 60; i++) {
  try {
    const j = await (await fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json/version`)).json();
    browserWs = j.webSocketDebuggerUrl;
    break;
  } catch {}
  await sleep(250);
}
if (!browserWs) {
  console.error(`无法连上 Chrome 的调试端口 ${DEVTOOLS_PORT}（端口被占用，或 Chrome 未启动）`);
  cleanup();
  process.exit(1);
}

const browser = client(await connect(browserWs));

// Chrome 137+ 唯一可用的加载方式
let extensionId;
try {
  const res = await browser.send('Extensions.loadUnpacked', { path: extPath });
  extensionId = res.result?.id;
} catch (err) {
  console.error(`加载扩展失败：${err.message}`);
  cleanup();
  process.exit(1);
}
if (!extensionId) {
  console.error('加载扩展失败：未返回扩展 id');
  cleanup();
  process.exit(1);
}

const { result: created } = await browser.send('Target.createTarget', {
  url: 'about:blank',
});
const pageWs = (await (await fetch(
  `http://127.0.0.1:${DEVTOOLS_PORT}/json/list`,
)).json()).find(t => t.id === created.targetId)?.webSocketDebuggerUrl;

if (!pageWs) {
  console.error('未能连上验证页面');
  cleanup();
  process.exit(1);
}

const page = client(await connect(pageWs));
await page.send('Runtime.enable');

// 两个本机怪癖叠加，决定了这里必须 fire-and-forget + 轮询：
// - Target.createTarget 的 url 参数不会真正导航（停在 about:blank）
// - Page.navigate 在本机不回响应（会一直等到超时），但导航确实发生了
page.ws.send(JSON.stringify({
  id: 1,
  method: 'Page.navigate',
  params: { url: `http://127.0.0.1:${HTTP_PORT}/page.html` },
}));

const targetUrl = `http://127.0.0.1:${HTTP_PORT}/page.html`;
let navigated = false;
for (let i = 0; i < 40; i++) {
  await sleep(250);
  try {
    const res = await page.send('Runtime.evaluate', {
      expression: 'location.href',
      returnByValue: true,
    });
    if (res.result?.result?.value === targetUrl) { navigated = true; break; }
  } catch {}
}
if (!navigated) {
  console.error('注入结果: FAIL（页面未导航到验证地址）');
  cleanup();
  await sleep(300);
  process.exit(1);
}
await sleep(1200);

let injected = false;
try {
  const res = await page.send('Runtime.evaluate', {
    expression: 'document.documentElement.dataset.lalInjected === "1"',
    returnByValue: true,
  });
  injected = res.result?.result?.value === true;
} catch (err) {
  console.error(`注入结果: FAIL（${err.message}）`);
  cleanup();
  await sleep(300);
  process.exit(1);
}

if (page.events.includes('Inspector.targetCrashed')) {
  console.error('注入结果: FAIL（page target 崩溃——确认已加 --headless=new）');
} else {
  console.log(`扩展 id: ${extensionId}`);
  console.log('注入结果:', injected ? 'PASS' : 'FAIL');
}

cleanup();
await sleep(300);
process.exit(injected ? 0 : 1);

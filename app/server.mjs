// server.mjs — UX Lens ローカルサーバー。127.0.0.1 だけで待ち受ける(0.0.0.0 にはしない)。
// API: POST /api/analyze {url|sample} → {jobId} / GET /api/jobs/:id → 進捗と結果 / GET /files/:runId/:name → 画像
// HTML は、どの API でも返さない(返すのは評価の文章・数値・画像だけ)。
import http from 'http';
import { readFileSync, existsSync, statSync, readdirSync, rmSync } from 'fs';
import { randomUUID } from 'crypto';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { analyze } from './pipeline.mjs';
import { closeBrowser } from './scan.mjs';
import { validateUserUrl, UserError } from './security.mjs';
import { parseAiSettings, PROVIDERS } from './llm.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 5173);
const SAMPLES = { hinata: '日向ヘルスケア', greenleaf: 'グリーンリーフ電力', northern: 'ノーザンファンド' };
const MAX_BODY = 8192;
const MAX_QUEUE = 3;               // 同時に待てる解析の数
const RATE = { windowMs: 60_000, max: 6 }; // 1 分あたりの解析の開始回数(全体)
const KEEP_MS = 24 * 3600_000;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
};

const jobs = new Map(); // id -> { status, step, detail, result, error, at }
let running = false;
const queue = [];
const starts = [];

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { ...HEADERS, 'Content-Type': type });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
const fail = (res, code, message) => send(res, code, { error: message });

async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new UserError('リクエストが大きすぎます'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new UserError('リクエストの形式が正しくありません'); }
}

async function pump() {
  if (running) return;
  const next = queue.shift();
  if (!next) return;
  running = true;
  const job = jobs.get(next.id);
  job.status = 'running';
  try {
    const result = await analyze(next.url, { guard: next.guard, ai: next.ai, onProgress: (p) => { job.step = p.step; job.detail = p.detail ?? job.detail; } });
    job.result = next.label ? { ...result, url: next.label } : result; // サンプルはローカルのパスを見せない
    job.status = 'done';
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'analyze failed', job: next.id, error: e.message })); // 詳細はサーバー側だけ
    job.status = 'error'; job.error = e instanceof UserError ? e.message : '解析中に問題が起きました。別の URL でもう一度お試しください';
  } finally { next.ai = null; running = false; job.at = Date.now(); pump(); } // API キーはここで手放す
}

async function handleApi(req, res, url) {
  if (req.method === 'POST' && url.pathname === '/api/analyze') {
    const body = await readJson(req);
    const now = Date.now();
    while (starts.length && now - starts[0] > RATE.windowMs) starts.shift();
    if (starts.length >= RATE.max) return fail(res, 429, 'リクエストが多すぎます。少し待ってからお試しください');
    if (queue.length >= MAX_QUEUE) return fail(res, 429, '混み合っています。少し待ってからお試しください');
    const ai = parseAiSettings(body.ai); // 不正なら 400。キーは、このキューの項目の中だけに持つ(jobs・応答・ログには入れない)
    let target, guard = true, label = null;
    if (typeof body.sample === 'string') {
      if (!Object.hasOwn(SAMPLES, body.sample)) throw new UserError('サンプルが見つかりません');
      target = pathToFileURL(path.join(ROOT, 'samples', `${body.sample}.html`)).href; guard = false; label = `サンプル: ${SAMPLES[body.sample]}`; // 許可リストのローカルファイルだけ
    } else target = (await validateUserUrl(body.url)).href;
    starts.push(now);
    const id = randomUUID();
    jobs.set(id, { status: 'queued', step: 'queued', detail: '順番を待っています', at: now });
    queue.push({ id, url: target, guard, label, ai });
    pump();
    return send(res, 202, { jobId: id });
  }
  const m = /^\/api\/jobs\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (req.method === 'GET' && m) {
    const j = jobs.get(m[1]);
    if (!j) return fail(res, 404, '見つかりません');
    return send(res, 200, { status: j.status, step: j.step, detail: j.detail, error: j.error, result: j.status === 'done' ? j.result : undefined, queue: queue.findIndex((q) => q.id === m[1]) + 1 });
  }
  if (req.method === 'GET' && url.pathname === '/api/samples') return send(res, 200, SAMPLES);
  if (req.method === 'GET' && url.pathname === '/api/providers') return send(res, 200, Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.label])));
  return fail(res, 404, '見つかりません');
}

function serveFile(res, file, root) {
  const resolved = path.resolve(file);
  if (!resolved.startsWith(root + path.sep) || !existsSync(resolved) || !statSync(resolved).isFile()) return fail(res, 404, '見つかりません');
  const type = TYPES[path.extname(resolved)];
  if (!type) return fail(res, 404, '見つかりません');
  send(res, 200, readFileSync(resolved), type);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}`);
    if (req.headers.host && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host)) return fail(res, 403, '許可されていません'); // DNS rebinding 対策
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'POST' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) return fail(res, 415, 'JSON で送ってください');
      return await handleApi(req, res, url);
    }
    if (req.method !== 'GET') return fail(res, 405, '許可されていません');
    const f = /^\/files\/([0-9a-f-]{36})\/([\w-]+\.png)$/.exec(url.pathname);
    if (f) return serveFile(res, path.join(DATA, f[1], f[2]), DATA);
    return serveFile(res, path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname.slice(1)), PUBLIC);
  } catch (e) {
    if (e instanceof UserError) return fail(res, 400, e.message);
    console.error(JSON.stringify({ level: 'error', msg: 'request failed', error: e.message }));
    fail(res, 500, 'サーバーでエラーが起きました');
  }
});

// 古い結果を消す
function cleanup() {
  const now = Date.now();
  for (const [id, j] of jobs) if (j.at && now - j.at > KEEP_MS && j.status !== 'running') jobs.delete(id);
  if (existsSync(DATA)) for (const d of readdirSync(DATA)) { const p = path.join(DATA, d); try { if (now - statSync(p).mtimeMs > KEEP_MS) rmSync(p, { recursive: true, force: true }); } catch {} }
}
cleanup(); setInterval(cleanup, 3600_000).unref();

server.listen(PORT, HOST, () => console.log(`UX Lens: http://${HOST}:${PORT}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { server.close(); await closeBrowser(); process.exit(0); });

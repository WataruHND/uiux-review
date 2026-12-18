// demo/record.mjs — 動いているアプリ(127.0.0.1:5173)を実際に操作して録画し、テロップ付きの mp4 にする。
// 映像は実機の録画。作り込んだ画面は使わない。テロップとマウスの目印だけを、録画用に上から重ねる。
// 使い方: サーバーを起動した状態で  node demo/record.mjs
import { chromium } from 'playwright';
import { execFileSync } from 'child_process';
import { mkdirSync, renameSync, rmSync, readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out');
const TMP = path.join(HERE, 'tmp');
const BASE = 'http://127.0.0.1:5173/';
const W = 1280, H = 720;
const ffmpeg = createRequire(path.join(HERE, '..', '..', 'demo-video', 'package.json'))('ffmpeg-static');

rmSync(TMP, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true }); mkdirSync(TMP, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: W, height: H }, locale: 'ja-JP', recordVideo: { dir: TMP, size: { width: W, height: H } } });
// 録画用の重ね表示(テロップ・マウスの目印)。アプリのコードには手を入れない
await ctx.addInitScript(() => {
  addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent = `#__cap{position:fixed;left:0;right:0;bottom:0;z-index:99999;background:rgba(20,24,30,.92);color:#fff;padding:14px 28px 16px;font:600 20px/1.5 -apple-system,"Hiragino Sans",sans-serif;transition:opacity .25s}
#__cap small{display:block;font:400 14px/1.5 -apple-system,"Hiragino Sans",sans-serif;color:#c9d1d9;margin-top:2px}
#__cur{position:fixed;z-index:99998;width:22px;height:22px;margin:-4px 0 0 -4px;border-radius:50%;background:rgba(255,196,0,.55);border:2px solid #ffb300;pointer-events:none;transition:transform .08s}
#__cur.down{transform:scale(.6)}`;
    document.head.append(st);
    const cap = document.createElement('div'); cap.id = '__cap'; cap.style.opacity = '0'; document.body.append(cap);
    const cur = document.createElement('div'); cur.id = '__cur'; cur.style.left = '-50px'; document.body.append(cur);
    addEventListener('mousemove', (e) => { cur.style.left = e.clientX + 'px'; cur.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => cur.classList.add('down'), true);
    addEventListener('mouseup', () => cur.classList.remove('down'), true);
  });
});
const page = await ctx.newPage();
page.setDefaultTimeout(15000);
const wait = (ms) => page.waitForTimeout(ms);
const caption = (title, sub = '') => page.evaluate(([t, s]) => { const c = document.getElementById('__cap'); c.replaceChildren(); c.append(document.createTextNode(t)); if (s) { const m = document.createElement('small'); m.textContent = s; c.append(m); } c.style.opacity = '1'; }, [title, sub]);
const hideCaption = () => page.evaluate(() => { document.getElementById('__cap').style.opacity = '0'; });
const move = async (loc) => { const b = await loc.boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 22 }); await wait(250); };
const click = async (loc) => { await loc.scrollIntoViewIfNeeded(); await move(loc); await page.mouse.down(); await wait(90); await page.mouse.up(); };
const scrollTo = async (sel, block = 'start', offset = 0) => { await page.evaluate(([s, b, o]) => { const e = document.querySelector(s); const y = e.getBoundingClientRect().top + scrollY - o; scrollTo({ top: y, behavior: 'smooth' }); }, [sel, block, offset]); await wait(1300); };

// ── 1. 入力画面 ──
await page.goto(BASE); await page.waitForLoadState('load'); await wait(400);
await caption('UX Lens — URL を入れると、UI/UX を評価し、直した後の姿を見せます', 'HTML は表示しません。見るのは文章・数値・画像だけです');
await wait(4200);

// ── 2. サンプルを実行 ──
await caption('今回は、サンプルの「日向ヘルスケア」(架空のオンライン診療サイト)で試します', '自分の URL を入れる場合は、公開されているサイトだけ解析できます');
await wait(2600);
await click(page.getByRole('button', { name: '日向ヘルスケア' }));
await caption('実際のページを Chromium で開き、構造・色・大きさを読み取っています', '読む → 評価する → 案を作る → 画面に当てはめる(実際の待ち時間です)');
await page.getByRole('button', { name: 'すべて試す' }).waitFor({ timeout: 120000 });
await wait(900);

// ── 3. 改善プレビュー ──
await scrollTo('.preview-result', 'start', 28);
await caption('画面のそばの番号から、直し方を確認できます');
await wait(2200);
const pin = page.locator('.canvas-pin:visible').first();
if (await pin.count()) {
  await click(pin);
  const single = page.getByRole('checkbox', { name: '試す', exact: true });
  if (await single.isVisible()) {
    await caption('「試す」で、その箇所だけ切り替わります');
    await click(single);
    await wait(2600);
  }
  await page.keyboard.press('Escape');
}
await caption('「すべて試す」で、表示中の案を一括適用します');
await click(page.getByRole('button', { name: 'すべて試す' }));
await wait(3200);
await click(page.getByRole('button', { name: 'すべて元に戻す' }));
await wait(2000);

// ── 4. スマホと左右比較 ──
const mobile = page.getByRole('button', { name: 'スマホ', exact: true });
if (await mobile.isVisible()) await click(mobile);
await click(page.getByRole('button', { name: '左右で比較' }));
await caption('現状と改善後を左右に並べて、変化を確かめます');
await wait(4200);

// ── 7. 限界 ──
await scrollTo('.limits', 'start', 260);
await caption('この結果の限界', '案は固定のルールで自動生成(LLM 未使用)/ 文言は変えない / 案の効果(申し込みが増えるか)は予測していない');
await wait(6500);
await hideCaption(); await wait(500);

const video = page.video();
await ctx.close();
const webm = await video.path();
const mp4 = path.join(OUT, 'ux-lens-demo.mp4');
execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23', '-preset', 'medium', '-movflags', '+faststart', '-an', mp4], { stdio: 'pipe' });
rmSync(TMP, { recursive: true, force: true });
await browser.close();
console.log('出力:', mp4);

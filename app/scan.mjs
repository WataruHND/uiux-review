// scan.mjs — 公開 URL(またはローカルのサンプル)を開いて「読む」。PC 幅が主役、スマホ幅は任意(失敗しても PC の結果は返す)。
// 返すもの: 各幅の { digest(a11y ツリー要約), elements, measure, screenshot, page }
import { chromium } from 'playwright';
import { perceive } from './perceive.mjs';
import { measure } from './measure.mjs';
import { guardContext, UserError } from './security.mjs';

export const VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};
const NAV_TIMEOUT = 25000;
const MAX_PAGE_HEIGHT = 12000; // 全面撮影の上限(巨大ページでの暴走防止)

let browserPromise;
export function getBrowser() {
  browserPromise ??= chromium.launch({ args: ['--disable-dev-shm-usage'] });
  return browserPromise;
}
export async function closeBrowser() { if (browserPromise) { const b = await browserPromise; browserPromise = undefined; await b.close(); } }

// 読み込み後、遅延表示の画像などが出るまで少し待つ
export async function settle(page) {
  await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForTimeout(400);
}

/** 新しい隔離コンテキストでページを開く。guard=true なら内部宛ての通信を遮断する */
export async function openPage(url, size, { guard = true } = {}) {
  const browser = await getBrowser();
  const ctx = await browser.newContext({
    viewport: VIEWPORTS[size], locale: 'ja-JP', acceptDownloads: false, serviceWorkers: 'block', permissions: [],
    ...(size === 'mobile' ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  if (guard) await guardContext(ctx);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT }).catch((e) => {
    throw new UserError(/ERR_NAME_NOT_RESOLVED/.test(e.message) ? 'ホストが見つかりませんでした' : /timeout/i.test(e.message) ? '読み込みがタイムアウトしました' : 'サイトを開けませんでした');
  });
  if (resp && resp.status() >= 400) throw new UserError(`サイトがエラー(HTTP ${resp.status()})を返しました`);
  await settle(page);
  return { ctx, page };
}

async function scanOne(url, size, opts) {
  const { ctx, page } = await openPage(url, size, opts);
  try {
    // 遅延読み込みの画像を出すため、いったん最後までスクロールして戻す
    await page.evaluate(async () => { for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 8000); y += 700) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); });
    await page.waitForTimeout(300);
    const p = await perceive(page);
    const m = await measure(page);
    const finalUrl = page.url();
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    const shot = await page.screenshot({ fullPage: true, type: 'png', ...(height > MAX_PAGE_HEIGHT ? { fullPage: false, clip: { x: 0, y: 0, width: VIEWPORTS[size].width, height: MAX_PAGE_HEIGHT } } : {}) });
    return { size, url: finalUrl, ...p, measure: m, screenshot: shot, truncated: height > MAX_PAGE_HEIGHT };
  } finally { await ctx.close(); }
}

/** 主役は PC。スマホは試して、失敗したら null を返す */
export async function scan(url, opts = {}) {
  const desktop = await scanOne(url, 'desktop', opts);
  const mobile = opts.mobile === false ? null : await scanOne(url, 'mobile', opts).catch(() => null);
  return { desktop, mobile };
}

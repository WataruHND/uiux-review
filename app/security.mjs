// security.mjs — ユーザーが入力した URL を安全に扱う(SSRF 対策)
// 方針: http/https のみ。localhost・プライベート IP・リンクローカル・メタデータ IP は拒否。
// DNS を引いた結果の IP も検査し、ブラウザが出す全リクエスト(リダイレクト・サブリソース)にも同じ検査をかける。
import { lookup } from 'dns/promises';
import net from 'net';

export class UserError extends Error {}

const MAX_URL_LEN = 2048;

function isPrivateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateV4(ip);
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    // IPv4 射影(::ffff:a.b.c.d)。URL 正規化後は 16 進形(::ffff:7f00:1)になるので両方扱う
    const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l);
    if (dotted) return isPrivateV4(dotted[1]);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(l);
    if (hex) { const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16); return isPrivateV4([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')); }
    if (l.startsWith('::ffff:') || l.startsWith('64:ff9b:') || l.startsWith('2002:')) return true; // 他の変換形式は拒否
    return l === '::' || l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb');
  }
  return true; // 判定できないものは拒否
}

// 文字列として検査(同期)。通ったら URL を返す。
export function parseUserUrl(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > MAX_URL_LEN) throw new UserError('URL を入力してください');
  let s = input.trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s; // スキーム省略は https 扱い
  let u;
  try { u = new URL(s); } catch { throw new UserError('URL の形式が正しくありません'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UserError('http と https の URL だけ解析できます');
  if (u.username || u.password) throw new UserError('ユーザー名やパスワードを含む URL は使えません');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new UserError('このアドレスは解析できません');
  if (net.isIP(host) && isPrivateIp(host)) throw new UserError('このアドレスは解析できません');
  return u;
}

// DNS を引いて、全ての A/AAAA がパブリックか確認(非同期)
export async function assertPublicHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) { if (isPrivateIp(host)) throw new UserError('このアドレスは解析できません'); return; }
  let addrs;
  try { addrs = await lookup(host, { all: true }); } catch { throw new UserError('サイトに接続できませんでした(ホスト名を確認してください)'); }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new UserError('このアドレスは解析できません');
}

export async function validateUserUrl(input) {
  const u = parseUserUrl(input);
  await assertPublicHost(u.hostname);
  return u;
}

// Playwright の context に付けるガード。ページが出す全リクエストを検査し、内部宛てなら遮断する。
// (data:/blob:/about: はネットワークに出ないので許可)
export async function guardContext(ctx) {
  const cache = new Map();
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (/^(data|blob|about):/i.test(url)) return route.continue();
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return route.abort('blockedbyclient');
      let ok = cache.get(u.hostname);
      if (ok === undefined) {
        ok = await assertPublicHost(u.hostname).then(() => true, () => false);
        cache.set(u.hostname, ok);
      }
      return ok ? route.continue() : route.abort('blockedbyclient');
    } catch { return route.abort('blockedbyclient'); }
  });
}

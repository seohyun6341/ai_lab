/**
 * E-번에 타자 · TAGO 중계 서버 (Cloudflare Worker)
 *
 * 앱(index.html)은 공공데이터포털 인증키를 직접 갖고 있지 않아요.
 * 앱이 이 서버로   /tago/서비스명/기능명?조건   을 부르면,
 * 이 서버가 비밀 설정 TAGO_KEY 를 붙여서 국토교통부 TAGO API를 대신 불러 줘요.
 *
 * 필요한 비밀 설정(Secret):  TAGO_KEY = 공공데이터포털 일반 인증키
 */

// 앱이 부를 수 있는 TAGO 서비스만 허용해요.
const ALLOWED_SERVICES = new Set([
  'BusSttnInfoInqireService',   // 버스정류소정보 (내 위치 근처 정류장)
  'ArvlInfoInqireService',      // 버스도착정보 (정류장 실시간 도착)
  'BusLcInfoInqireService',     // 버스위치정보 (노선별 버스 위치)
  'BusRouteInfoInqireService',  // (TAGO) 버스노선정보 (첫차·막차·배차간격)
  'BusRoute',                   // 국토교통부_버스노선 (노선·정류장·운행시간)
  'TrainInfoService',           // 열차정보
  'SuburbsBusInfoService',      // 시외버스정보
  'ExpBusInfoService',          // 고속버스정보
]);

// 이 주소에서 연 앱만 이 서버를 쓸 수 있어요. 새 주소를 쓰면 여기에 추가하세요.
const ALLOWED_ORIGINS = [
  'https://seohyun6341.github.io',
  'https://boyeon0.github.io',
];

const CACHE_SECONDS = 20; // 같은 조회는 20초 동안 다시 부르지 않아요(호출 횟수 절약).

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return json({ error: 'GET만 쓸 수 있어요' }, 405, cors);

    const url = new URL(request.url);
    if (url.pathname === '/' ) return json({ ok: true, service: 'E-번에 타자 TAGO 중계 서버' }, 200, cors);

    const m = url.pathname.match(/^\/tago\/([A-Za-z]+)\/([A-Za-z]+)$/);
    if (!m || !ALLOWED_SERVICES.has(m[1])) return json({ error: '허용되지 않은 주소예요' }, 404, cors);
    if (!env.TAGO_KEY) return json({ error: '중계 서버에 TAGO_KEY 비밀 설정이 없어요' }, 500, cors);

    // 앱이 보낸 조건을 그대로 옮기되, 인증키는 앱에서 받지 않아요.
    const upstream = new URL(`https://apis.data.go.kr/1613000/${m[1]}/${m[2]}`);
    for (const [k, v] of url.searchParams) {
      if (!/^servicekey$/i.test(k) && !/^_type$/i.test(k)) upstream.searchParams.set(k, v);
    }
    upstream.searchParams.set('_type', 'json');

    // 캐시 키에는 인증키가 들어가지 않게 해요.
    const cache = caches.default;
    const cacheKey = new Request(upstream.toString(), { method: 'GET' });
    let res = await cache.match(cacheKey);
    if (!res) {
      const target = upstream.toString() + '&serviceKey=' + encodeURIComponent(env.TAGO_KEY);
      let body, status;
      try {
        const r = await fetch(target, { headers: { Accept: 'application/json' } });
        body = await r.text();
        status = r.status;
      } catch (e) {
        return json(tagoError('99', 'TAGO 서버에 연결하지 못했어요'), 502, cors);
      }
      // 인증키 오류 등은 JSON이 아니라 XML로 올 때가 있어서 JSON으로 바꿔 줘요.
      if (!body.trim().startsWith('{')) {
        const code = pick(body, 'returnReasonCode') || pick(body, 'resultCode') || '99';
        const msg = pick(body, 'returnAuthMsg') || pick(body, 'resultMsg') || 'TAGO 응답을 읽지 못했어요';
        return json(tagoError(code, msg), 200, cors);
      }
      res = new Response(body, {
        status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${CACHE_SECONDS}` },
      });
      if (status === 200) ctx.waitUntil(cache.put(cacheKey, res.clone()));
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};

function pick(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m ? m[1].trim() : '';
}
function tagoError(code, msg) {
  return { response: { header: { resultCode: String(code), resultMsg: msg } } };
}
function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
}

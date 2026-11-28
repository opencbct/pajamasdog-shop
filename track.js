// 11-28 형님: "how many people come, and from where" — our own tiny visit counter (no Google Analytics, no cookies, no IP).
// Sends one line per page view to our checkout server, which writes it to the log for the weekly report.
// Where a visitor came from: ?src=ig|fb|th|x|pin|yt|tt|mail|seo on our links, else the referring site's name.
(function () {
  var API = 'https://6l5lt5zx2k7jra6ynbmmd32usm0nhbay.lambda-url.us-east-1.on.aws/hit';
  if (/[?&]notrack\b/.test(location.search) || /^(localhost|127\.)/.test(location.hostname)) return;
  var ls = function (k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } };
  var ss = function (k, v) { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch (e) { return null; } };
  var q = new URLSearchParams(location.search);
  var ref = ''; try { var h = new URL(document.referrer).hostname; if (h && h !== location.hostname) ref = h.replace(/^www\./, ''); } catch (e) {}
  var src = (q.get('src') || q.get('utm_source') || '').toLowerCase().slice(0, 20);
  if (!src && ref) src = /google\./.test(ref) ? 'google' : /instagram/.test(ref) ? 'ig' : /facebook|fb\.com/.test(ref) ? 'fb' :
    /pinterest/.test(ref) ? 'pin' : /youtube|youtu\.be/.test(ref) ? 'yt' : /tiktok/.test(ref) ? 'tt' : /threads/.test(ref) ? 'th' :
    /(^|\.)(x|t)\.(com|co)$|twitter/.test(ref) ? 'x' : /bing\./.test(ref) ? 'bing' : 'ref:' + ref.slice(0, 40);
  if (src) ss('pd:src', src); else src = ss('pd:src') || 'direct';     // keep the source for the whole visit
  var vid = ls('pd:vid'); if (!vid) { vid = Math.random().toString(36).slice(2, 10); ls('pd:vid', vid); }
  function send(ev, extra) {
    var d = { e: ev, p: location.pathname.slice(0, 60), s: src, v: vid, w: innerWidth < 768 ? 'm' : 'd' };
    var id = q.get('id') || (location.pathname.match(/\/p\/([\w-]+)\.html/) || [])[1]; if (id) d.id = id.slice(0, 30);
    for (var k in (extra || {})) d[k] = String(extra[k]).slice(0, 60);
    var body = JSON.stringify(d);
    try { if (navigator.sendBeacon && navigator.sendBeacon(API, new Blob([body], { type: 'text/plain' }))) return; } catch (e) {}
    try { fetch(API, { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }); } catch (e) {}
  }
  window.pdTrack = send;
  send('view');
})();

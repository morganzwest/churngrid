/* Sign-in security, really calculated: authenticator codes (RFC 6238), recovery codes, hashed keys and tokens.
   Every secret is made up in this browser. Only hashes are kept, as in the product. */
'use strict';
const SEC = (() => {
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', rnd = n => crypto.getRandomValues(new Uint8Array(n));
  const b32 = b => { let s = '', v = 0, k = 0; for (const x of b) { v = (v << 8) | x; k += 8; while (k >= 5) { s += B32[(v >>> (k - 5)) & 31]; k -= 5; } } if (k) s += B32[(v << (5 - k)) & 31]; return s; };
  const un32 = s => { const o = []; let v = 0, k = 0; for (const c of s) { v = (v << 5) | B32.indexOf(c); k += 5; if (k >= 8) { o.push((v >>> (k - 8)) & 255); k -= 8; } } return Uint8Array.from(o); };
  function sha1(m) { const l = m.length, N = ((l + 8) >> 6) + 1, w = new Uint32Array(N * 16); for (let i = 0; i < l; i++) w[i >> 2] |= m[i] << (24 - (i % 4) * 8); w[l >> 2] |= 0x80 << (24 - (l % 4) * 8); w[N * 16 - 1] = l * 8; const H = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], rl = (x, n) => (x << n) | (x >>> (32 - n)), W = new Int32Array(80); for (let i = 0; i < N; i++) { for (let t = 0; t < 80; t++) W[t] = t < 16 ? w[i * 16 + t] : rl(W[t - 3] ^ W[t - 8] ^ W[t - 14] ^ W[t - 16], 1); let [a, b, c, d, e] = H; for (let t = 0; t < 80; t++) { const f = t < 20 ? (b & c) | (~b & d) : t < 40 ? b ^ c ^ d : t < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d, k = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6][Math.floor(t / 20)], x = rl(a, 5) + f + e + k + W[t] | 0; e = d; d = c; c = rl(b, 30); b = a; a = x; } [a, b, c, d, e].forEach((v, j) => H[j] = H[j] + v | 0); } const o = new Uint8Array(20); H.forEach((v, i) => { o[i * 4] = v >>> 24; o[i * 4 + 1] = v >>> 16; o[i * 4 + 2] = v >>> 8; o[i * 4 + 3] = v; }); return o; }
  const cat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
  const hmac = (k, m) => { const p = new Uint8Array(64); p.set(k.length > 64 ? sha1(k) : k); return sha1(cat(p.map(x => x ^ 0x5c), sha1(cat(p.map(x => x ^ 0x36), m)))); };
  function totp(secret, at = Date.now()) { let c = Math.floor(at / 30000); const m = new Uint8Array(8); for (let i = 7; i >= 0; i--) { m[i] = c & 255; c = Math.floor(c / 256); } const h = hmac(un32(secret), m), o = h[19] & 15; return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0'); }
  return {
    totp, secret: () => b32(rnd(20)), check: (s, code, used) => { for (const d of [0, -1, 1]) { const at = Date.now() + d * 30000, step = Math.floor(at / 30000); if (totp(s, at) === code) return step === used ? 'used' : step; } return null; },
    uri: (s, email) => `otpauth://totp/ChurnGrid%20prototype:${encodeURIComponent(email)}?secret=${s}&issuer=ChurnGrid%20prototype&algorithm=SHA1&digits=6&period=30`,
    codes: () => Array.from({ length: 8 }, () => b32(rnd(7)).slice(0, 10).toLowerCase().replace(/(.{5})/, '$1-')),
    token: prefix => prefix + '_demo_' + b32(rnd(24)).toLowerCase(), hash: s => E.sha256(s),
    qr(text) { if (typeof qrcode === 'undefined') return null; const q = qrcode(0, 'M'); q.addData(text); q.make(); const n = q.getModuleCount(); let d = ''; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`; return `<svg viewBox="0 0 ${n + 8} ${n + 8}" role="img" aria-label="QR code for your authenticator app" style="width:190px;background:#fff;border-radius:10px;display:block"><path d="${d}" fill="#000"/></svg>`; }
  };
})();

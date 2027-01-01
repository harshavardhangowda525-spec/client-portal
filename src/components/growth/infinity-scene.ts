/**
 * The turning metal infinity loop on the referral offer: one tube mesh, a small procedural metal shader and a spark field,
 * in plain WebGL (no library). `tier()` picks the metal; the loop spins and recolours when it changes. It stops drawing
 * when off screen, and holds a still picture with reduced motion. Returns null when WebGL isn't available.
 */
type V3 = [number, number, number];
type Prog = { p: WebGLProgram; u: Map<string, WebGLUniformLocation | null> };

export function mountInfinity(el: HTMLCanvasElement, tier: () => number): { refresh: () => void; dispose: () => void } | null {
  const ctx = el.getContext("webgl", { antialias: true, alpha: true, premultipliedAlpha: true });
  if (!ctx) return null;
  const gl = ctx;
  const sh = (k: number, s: string) => { const x = gl.createShader(k)!; gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(x)); return x; };
  const pr = (v: string, f: string): Prog => { const p = gl.createProgram()!; gl.attachShader(p, sh(gl.VERTEX_SHADER, v)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, f)); gl.linkProgram(p); return { p, u: new Map() }; };
  const H = 'precision highp float; uniform float T, asp, yaw, pit, K, zo; uniform vec2 off; mat3 R() { float a = cos(yaw), b = sin(yaw), c = cos(pit), d = sin(pit); return mat3(1.,0.,0., 0.,c,d, 0.,-d,c) * mat3(a,0.,-b, 0.,1.,0., b,0.,a); } vec4 P(vec3 w) { float z = 7.2 - w.z; return vec4((w.x * zo) / asp + off.x * z, w.y * zo + off.y * z, z * .2 - 1., z); }\n';
  const M = pr(H + 'attribute vec3 a, n, g; attribute vec2 uv; uniform float flip; varying vec3 N, W, D; varying vec2 U; void main() { mat3 r = R(); vec3 w = r * a; N = r * n; D = r * g; if (flip > .5) { w.y = -3.15 - w.y; N.y = -N.y; D.y = -D.y; } W = w; U = uv; gl_Position = P(w); }',
  'precision highp float; varying vec3 N, W, D; varying vec2 U; uniform float T, K, flip, lv; uniform vec3 c1, c2;' +
  'float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); } float ns(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1., 0.)), f.x), mix(h(i + vec2(0., 1.)), h(i + 1.), f.x), f.y); }' +
  'float box(vec3 r, vec3 d, float a, float b) { return smoothstep(a, b, dot(r, normalize(d))); }' +
  'vec3 env(vec3 r) { vec3 c = mix(vec3(.012, .02, .06), c1 * .34, smoothstep(-.7, .9, r.y)); c += vec3(1.) * 1.5 * box(r, vec3(-.5, 1., .5), .86, .93); c += c2 * 1.5 * box(r, vec3(1., .25, .35), .72, .95); c += c1 * 1.3 * box(r, vec3(-1., -.1, .4), .76, .97); c += vec3(.8, .9, 1.) * smoothstep(.06, .0, abs(r.y - .18)) * .55; c += c2 * .5 * box(r, vec3(.1, -1., .3), .6, 1.); return c; }' +
  'void main() { vec3 n = normalize(N), v = normalize(vec3(0., 0., 7.2) - W), d = normalize(D); float br = ns(vec2(U.x * 60., U.y * 260.)) - .5; n = normalize(n + cross(d, n) * br * .16); float f = pow(1. - max(dot(n, v), 0.), 3.); vec3 r = reflect(-v, n); vec3 col = env(r) * mix(c1 + .22, vec3(1.), .35 + .65 * f); vec3 ir = .5 + .5 * cos(6.283 * (vec3(0., .33, .67) + dot(n, v) * 1.3 + U.x * 2.)); col += ir * (.05 + .22 * f) * lv; col += mix(c1, c2, .5 + .5 * sin(U.x * 12.566)) * (.10 + .55 * f);' +
  'float s = fract(U.x * 2. - T * .16); float run = (pow(s, 12.) + .12 * pow(s, 3.)) * smoothstep(1., .93, s); float core = smoothstep(.05, .0, abs(fract(U.y + .25) - .5)); col += (vec3(.75, .88, 1.) * 1.7 * run + c2 * .35) * core; col += K * (c2 * .9 + .25) * (.3 + f); col *= 1. + (h(gl_FragCoord.xy + T) - .5) * .07; col = col / (1. + col * .42); float al = flip > .5 ? .2 * smoothstep(-3.1, -1.55, W.y) : 1.; gl_FragColor = vec4(col * al, al); }');
  const Q = pr(H + 'attribute vec4 s; uniform float px, lv; varying float A; varying float B; void main() { float t = s.x * 6.2832 + T * (.05 + s.y * .09); float q = 1. + sin(t) * sin(t); vec3 p = vec3(2.55 * cos(t) / q, 2.1 * sin(t) * cos(t) / q * 1.25, .42 * sin(t)); float a = s.z * 6.2832 + T * (.3 + s.y); float d = .46 + s.w * s.w * 1.5 + K * 1.5 * s.w; p += vec3(cos(a), sin(a), sin(a * 1.3)) * d; vec4 o = P(R() * p); gl_Position = o; A = step(s.y, .35 + lv * .22) * (.35 + .65 * sin(T * (1. + s.y * 2.) + s.z * 30.) * .5 + .3) / (1. + d * .7); B = s.z; gl_PointSize = px * (1.4 + s.w * 3.4) * (7. / o.w); }',
  'precision highp float; varying float A, B; uniform vec3 c1, c2; void main() { float d = length(gl_PointCoord - .5) * 2.; float g = max(0., 1. - d); g = g * g * g + smoothstep(.3, .0, d) * .8; gl_FragColor = vec4(mix(c1, c2, B) + .25, 0.) * g * A; }');
  const V: number[] = [], I: number[] = [], NS = 420, NR = 36, c3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], nz = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
  const pt = (t: number): V3 => { const q = 1 + Math.sin(t) ** 2; return [2.55 * Math.cos(t) / q, 2.625 * Math.sin(t) * Math.cos(t) / q, .42 * Math.sin(t)]; };
  for (let i = 0; i <= NS; i++) { const t = i / NS * Math.PI * 2, p = pt(t), a = pt(t - .002), b = pt(t + .002), g = nz([b[0] - a[0], b[1] - a[1], b[2] - a[2]]), n = nz(c3([0, 0, 1], g)), m = c3(g, n);
  for (let j = 0; j <= NR; j++) { const u = j / NR * Math.PI * 2, cu = Math.cos(u), su = Math.sin(u), A = .36, B = .2, e = .72, cx = Math.sign(cu) * Math.abs(cu) ** e * A, cy = Math.sign(su) * Math.abs(su) ** e * B, k = nz([cu * B, su * A, 0]);
  V.push(p[0] + n[0] * cx + m[0] * cy, p[1] + n[1] * cx + m[1] * cy, p[2] + n[2] * cx + m[2] * cy, n[0] * k[0] + m[0] * k[1], n[1] * k[0] + m[1] * k[1], n[2] * k[0] + m[2] * k[1], g[0], g[1], g[2], i / NS, j / NR);
  if (i < NS && j < NR) { const o = i * (NR + 1) + j; I.push(o, o + NR + 1, o + 1, o + 1, o + NR + 1, o + NR + 2); } } }
  const buf = (k: number, d: BufferSource) => { const b = gl.createBuffer()!; gl.bindBuffer(k, b); gl.bufferData(k, d, gl.STATIC_DRAW); return b; };
  const vb = buf(gl.ARRAY_BUFFER, new Float32Array(V)), NP = 520, S = new Float32Array(NP * 4); let sd = 7; for (let i = 0; i < S.length; i++) { sd = (sd * 16807) % 2147483647; S[i] = sd / 2147483647; } const sb = buf(gl.ARRAY_BUFFER, S); buf(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(I));
  const C: [V3, V3][] = [[[.42, .58, .78], [.62, .78, 1]], [[.10, .36, 1], [.25, .74, 1]], [[.24, .30, 1], [.66, .38, 1]], [[.80, .84, 1], [.98, .62, .92]]];
  const cur = { c: [...C[2][0], ...C[2][1]], lv: 2 }; let mx = 0, my = 0, yx = 0, yy = 0, last = 0, clock = 3, vis = true, kick = 0, still = false, raf = 0, prevTier = tier();
  const pm = (e: PointerEvent) => { mx = e.clientX / innerWidth - .5; my = e.clientY / innerHeight - .5; }; addEventListener('pointermove', pm, { passive: true });
  const size = () => { const r = Math.min(devicePixelRatio || 1, innerWidth < 700 ? 1.75 : 2); el.width = Math.max(2, Math.round(el.clientWidth * r)); el.height = Math.max(2, Math.round(el.clientHeight * r)); if (still) frame(0); };
  const use = (p: Prog, o: Record<string, number | number[]>) => {
      gl.useProgram(p.p);
      for (const [k, v] of Object.entries(o)) {
        if (!p.u.has(k)) p.u.set(k, gl.getUniformLocation(p.p, k));
        const l = p.u.get(k)!; if (!l) continue;
        if (typeof v === "number") gl.uniform1f(l, v); else if (v.length === 2) gl.uniform2fv(l, v); else gl.uniform3fv(l, v);
      }
    };
  const at = (p: Prog, n: string, k: number, st: number, of: number) => { const l = gl.getAttribLocation(p.p, n); if (l < 0) return; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, k, gl.FLOAT, false, st, of); };
  const frame = (now: number) => { const dt = Math.min(.05, (now - last) / 1000 || 0); last = now; const st = still, k = st ? 1 : 1 - Math.exp(-dt * 4), g = tier(); if (g !== prevTier) { prevTier = g; kick = 1; } const tc = [...C[g][0], ...C[g][1]]; cur.c = cur.c.map((v, i) => v + (tc[i] - v) * k); cur.lv += (g - cur.lv) * k; if (st) kick = 0; else { clock += dt; kick *= Math.exp(-dt * 2.6); yx += (mx - yx) * k; yy += (my - yy) * k; }
  const w = el.width, h = el.height, asp = w / h, wide = el.clientWidth > 760, u = { T: clock, asp, yaw: Math.sin(clock * .42) * .42 + yx * .7 + kick * 1.1, pit: -.16 + Math.sin(clock * .31) * .1 + yy * .45, K: kick, zo: wide ? Math.min(2.5, asp * 1.02) : Math.min(2.4, asp * 2.15), off: wide ? [.46, .2] : [0, .1], c1: cur.c.slice(0, 3), c2: cur.c.slice(3), lv: cur.lv / 1.5, px: h / 560 };
  gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
  gl.bindBuffer(gl.ARRAY_BUFFER, vb); for (const f of [1, 0]) { use(M, { ...u, flip: f }); at(M, 'a', 3, 44, 0); at(M, 'n', 3, 44, 12); at(M, 'g', 3, 44, 24); at(M, 'uv', 2, 44, 36); gl.drawElements(gl.TRIANGLES, I.length, gl.UNSIGNED_SHORT, 0); }
  gl.depthMask(false); use(Q, u); for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i); gl.bindBuffer(gl.ARRAY_BUFFER, sb); at(Q, 's', 4, 16, 0); gl.drawArrays(gl.POINTS, 0, NP); for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i); };
  const loop = (now: number) => { raf = 0; if (still || !vis) return; frame(now); raf = requestAnimationFrame(loop); };
  const go = () => { if (!raf && !still && vis) raf = requestAnimationFrame(loop); };
  const mq = matchMedia("(prefers-reduced-motion: reduce)");
  const onmq = () => { still = mq.matches; if (still) frame(0); else go(); };
  mq.addEventListener("change", onmq); still = mq.matches;
  const ro = new ResizeObserver(size); ro.observe(el); size();
  const io = new IntersectionObserver((e) => { vis = e[0].isIntersecting; go(); }); io.observe(el);
  frame(0); go();
  return {
    refresh: () => { if (still) frame(0); },
    dispose: () => { vis = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); mq.removeEventListener("change", onmq); removeEventListener("pointermove", pm); },
  };
}

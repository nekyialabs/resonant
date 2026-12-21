// The orb: a soft, flowing light. The same shader as the web page's (web/src/orb-gl.ts), moved
// from WebGL to Metal so SwiftUI can draw it with .colorEffect: one or two colours pool and flow
// together, a faint glow runs along the seam, and the energy sets how it moves.

#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

static float h(float2 p) {
    float3 p3 = fract(float3(p.xyx) * .1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

static float n(float2 p) {
    float2 i = floor(p), f = fract(p);
    f = f * f * (3. - 2. * f);
    return mix(mix(h(i), h(i + float2(1, 0)), f.x), mix(h(i + float2(0, 1)), h(i + float2(1, 1)), f.x), f.y);
}

static float fbm(float2 p) {
    float v = 0., a = .55;
    float2x2 m = float2x2(float2(1.3, .9), float2(-.9, 1.3));
    for (int i = 0; i < 3; i++) { v += a * n(p); p = m * p; a *= .45; }
    return v / .9;
}

static float2x2 rot(float a) {
    float c = cos(a), s = sin(a);
    return float2x2(float2(c, -s), float2(s, c));
}

/// size: the drawing's size (twice the orb's, so the glow has room). feel: speed, warp, bright,
/// edgeAmp, glowAmt, spin, swirl, pulseEvery, pulseAmt, breathe (orb-gl.ts ENERGY).
[[ stitchable ]] half4 orb(float2 position, half4 color, float2 size, float t, float seed,
                           float speed, float warp, float bright, float edgeAmp, float glowAmt,
                           float spin, float swirl, float pulseEvery, float pulseAmt, float breathe,
                           float3 ca, float3 cb) {
    float2 p = (float2(position.x, size.y - position.y) - .5 * size) / size.y;
    float R = .25, r = length(p);
    float2 dir = r > 0. ? p / r : float2(1, 0);
    float T = t * speed;
    float e = R * (1. + edgeAmp * (n(dir * 1.8 + float2(T * 1.5, -T)) - .5) * 2.);
    float rr = clamp(r / R, 0., 1.);
    float ang = t * spin + swirl * sin(t * .55) * (1. - rr) * (1. - rr);
    float2 q0 = rot(ang) * (p / R) + float2(seed, seed * .7);
    float2 a1 = float2(fbm(q0 * .7 + float2(0., T)), fbm(q0 * .7 + float2(5.2, 1.3) - float2(T * .8, 0.)));
    float2 p2 = q0 + warp * .7 * (a1 - .5);
    float m1 = fbm(p2 * .95 + float2(T * .5, -T * .3)), m2 = fbm(p2 * .95 + float2(3.1, 7.7) - float2(T * .4, T * .25));
    float d = m1 - m2;
    float3 col = mix(ca, cb, smoothstep(-.24, .24, d));
    float3 warm = mix(mix(ca, cb, .5), float3(1., .96, .9), .55);
    col = mix(col, warm, (1. - smoothstep(0., .16, abs(d))) * .22);
    col *= bright * (.86 + .28 * (m1 + m2 - .9));
    float ph = pulseEvery > 0. ? fract(t / pulseEvery) : 2.;
    float wave = exp(-pow((rr - ph * 1.3) / .26, 2.)) * (1. - ph) * (1. - ph);
    col += warm * wave * pulseAmt;
    float inside = smoothstep(e, e - R * .42, r);
    float g = exp(-max(r - e * .7, 0.) * 6.5) * glowAmt * (1. - breathe * .5 + breathe * .5 * sin(t * .7));
    float3 gcol = mix(cb, ca, .35);
    float ga = g * .85 * (1. - inside) * smoothstep(.5, .36, r);
    return half4(half3(col * inside + gcol * ga), half(max(inside, ga)));
}

/** GLSL ES 3.00. Colors in the tactical overlay are already in display space. */
export const mapVertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 color;
uniform mat4 view;
out vec3 point;
out vec3 axis;
out vec4 vertexColor;
void main() {
  point = position;
  axis = normal;
  vertexColor = color;
  gl_Position = view * vec4(position, 1.0);
}`

// Mesh colors are straight-alpha display values. Keep both sides of translucent
// shells visible, including the inner surface in a first-person view.
export const tacticalFragment = `#version 300 es
precision highp float;
in vec3 point;
in vec3 axis;
in vec4 vertexColor;
uniform vec3 eye;
out vec4 result;
void main() {
  vec3 normal = normalize(axis);
  float rim = max(0.0, 1.0 - abs(dot(normal, normalize(eye - point))));
  rim *= rim;
  float direct = max(0.0, dot(normal, normalize(vec3(0.65, 1.0, 0.38))));
  vec3 lit = vertexColor.rgb * (0.74 + 0.34 * direct) + 0.15 * rim;
  result = vec4(lit, vertexColor.a * (0.92 + 0.28 * rim));
}`

const material = `
precision highp float;
in vec4 vertexColor;
in vec3 point;
uniform vec4 factor;
uniform float cutoff;
uniform bool blend;
uniform vec2 levels;
vec4 surface() {
  if (point.y > levels.y || point.y < levels.x) discard;
  vec4 c = factor * vertexColor;
  if (c.a < cutoff) discard;
  return vec4(c.rgb, blend ? c.a : 1.0);
}
`

export const shadowFragment = `#version 300 es
` + material + `
void main() { surface(); }`

const grid = `
float grid(vec2 coord) {
  vec2 derivative = max(fwidth(coord), vec2(0.00001));
  vec2 d = abs(fract(coord + 0.5) - 0.5) / derivative;
  return (1.0 - min(1.0, min(d.x, d.y))) * (1.0 - smoothstep(0.22, 1.0, max(derivative.x, derivative.y)));
}
`

export const mapFragment = `#version 300 es
` + material + grid + `
in vec3 axis;
uniform mat4 light;
uniform highp sampler2DShadow depth;
uniform vec3 eye;
uniform vec3 sun;
uniform float floorY;
out vec4 result;
void main() {
  vec4 c = surface();
  vec3 n = normalize(gl_FrontFacing ? axis : -axis);
  float direct = max(0.0, dot(n, sun));
  vec3 uv = (light * vec4(point, 1.0)).xyz * 0.5 + 0.5;
  uv.z -= 0.0009 + 0.0022 * (1.0 - direct);
  vec2 d = 0.85 / vec2(textureSize(depth, 0));
  float lit = 0.25 * (texture(depth, uv + vec3(d, 0.0)) + texture(depth, uv - vec3(d, 0.0))
      + texture(depth, uv + vec3(d.x, -d.y, 0.0)) + texture(depth, uv + vec3(-d.x, d.y, 0.0)));
  vec3 hemi = mix(vec3(0.19, 0.23, 0.28), vec3(0.50, 0.59, 0.66), n.y * 0.5 + 0.5);
  float slope = smoothstep(0.45, 0.96, n.y);
  float occlusion = mix(0.78, 1.0, min(1.0, smoothstep(0.0, 5.5, point.y - floorY) + slope * 0.45));
  hemi *= 1.0 + dot(n.xz, vec2(-0.12, 0.09));
  vec3 key = vec3(0.41, 0.38, 0.33) * direct * (0.18 + lit * 0.82);
  vec3 albedo = pow(max(c.rgb, vec3(0.0)), vec3(1.0/2.2));
  vec3 shaded = albedo * (hemi * (0.84 + lit * 0.16) + key) * occlusion;
  // Light metre marks help read distance on a featureless floor at eye level.
  float range = distance(eye, point);
  float marks = grid(point.xz) * 0.027 + grid(point.xz / 5.0) * 0.045;
  shaded *= 1.0 - slope * marks * (1.0 - smoothstep(24.0, 80.0, range));
  float lip = smoothstep(0.02, max(0.16, fwidth(point.y) * 1.35), levels.y - point.y);
  shaded = mix(shaded, vec3(0.52, 0.69, 0.78), 0.7 * (1.0 - lip));
  float distanceFog = min(0.42, range * 0.00088);
  result = vec4(mix(shaded, vec3(0.065, 0.102, 0.151), distanceFog), c.a);
}`

export const groundVertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec2 texturePoint;
uniform mat4 view;
out vec2 uv;
out vec2 ground;
void main() {
  uv = texturePoint;
  ground = position.xz;
  gl_Position = view * vec4(position, 1.0);
}`

export const groundFragment = `#version 300 es
precision highp float;
in vec2 uv;
in vec2 ground;
uniform sampler2D art;
uniform float opacity;
out vec4 result;
` + grid + `
void main() {
  vec4 ink = texture(art, uv);
  float border = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
  float a = opacity * ink.a * step(border, 0.5);
  vec3 bg = vec3(0.054, 0.089, 0.123);
  vec3 base = mix(bg, ink.rgb, a);
  float lines = grid(ground / 2.0) * 0.046 + grid(ground / 10.0) * 0.088;
  base += lines * vec3(0.65, 0.93, 1.0) * (1.0 - a * 0.65);
  result = vec4(mix(base, vec3(0.043, 0.067, 0.094), smoothstep(0.50, 0.86, border)), 1.0);
}`

export const entityVertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in mat4 model;
layout(location=6) in vec4 color;
uniform mat4 view;
out vec3 axis;
out vec3 point;
out vec4 tint;
out float height;
void main() {
  vec4 world = model * vec4(position, 1.0);
  axis = mat3(model) * normal;
  point = world.xyz;
  tint = color;
  height = position.y;
  gl_Position = view * world;
}`

export const entityFragment = `#version 300 es
precision highp float;
in vec3 axis;
in vec3 point;
in vec4 tint;
in float height;
uniform vec3 eye;
uniform int style;
out vec4 result;
void main() {
  if (style == 0) { result = tint; return; }
  vec3 n = normalize(axis);
  float rim = pow(max(0.0, 1.0 - abs(dot(n, normalize(eye - point)))), 2.0);
  float light = max(0.0, dot(n, vec3(0.33, 0.86, 0.39)));
  vec3 c = tint.rgb * (0.68 + light * 0.5) + rim * 0.20;
  float a = tint.a;
  if (style == 1) {
    c *= mix(0.55, 1.0, smoothstep(0.0, 0.52, height));
  } else if (style == 2) {
    c = mix(tint.rgb * 0.65, tint.rgb, height);
    a *= 1.0 - height * 0.4;
  } else if (style == 3) {
    a *= 0.62 + 0.72 * rim;
  }
  result = vec4(c, a);
}`

// Expand segments in clip space for stable widths even on devices with one-pixel GL lines.
export const lineVertex = `#version 300 es
layout(location=0) in vec3 start;
layout(location=1) in vec3 finish;
layout(location=2) in vec4 color;
layout(location=3) in float width;
uniform mat4 view;
uniform vec2 size;
out vec4 tint;
out float across;
void main() {
  tint = color;
  across = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
  vec4 a = view * vec4(start, 1.0), b = view * vec4(finish, 1.0);
  float u = a.z + a.w, v = b.z + b.w;
  if (u <= 0.0 && v <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (u < 0.0) a = mix(a, b, u / (u - v));
  if (v < 0.0) b = mix(b, a, v / (v - u));
  vec2 delta = (b.xy / b.w - a.xy / a.w) * size;
  vec2 dir = delta / max(0.00001, length(delta));
  bool end = gl_VertexID >= 2;
  vec4 p = end ? b : a;
  p.xy += (vec2(-dir.y, dir.x) * across * width + dir * (end ? 0.55 : -0.55)) * p.w / size;
  gl_Position = p;
}`

export const lineFragment = `#version 300 es
precision highp float;
in vec4 tint;
in float across;
out vec4 result;
void main() { result = vec4(tint.rgb, tint.a * (1.0 - smoothstep(0.48, 1.0, abs(across)))); }`

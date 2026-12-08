// WebGL2 programs and buffers: static lit meshes, instanced agent models and plain lines.
// Static and agent shaders come in two variants compiled from the same source: the default one
// (flat stylised lighting, plus weather fog / wet / snow when weather is present) and REALISM
// (linear lighting, sun shadow map, procedural materials, night lamps, sky reflections, tone mapping).
// All programs share fixed attribute locations so every VAO works with every variant.
import { STRIDE } from "./geometry.js";
import { OBSERVER_VOLUME_FOG_MAX } from "./weather-volume.js";

export const LOC = { aPos: 0, aNormal: 1, aColor: 2, aPart: 3, iPose: 4, iDims: 5, iColor: 6, iExtra: 7 };
export const MAX_VOLUMES = 8;
export const MAX_LAMPS = 24;
export const MAX_HEADS = 12;

// ---------------------------------------------------------------------------------------------------
// Shared GLSL

const NOISE = `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) { float s = 0.0; float a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
`;

const COMMON = `
uniform vec3 uLight;
uniform vec3 uSky;
uniform vec3 uGround;
uniform float uFog;
uniform vec3 uFogColor;
uniform vec3 uEye;
uniform float uExtinction;
uniform int uVolumeCount;
uniform float uObserverView; // 1 for observer cameras: weather-volume fog capped (weather-volume.js)
uniform vec4 uVolMin[${MAX_VOLUMES}];
uniform vec4 uVolMax[${MAX_VOLUMES}];
uniform vec4 uSurface; // wet, puddles, snow cover, ice
uniform float uTime;
${NOISE}
vec3 shade(vec3 base, vec3 normal) {
  vec3 n = normalize(normal);
  float hemi = 0.5 + 0.5 * n.z;
  float diffuse = max(dot(n, uLight), 0.0);
  vec3 ambient = mix(uGround, uSky, hemi) * 0.55;
  return base * (ambient + vec3(0.98, 0.95, 0.88) * diffuse * 0.62 + 0.12);
}
// Optical depth of the segment a->b through the weather volumes (axis-aligned boxes).
float volumeDepth(vec3 a, vec3 b) {
  float depth = 0.0;
  vec3 d = b - a;
  vec3 dd = vec3(abs(d.x) < 1e-4 ? 1e-4 : d.x, abs(d.y) < 1e-4 ? 1e-4 : d.y, abs(d.z) < 1e-4 ? 1e-4 : d.z);
  vec3 inv = 1.0 / dd;
  float len = length(d);
  for (int i = 0; i < ${MAX_VOLUMES}; i++) {
    if (i >= uVolumeCount) break;
    vec3 t0 = (uVolMin[i].xyz - a) * inv;
    vec3 t1 = (uVolMax[i].xyz - a) * inv;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float enter = max(max(tmin.x, tmin.y), max(tmin.z, 0.0));
    float leave = min(min(tmax.x, tmax.y), min(tmax.z, 1.0));
    depth += max(leave - enter, 0.0) * len * uVolMin[i].w;
  }
  return depth;
}
float volumeWet(vec3 p) {
  float wet = 0.0;
  for (int i = 0; i < ${MAX_VOLUMES}; i++) {
    if (i >= uVolumeCount) break;
    vec3 lo = uVolMin[i].xyz; vec3 hi = uVolMax[i].xyz;
    if (all(greaterThanEqual(p, lo - vec3(0.0, 0.0, 2.0))) && all(lessThanEqual(p, hi))) wet = max(wet, uVolMax[i].w);
  }
  return wet;
}
float fogAmount(vec3 world, float distance) {
  float legacy = clamp(1.0 - exp(-distance * uFog), 0.0, 0.85);
  float ambient = 1.0 - exp(-distance * uExtinction);
  float volume = uVolumeCount > 0 ? 1.0 - exp(-volumeDepth(uEye, world)) : 0.0;
  if (uObserverView > 0.5) volume = min(volume, ${OBSERVER_VOLUME_FOG_MAX.toFixed(3)});
  return max(legacy, 1.0 - (1.0 - ambient) * (1.0 - volume));
}
bool isRoad(int material) { return material == 1 || material == 2; }
`;

// Default-variant weather: tint and sheen in display space. With dry weather both are exact no-ops.
const LEGACY_WEATHER = `
vec3 weatherAlbedo(vec3 base, vec3 n, int material, vec3 world, out float wetOut) {
  float wet = uVolumeCount > 0 ? max(uSurface.x, volumeWet(world)) : uSurface.x;
  wetOut = 0.0;
  if (wet <= 0.0 && uSurface.z <= 0.0 && uSurface.w <= 0.0) return base;
  if (isRoad(material) || material == 5 || material == 3) {
    float puddle = uSurface.y * smoothstep(0.52, 0.68, vnoise(world.xy * 0.16) * 0.7 + vnoise(world.xy * 0.9) * 0.3);
    wetOut = clamp(wet + puddle, 0.0, 1.5);
    base *= 1.0 - 0.38 * min(wet, 1.0) - 0.25 * puddle;
    if (uSurface.w > 0.0) base = mix(base, base * vec3(0.9, 0.97, 1.08) + 0.03, uSurface.w);
  }
  if (uSurface.z > 0.0) {
    vec3 snow = vec3(0.9, 0.92, 0.95);
    float k = 0.0;
    if (material == 4 || material == 9) k = 0.88;
    else if (material == 5) k = 0.8;
    else if (isRoad(material)) k = 0.55 * smoothstep(0.35, 0.75, vnoise(world.xy * 0.35) * 0.6 + vnoise(world.xy * 2.1) * 0.4);
    else if (n.z > 0.7) k = 0.7;
    base = mix(base, snow, k * uSurface.z);
  }
  return base;
}
vec3 weatherSheen(vec3 n, vec3 world, float wet) {
  if (wet <= 0.0) return vec3(0.0);
  vec3 v = normalize(uEye - world);
  float fresnel = pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 r = reflect(-v, n);
  float spec = pow(max(dot(r, uLight), 0.0), 60.0);
  return min(wet, 1.0) * ((0.04 + 0.55 * fresnel) * uSky * 0.55 + vec3(spec * 0.45));
}
`;

const SKY = `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunGlow;
uniform vec3 uGroundHaze;
uniform float uExposure;
vec3 skyColor(vec3 dir) {
  float h = dir.z;
  vec3 col = mix(uZenith, uHorizon, pow(clamp(1.0 - max(h, 0.0), 0.0, 1.0), 4.0));
  if (h < 0.0) col = mix(uHorizon, uGroundHaze, smoothstep(0.0, -0.25, h));
  float sd = max(dot(dir, uSunDir), 0.0);
  col += uSunGlow * (pow(sd, 6.0) * 0.35 + pow(sd, 64.0) * 0.6);
  return col;
}
vec3 tonemap(vec3 c) {
  c *= uExposure;
  c = clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
  return pow(c, vec3(1.0 / 2.2));
}
vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
`;

const REAL = `
precision highp sampler2DShadow;
${SKY}
uniform vec3 uLightColor;
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform float uEmissive;
uniform float uNight;
uniform sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform vec4 uShadowParams; // enabled, strength, normal offset (m), texel (1/size)
uniform vec4 uShadowFocus;  // x, y, radius, depth bias
uniform vec4 uLamps[${MAX_LAMPS}]; // xyz, range
uniform int uLampCount;
uniform vec3 uLampColor;
uniform vec4 uHeads[${MAX_HEADS}]; // xyz, yaw
uniform int uHeadCount;
float shadowAt(vec3 world, vec3 n) {
  if (uShadowParams.x < 0.5) return 1.0;
  vec3 p = world + n * uShadowParams.z;
  vec4 s = uShadowMatrix * vec4(p, 1.0);
  vec3 c = s.xyz * 0.5 + 0.5;
  if (c.x <= 0.0 || c.y <= 0.0 || c.x >= 1.0 || c.y >= 1.0 || c.z >= 1.0) return 1.0;
  float t = uShadowParams.w;
  float z = c.z - uShadowFocus.w;
  float sum = texture(uShadowMap, vec3(c.xy + vec2(-0.6, -0.6) * t, z));
  sum += texture(uShadowMap, vec3(c.xy + vec2(0.6, -0.6) * t, z));
  sum += texture(uShadowMap, vec3(c.xy + vec2(-0.6, 0.6) * t, z));
  sum += texture(uShadowMap, vec3(c.xy + vec2(0.6, 0.6) * t, z));
  float sh = sum * 0.25;
  float edge = length(world.xy - uShadowFocus.xy) / uShadowFocus.z;
  sh = mix(sh, 1.0, smoothstep(0.75, 0.98, edge));
  return mix(1.0, sh, uShadowParams.y);
}
// Street lamps (downward cones) and vehicle headlights (forward cones) at night.
vec3 localLights(vec3 world, vec3 n, vec3 v, vec3 albedo, float gloss, float specK) {
  vec3 sum = vec3(0.0);
  float shin = mix(8.0, 300.0, gloss);
  for (int i = 0; i < ${MAX_LAMPS}; i++) {
    if (i >= uLampCount) break;
    vec3 d = uLamps[i].xyz - world;
    float dist2 = dot(d, d);
    float range = uLamps[i].w;
    if (dist2 > range * range) continue;
    float dist = sqrt(dist2);
    vec3 l = d / dist;
    float atten = 2.4 / (1.0 + dist2 * 0.11) * (1.0 - smoothstep(range * 0.55, range, dist));
    float cone = smoothstep(0.2, 0.75, l.z);
    float diff = max(dot(n, l), 0.0);
    vec3 h = normalize(l + v);
    float spec = pow(max(dot(n, h), 0.0), shin) * specK * (shin + 8.0) * 0.04;
    sum += (albedo * diff + spec) * atten * cone;
  }
  sum *= uLampColor;
  vec3 heads = vec3(0.0);
  for (int i = 0; i < ${MAX_HEADS}; i++) {
    if (i >= uHeadCount) break;
    vec3 d = world - uHeads[i].xyz;
    vec3 fwd = vec3(cos(uHeads[i].w), sin(uHeads[i].w), 0.0);
    float along = dot(d, fwd);
    if (along < 0.3 || along > 60.0) continue;
    float lateral = length(d - fwd * along);
    float cone = 1.0 - smoothstep(0.6 + along * 0.18, 1.2 + along * 0.42, lateral);
    float dist2 = dot(d, d);
    vec3 l = -d / sqrt(dist2);
    float atten = 1.9 / (1.0 + dist2 * 0.04) * smoothstep(0.3, 2.5, along) * (1.0 - smoothstep(38.0, 60.0, along));
    float diff = max(dot(n, l), 0.0) * 0.8 + 0.2 * max(n.z, 0.0);
    vec3 h = normalize(l + v);
    float spec = pow(max(dot(n, h), 0.0), shin) * specK * (shin + 8.0) * 0.04;
    heads += (albedo * diff + spec) * atten * cone;
  }
  return sum + heads * vec3(1.0, 0.95, 0.85);
}
vec3 lit(vec3 albedo, vec3 n, vec3 world, float gloss, float specK, float reflectK, float occlusion) {
  vec3 v = normalize(uEye - world);
  float sh = shadowAt(world, n);
  float ndl = max(dot(n, uLight), 0.0);
  vec3 ambient = mix(uAmbGround, uAmbSky, 0.5 + 0.5 * n.z) * occlusion;
  vec3 color = albedo * (uLightColor * ndl * sh + ambient);
  vec3 h = normalize(uLight + v);
  float shin = mix(8.0, 900.0, gloss * gloss);
  float fres = specK + (1.0 - specK) * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  color += uLightColor * pow(max(dot(n, h), 0.0), shin) * (shin + 8.0) * 0.04 * fres * sh * ndl;
  vec3 r = reflect(-v, n);
  r.z = abs(r.z);
  color += skyColor(r) * fres * reflectK;
  if (uNight > 0.01) color += localLights(world, n, v, albedo, gloss, fres + reflectK) * uNight;
  return color;
}
vec3 realFog(vec3 color, vec3 world, float distance) {
  return mix(color, uFogColor, fogAmount(world, distance));
}
`;

// ---------------------------------------------------------------------------------------------------
// Static meshes

const STATIC_VS = `
in vec3 aPos;
in vec3 aNormal;
in vec4 aColor;
uniform mat4 uViewProj;
uniform vec3 uEye;
out vec3 vNormal;
out vec4 vColor;
out float vDistance;
out vec3 vWorld;
void main() {
  vNormal = aNormal;
  vColor = aColor;
  vWorld = aPos;
  vDistance = distance(aPos, uEye);
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const STATIC_FS = `
precision highp float;
in vec3 vNormal;
in vec4 vColor;
in float vDistance;
in vec3 vWorld;
uniform bool uDrivingView;
uniform float uOpacity; // 1 except for a faded upper deck (overlap-view.js)
uniform float uClipZ;   // cut-away plane: fragments higher than this are not drawn (a huge value when off)
${COMMON}
#ifdef REALISM
${REAL}
#else
${LEGACY_WEATHER}
#endif
out vec4 outColor;
void main() {
  if (vWorld.z > uClipZ) discard;
  bool glow = vColor.a > 1.5;
  float alpha = (glow ? vColor.a - 2.0 : vColor.a) * uOpacity;
  float nl = length(vNormal);
  float code = max(nl - 1.0, 0.0) + 0.001;
  int material = int(floor(code));
  float param = fract(code) - 0.001;
  vec3 n = vNormal / max(nl, 1e-5);
#ifdef REALISM
  vec3 color;
  if (glow) {
    color = toLinear(vColor.rgb) * uEmissive;
  } else {
    vec3 albedo = toLinear(vColor.rgb);
    vec2 xy = vWorld.xy;
    float detail = 1.0 - smoothstep(60.0, 380.0, vDistance);
    float gloss = 0.12; float specK = 0.03; float reflectK = 0.0; float occlusion = 1.0;
    if (material == 1) {
      float grain = vnoise(xy * 7.0) * 0.5 + vnoise(xy * 23.0) * 0.5;
      float patches = fbm(xy * 0.07);
      float stain = smoothstep(0.62, 0.8, vnoise(xy * 0.55 + 3.1));
      albedo *= mix(1.0, 0.78 + 0.42 * grain, detail) * (0.86 + 0.28 * patches) * (1.0 - 0.18 * stain * detail);
      gloss = 0.18;
    } else if (material == 2) {
      float wear = vnoise(xy * 2.6) * 0.6 + vnoise(xy * 11.0) * 0.4;
      albedo *= mix(1.0, 0.62 + 0.45 * smoothstep(0.25, 0.7, wear), detail);
      gloss = 0.3; specK = 0.05;
    } else if (material == 3) {
      float s = fbm(xy * 0.6 + vWorld.z * 0.4);
      albedo *= 0.82 + 0.3 * s;
      albedo *= 1.0 - 0.15 * smoothstep(0.55, 0.75, vnoise(vec2(xy.x + xy.y, vWorld.z * 3.0) * 0.7));
    } else if (material == 4) {
      float n1 = fbm(xy * 0.045);
      float n2 = vnoise(xy * 1.7) * 0.6 + vnoise(xy * 6.0) * 0.4;
      vec3 grass = toLinear(vec3(0.33, 0.43, 0.22));
      vec3 dry = toLinear(vec3(0.5, 0.48, 0.3));
      vec3 soil = toLinear(vec3(0.36, 0.3, 0.23));
      vec3 g = mix(grass, dry, smoothstep(0.42, 0.72, n1));
      g = mix(g, soil, smoothstep(0.6, 0.78, fbm(xy * 0.09 + 7.0)) * 0.75);
      g *= mix(1.0, 0.72 + 0.5 * n2, detail);
      // Steep faces (embankments) read as soil and rock rather than grass.
      g = mix(g, soil * (0.8 + 0.4 * vnoise(vec2(xy.x + xy.y, vWorld.z) * 0.8)), smoothstep(0.6, 0.25, abs(n.z)));
      albedo = mix(albedo, g, 0.85);
      occlusion = 0.9;
    } else if (material == 5) {
      vec2 tile = abs(fract(xy / 0.6) - 0.5);
      float joint = 1.0 - smoothstep(0.455, 0.49, max(tile.x, tile.y)) * 0.3;
      albedo *= (0.9 + 0.18 * vnoise(xy * 3.0)) * mix(1.0, joint, detail);
    } else if (material == 6) {
      gloss = 0.55; specK = 0.35; reflectK = 0.12;
    } else if (material == 7 && abs(n.z) < 0.5) {
      float floorH = max(param * 10.0, 2.5);
      vec2 t2 = normalize(vec2(-n.y, n.x));
      float u = dot(xy, t2);
      float z = vWorld.z;
      vec2 cell = vec2(u / 2.8, z / floorH);
      vec2 f = fract(cell);
      float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.3, f.y) * step(f.y, 0.82) * step(1.0, cell.y);
      albedo *= 0.88 + 0.2 * vnoise(vec2(u, z) * 0.35);
      if (win > 0.5) {
        float h = hash12(floor(cell) + floor(xy * 0.01) * 7.0);
        albedo = toLinear(vec3(0.16, 0.19, 0.22));
        gloss = 0.85; specK = 0.08; reflectK = 0.5;
        if (uNight > 0.05 && h < 0.42) {
          vec3 warm = mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.9, 1.0), step(0.3, h));
          vec3 c = lit(albedo, n, vWorld, gloss, specK, reflectK, 1.0) + warm * (0.9 + 0.6 * hash12(floor(cell) + 3.0)) * uNight;
          outColor = vec4(tonemap(realFog(c, vWorld, vDistance)), alpha);
          return;
        }
      }
    } else if (material == 8) {
      vec2 w = vec2(vnoise(xy * 0.8 + uTime * 0.3), vnoise(xy * 0.8 - uTime * 0.25 + 9.0)) - 0.5;
      n = normalize(n + vec3(w * 0.12, 0.0));
      albedo *= 0.55;
      gloss = 0.95; specK = 0.04; reflectK = 0.85;
    } else if (material == 9) {
      albedo *= mix(1.0, 0.78 + 0.4 * (vnoise(xy * 0.9) * 0.6 + vnoise(xy * 4.0) * 0.4), detail) * (0.9 + 0.2 * fbm(xy * 0.05));
    } else if (material == 10) {
      albedo *= 0.85 + 0.25 * vnoise(xy * 1.3);
    } else if (material == 11) {
      albedo *= mix(1.0, 0.65 + 0.6 * vnoise(xy * 14.0), detail);
    }
    // Weather on the surface: wet darkening and gloss, puddles, snow cover, ice.
    float wet = uVolumeCount > 0 ? max(uSurface.x, volumeWet(vWorld)) : uSurface.x;
    bool hard = isRoad(material) || material == 3 || material == 5 || material == 10;
    if (wet > 0.0 && hard) {
      float puddle = uSurface.y * smoothstep(0.5, 0.66, vnoise(xy * 0.16) * 0.7 + vnoise(xy * 0.9) * 0.3);
      albedo *= 1.0 - 0.5 * min(wet, 1.0);
      gloss = mix(gloss, 0.82, min(wet, 1.0));
      reflectK = max(reflectK, 0.25 * min(wet, 1.0));
      if (puddle > 0.0) {
        albedo *= 1.0 - 0.6 * puddle;
        gloss = mix(gloss, 0.97, puddle);
        reflectK = mix(reflectK, 0.9, puddle);
        // Rain ripples in standing water.
        vec2 cellP = floor(xy * 1.7);
        vec2 fp = fract(xy * 1.7) - 0.5;
        float phase = fract(uTime * 0.9 + hash12(cellP));
        float ring = sin((length(fp) - phase * 0.5) * 40.0) * (1.0 - phase) * step(length(fp), phase * 0.5);
        n = normalize(n + vec3(fp * ring * 0.25 * puddle * detail, 0.0));
      }
      specK = mix(specK, 0.05, min(wet, 1.0));
    } else if (wet > 0.0 && (material == 4 || material == 9)) {
      albedo *= 1.0 - 0.22 * min(wet, 1.0);
    }
    if (uSurface.w > 0.0 && hard) {
      gloss = mix(gloss, 0.9, uSurface.w);
      reflectK = max(reflectK, 0.35 * uSurface.w);
      albedo = mix(albedo, albedo * vec3(0.85, 0.95, 1.1) + 0.01, uSurface.w);
    }
    if (uSurface.z > 0.0) {
      float k = 0.0;
      if (material == 4 || material == 9) k = 0.92 * smoothstep(0.15, 0.4, vnoise(xy * 0.6) * 0.5 + 0.5 * uSurface.z);
      else if (material == 5 || material == 10) k = 0.85;
      else if (isRoad(material)) k = 0.6 * smoothstep(0.35, 0.75, vnoise(xy * 0.35) * 0.6 + vnoise(xy * 2.1) * 0.4);
      else if (n.z > 0.7) k = 0.8;
      albedo = mix(albedo, vec3(0.6, 0.63, 0.68), k * uSurface.z);
      gloss = mix(gloss, 0.25, k * uSurface.z);
    }
    color = lit(albedo, n, vWorld, gloss, specK, reflectK, occlusion);
  }
  outColor = vec4(tonemap(realFog(color, vWorld, vDistance)), alpha);
#else
  vec3 color = vColor.rgb;
  if (uDrivingView) {
    float luminance = dot(color, vec3(0.2126, 0.7152, 0.0722));
    if (!glow && material == 1) color = mix(vec3(0.18, 0.22, 0.27), color, 0.28);
    else if (!glow && material == 4) color = vec3(0.038, 0.061, 0.087) + luminance * 0.12;
    else if (!glow && material == 2) color = mix(vec3(0.92, 0.89, 0.80), color, 0.55);
    else if (!glow) color = shade(color, n);
    outColor = vec4(mix(color, uFogColor, fogAmount(vWorld, vDistance)), alpha);
    return;
  }
  if (!glow) {
    float wet;
    vec3 base = weatherAlbedo(vColor.rgb, n, material, vWorld, wet);
    color = shade(base, n) + weatherSheen(n, vWorld, wet);
  }
  outColor = vec4(mix(color, uFogColor, fogAmount(vWorld, vDistance)), alpha);
#endif
}`;

// ---------------------------------------------------------------------------------------------------
// Instanced agents and props

// Template models live in a unit box: x in [-0.5, 0.5] forward, y in [-0.5, 0.5] left, z in [0, 1] up
// (props use metre templates with iDims as a scale). aPart: 0 fixed color, 1 instance body color,
// 2 brake lamp, 3 head lamp, 4 indicator lamp, 5 street lamp head (lit at night), 6 foliage (sways,
// tinted by instance color), 7 building wall (procedural windows in REALISM), 8 roof.
// iExtra.w packs crush depth per zone: 4 bits each for front, rear, left, right in DAMAGE_STEP metres.
const AGENT_VS = `
in vec3 aPos;
in vec3 aNormal;
in vec4 aColor;
in float aPart;
in vec4 iPose;   // x, y, z, yaw
in vec4 iDims;   // length, width, height, pitch
in vec4 iColor;  // r, g, b, flags (1 brake, 2 selected, 4 collided, 8 dimmed, 16 faded: drawn at uFadeAlpha)
in vec4 iExtra;  // roll, indicator (-1 left, 1 right, 0 none), blink phase, packed damage
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform float uShadow;
uniform float uTime;
uniform vec3 uWind;      // x, y direction (unit), z speed m/s
uniform float uNightV;   // night factor for lamps (0 in the default variant)
uniform float uHeadOn;   // vehicle lamps on (night, fog, heavy rain)
uniform float uFadeAlpha; // opacity of instances flagged faded
out float vFade;
out vec3 vNormal;
out vec4 vColor;
out float vDistance;
out float vGlow;
out vec3 vWorld;
out vec3 vLocal;
out vec3 vLocalNormal;
out float vScuff;
flat out int vPart;
out float vSeed;
mat3 rotation(float yaw, float pitch, float roll) {
  float cy = cos(yaw), sy = sin(yaw);
  float cp = cos(-pitch), sp = sin(-pitch);
  float cr = cos(roll), sr = sin(roll);
  mat3 rz = mat3(cy, sy, 0.0, -sy, cy, 0.0, 0.0, 0.0, 1.0);
  mat3 ry = mat3(cp, 0.0, -sp, 0.0, 1.0, 0.0, sp, 0.0, cp);
  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cr, sr, 0.0, -sr, cr);
  return rz * ry * rx;
}
float vhash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
void main() {
  int flags = int(iColor.a + 0.5);
  int part = int(aPart + 0.5);
  vec3 local = aPos * iDims.xyz;
  float scuff = 0.0;
  int dmg = int(iExtra.w + 0.5);
  if (dmg > 0) {
    const float STEP = 0.05;
    float front = float(dmg & 15) * STEP;
    float rear = float((dmg >> 4) & 15) * STEP;
    float left = float((dmg >> 8) & 15) * STEP;
    float right = float((dmg >> 12) & 15) * STEP;
    float jitter = vhash(aPos * 37.0 + vec3(iPose.xy * 0.37, 1.0));
    float jitter2 = vhash(aPos * 53.0 + vec3(iPose.yx * 0.21, 2.0));
    float hl = iDims.x * 0.5;
    float hw = iDims.y * 0.5;
    float crumple = 0.7 + 0.6 * jitter;
    float kf = front * (1.0 - smoothstep(0.0, front * 1.7 + 0.3, hl - local.x)) * crumple;
    float kr = rear * (1.0 - smoothstep(0.0, rear * 1.7 + 0.3, local.x + hl)) * crumple;
    float centre = 1.0 - 0.55 * smoothstep(0.0, 1.0, abs(local.x) / max(hl, 0.1));
    float kl = left * (1.0 - smoothstep(0.0, left * 1.5 + 0.25, hw - local.y)) * crumple * centre;
    float kd = right * (1.0 - smoothstep(0.0, right * 1.5 + 0.25, local.y + hw)) * crumple * centre;
    local.x += kr - kf;
    local.y += kd - kl;
    float total = kf + kr + kl + kd;
    float top = step(0.45, aPos.z);
    local.z += top * (kf + kr) * 0.35 * (jitter2 - 0.35) - top * (kl + kd) * 0.2 * jitter2;
    local.y += (kf + kr) * 0.18 * (jitter2 - 0.5);
    scuff = clamp(total / 0.22, 0.0, 1.0);
  }
  if (part == 6) {
    float sway = sin(uTime * 1.6 + iPose.x * 0.31 + iPose.y * 0.27) * 0.6 + sin(uTime * 3.7 + iPose.x) * 0.25;
    local.xy += uWind.xy * uWind.z * 0.012 * max(aPos.z - 1.5, 0.0) * (0.6 + 0.4 * sway) / max(iDims.x, 0.3);
  }
  mat3 r = uShadow > 0.5 ? rotation(iPose.w, 0.0, 0.0) : rotation(iPose.w, iDims.w, iExtra.x);
  vec3 world = r * local + iPose.xyz;
  vNormal = r * aNormal;
  vLocal = local;
  vLocalNormal = aNormal;
  vec3 base = aColor.rgb;
  float glow = 0.0;
  if (part == 1) base = iColor.rgb;
  if (part == 2) {
    bool braking = (flags & 1) != 0;
    base = braking ? vec3(1.0, 0.18, 0.12) : vec3(0.42, 0.08, 0.07);
    glow = braking ? 1.0 : 0.0;
    if (!braking && uHeadOn > 0.5) { base = vec3(0.7, 0.07, 0.05); glow = 1.0; }
  }
  if (part == 3) { base = vec3(1.0, 0.96, 0.82); glow = 1.0; }
  if (part == 4) {
    float side = aPos.y > 0.0 ? -1.0 : 1.0;
    bool on = iExtra.y != 0.0 && (abs(iExtra.y) > 1.5 || sign(iExtra.y) == side) && iExtra.z > 0.5;
    base = on ? vec3(1.0, 0.68, 0.12) : vec3(0.45, 0.32, 0.12);
    glow = on ? 1.0 : 0.0;
  }
  if (part == 5) { base = uNightV > 0.3 ? vec3(1.0, 0.86, 0.62) : vec3(0.78, 0.8, 0.8); glow = uNightV > 0.3 ? 1.0 : 0.0; }
  if (part == 6 || part == 7 || part == 8) base = aColor.rgb * iColor.rgb;
  if ((flags & 4) != 0 && part == 1) base = mix(base, vec3(0.32, 0.30, 0.30), 0.55);
  if (scuff > 0.0 && part <= 1) base = mix(base, vec3(0.26, 0.25, 0.24) * (0.8 + 0.4 * vhash(aPos * 91.0)), scuff * 0.45);
  if ((flags & 8) != 0) base = mix(base, vec3(0.5), 0.5);
  vColor = vec4(base, aColor.a);
  vFade = (flags & 16) != 0 ? uFadeAlpha : 1.0;
  vGlow = glow;
  vScuff = scuff;
  vPart = part;
  vSeed = fract(iPose.x * 0.1173 + iPose.y * 0.7131);
  vWorld = world;
  vDistance = distance(world, uEye);
  gl_Position = uViewProj * vec4(world, 1.0);
}`;

const AGENT_FS = `
precision highp float;
in vec3 vNormal;
in vec4 vColor;
in float vDistance;
in float vGlow;
in float vFade;
in vec3 vWorld;
in vec3 vLocal;
in vec3 vLocalNormal;
in float vScuff;
flat in int vPart;
in float vSeed;
uniform float uShadow;
${COMMON}
#ifdef REALISM
${REAL}
#endif
out vec4 outColor;
void main() {
  if (uShadow > 0.5) { outColor = vec4(0.0, 0.0, 0.0, 0.32 * vColor.a); return; }
#ifdef REALISM
  vec3 n = normalize(vNormal);
  vec3 color;
  if (vGlow > 0.5) {
    color = toLinear(vColor.rgb) * uEmissive * (vPart == 3 || vPart == 5 ? 1.8 : 1.2);
  } else {
    vec3 albedo = toLinear(vColor.rgb);
    float gloss = 0.2; float specK = 0.04; float reflectK = 0.0;
    float lum = dot(vColor.rgb, vec3(0.33));
    if (vPart == 1) { gloss = mix(0.82, 0.35, vScuff); specK = 0.05; reflectK = mix(0.22, 0.03, vScuff); }
    else if (vPart == 0 && vColor.b - vColor.r > 0.06 && lum < 0.3) { gloss = 0.92; specK = 0.06; reflectK = 0.55; albedo *= 0.6; }
    else if (vPart == 6) {
      albedo *= 0.5 + 0.35 * vnoise(vLocal.xz * 2.3 + vLocal.yy * 1.7 + vSeed * 10.0);
      gloss = 0.05;
      if (uSurface.z > 0.0) albedo = mix(albedo, vec3(0.58, 0.6, 0.65), uSurface.z * smoothstep(0.2, 0.7, n.z) * 0.85);
    } else if (vPart == 7) {
      if (abs(vLocalNormal.z) < 0.5) {
        float u = abs(vLocalNormal.x) > 0.5 ? vLocal.y : vLocal.x;
        vec2 cell = vec2(u / 2.8, vLocal.z / 3.2);
        vec2 f = fract(cell);
        float win = step(0.16, f.x) * step(f.x, 0.84) * step(0.28, f.y) * step(f.y, 0.82) * step(1.0, cell.y);
        albedo *= 0.88 + 0.22 * vnoise(vec2(u, vLocal.z) * 0.4 + vSeed * 50.0);
        if (win > 0.5) {
          albedo = toLinear(vec3(0.15, 0.18, 0.21));
          gloss = 0.85; specK = 0.08; reflectK = 0.5;
          float h = hash12(floor(cell) + vSeed * 97.0 + vLocalNormal.xy * 13.0);
          if (uNight > 0.05 && h < 0.4) {
            vec3 warm = mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.9, 1.0), step(0.28, h));
            color = lit(albedo, n, vWorld, gloss, specK, reflectK, 1.0) + warm * (0.9 + 0.6 * hash12(floor(cell) + 5.0)) * uNight;
            outColor = vec4(tonemap(realFog(color, vWorld, vDistance)), vFade);
            return;
          }
        }
      } else {
        albedo *= 0.62;
        if (uSurface.z > 0.0) albedo = mix(albedo, vec3(0.6, 0.63, 0.68), uSurface.z * 0.9);
      }
    } else if (vPart == 8 && uSurface.z > 0.0 && n.z > 0.5) {
      albedo = mix(albedo, vec3(0.6, 0.63, 0.68), uSurface.z * 0.9);
    }
    float wet = uSurface.x;
    if (wet > 0.0 && (vPart == 1 || vPart == 7)) { gloss = mix(gloss, 0.9, wet * 0.6); reflectK = max(reflectK, 0.2 * wet); }
    color = lit(albedo, n, vWorld, gloss, specK, reflectK, 1.0);
  }
  outColor = vec4(tonemap(realFog(color, vWorld, vDistance)), vFade);
#else
  vec3 color = vGlow > 0.5 ? vColor.rgb : shade(vColor.rgb, vNormal);
  outColor = vec4(mix(color, uFogColor, fogAmount(vWorld, vDistance)), vFade);
#endif
}`;

// Depth-only shaders for the sun shadow map.
const DEPTH_STATIC_VS = `
in vec3 aPos;
uniform mat4 uViewProj;
void main() { gl_Position = uViewProj * vec4(aPos, 1.0); }`;

const DEPTH_FS = `
precision mediump float;
out vec4 outColor;
void main() { outColor = vec4(1.0); }`;

// ---------------------------------------------------------------------------------------------------
// Sky (fullscreen), weather particles and lamp glow sprites

const SKY_VS = `
out vec2 vNdc;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vNdc = p;
  gl_Position = vec4(p, 0.999, 1.0);
}`;

const SKY_FS = `
precision highp float;
in vec2 vNdc;
uniform mat4 uInvViewProj;
uniform vec3 uEye;
uniform vec3 uFogColor;
uniform float uSkyFog;
uniform vec3 uSunDisc;
uniform vec3 uMoonDir;
uniform vec3 uMoonColor;
uniform float uStars;
uniform vec4 uCloud; // cover, brightness, offset x, offset y
uniform vec3 uCloudLight;
${NOISE}
${SKY}
out vec4 outColor;
void main() {
  vec4 far = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(far.xyz / far.w - uEye);
  vec3 col = skyColor(dir);
  float sd = dot(dir, uSunDir);
  col += uSunDisc * smoothstep(0.99965, 0.99985, sd);
  float md = dot(dir, uMoonDir);
  col += uMoonColor * smoothstep(0.99955, 0.9998, md) + uMoonColor * 0.02 * pow(max(md, 0.0), 30.0);
  if (dir.z > 0.0 && uStars > 0.0) {
    vec3 q = dir * 260.0;
    vec3 c = floor(q);
    float h = hash13(c);
    if (h > 0.9965) {
      float tw = 0.6 + 0.4 * sin(uCloud.z * 40.0 + h * 900.0);
      col += vec3(0.75, 0.8, 1.0) * uStars * tw * smoothstep(0.42, 0.0, length(fract(q) - 0.5)) * 0.25;
    }
  }
  if (dir.z > 0.005 && uCloud.x > 0.01) {
    vec2 uv = dir.xy / (dir.z + 0.08) * 1.4 + uCloud.zw;
    float c = fbm(uv * 1.3) * 0.65 + fbm(uv * 4.1 + 3.0) * 0.35;
    float cover = smoothstep(1.0 - uCloud.x * 0.95, 1.18 - uCloud.x * 0.75, c + uCloud.x * 0.25);
    cover *= smoothstep(0.005, 0.12, dir.z);
    float shade = 0.65 + 0.35 * smoothstep(0.3, 0.8, fbm(uv * 2.2 + 11.0));
    vec3 cloud = uCloudLight * shade * uCloud.y;
    col = mix(col, cloud, cover * 0.96);
  }
  col = mix(col, uFogColor, uSkyFog);
  outColor = vec4(tonemap(col), 1.0);
}`;

// Rain streaks / snowflakes: no vertex buffers; each particle is 6 vertices addressed by gl_VertexID,
// placed by hash in a box that wraps around a point in front of the camera.
const PARTICLE_VS = `
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform vec3 uCenter;
uniform float uTime;
uniform vec3 uVel;
uniform float uBox;
uniform float uHeight;
uniform float uKind;      // 0 rain, 1 snow
uniform vec2 uViewport;
uniform float uFocal;     // pixels per unit at distance 1
uniform float uGroundZ;
uniform float uPresence;  // fraction of particles active from ambient precipitation
uniform int uVolumeCount;
uniform vec4 uVolMin[${MAX_VOLUMES}];
uniform vec4 uVolMax[${MAX_VOLUMES}];
uniform vec4 uVolRain[${MAX_VOLUMES}]; // presence fraction inside each volume
out vec2 vCorner;
out float vAlpha;
float h1(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
void main() {
  int id = gl_VertexID / 6;
  int c = gl_VertexID - id * 6;
  vec2 corner = c == 0 ? vec2(-1.0, -1.0) : c == 1 ? vec2(1.0, -1.0) : c == 2 ? vec2(1.0, 1.0) : c == 3 ? vec2(-1.0, -1.0) : c == 4 ? vec2(1.0, 1.0) : vec2(-1.0, 1.0);
  vCorner = corner;
  float fid = float(id);
  vec3 seed = vec3(h1(fid * 1.37 + 0.11), h1(fid * 3.11 + 0.73), h1(fid * 5.31 + 0.37));
  float pick = h1(fid * 7.77 + 0.5);
  float speedVar = 0.82 + 0.36 * h1(fid * 9.13);
  vec3 vel = uVel * speedVar;
  vec3 size = vec3(2.0 * uBox, 2.0 * uBox, uHeight);
  vec3 p = seed * size + vel * uTime;
  if (uKind > 0.5) p.xy += vec2(sin(uTime * 1.3 + fid), cos(uTime * 1.1 + fid * 1.7)) * 0.5;
  vec3 base = uCenter - vec3(uBox, uBox, uHeight * 0.5);
  vec3 world = base + mod(p - base, size);
  float present = pick < uPresence ? 1.0 : 0.0;
  for (int i = 0; i < ${MAX_VOLUMES}; i++) {
    if (i >= uVolumeCount) break;
    if (all(greaterThanEqual(world, uVolMin[i].xyz)) && all(lessThanEqual(world, uVolMax[i].xyz)) && pick < uVolRain[i].x) present = 1.0;
  }
  float dist = distance(world, uEye);
  float alpha = present * (1.0 - smoothstep(uBox * 0.55, uBox, distance(world.xy, uCenter.xy))) * smoothstep(0.4, 2.0, dist);
  alpha *= 1.0 - smoothstep(uHeight * 0.38, uHeight * 0.5, abs(world.z - uCenter.z));
  if (world.z < uGroundZ) alpha = 0.0;
  vec4 a = uViewProj * vec4(world, 1.0);
  if (alpha <= 0.0 || a.w < 0.2) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; return; }
  if (uKind < 0.5) {
    vec4 b = uViewProj * vec4(world - vel * 0.035, 1.0);
    if (b.w < 0.2) b = a;
    vec2 sa = a.xy / a.w;
    vec2 sb = b.xy / b.w;
    vec2 dir = (sb - sa) * uViewport;
    float len = length(dir);
    dir = len > 1e-3 ? dir / len : vec2(0.0, 1.0);
    vec2 perp = vec2(-dir.y, dir.x);
    float widthPx = max(0.9, 0.012 * uFocal / a.w);
    alpha *= min(1.0, 0.012 * uFocal / a.w / 0.9 + 0.35);
    vec4 pos = corner.y < 0.0 ? a : b;
    pos.xy += perp * corner.x * widthPx / uViewport * pos.w;
    gl_Position = pos;
  } else {
    float px = max(1.6, 0.028 * uFocal / a.w);
    alpha *= min(1.0, 0.028 * uFocal / a.w / 1.6 + 0.3);
    a.xy += corner * px / uViewport * a.w;
    gl_Position = a;
  }
  vAlpha = alpha;
}`;

const PARTICLE_FS = `
precision highp float;
in vec2 vCorner;
in float vAlpha;
uniform vec4 uColor;
uniform float uKind;
out vec4 outColor;
void main() {
  float a = uKind > 0.5 ? smoothstep(1.0, 0.25, length(vCorner)) : (1.0 - abs(vCorner.x)) * smoothstep(-1.0, -0.4, vCorner.y);
  outColor = vec4(uColor.rgb, uColor.a * vAlpha * a);
}`;

// Glow sprites at lamp anchors (11-float template: anchor xyz, corner xy + kind, rgba, part unused).
// kind 0 headlamp (facing), 1 tail/brake (facing back), 2 street lamp (omni).
const GLOW_VS = `
in vec3 aPos;
in vec3 aNormal;
in vec4 aColor;
in vec4 iPose;
in vec4 iDims;
in vec4 iColor;
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform vec2 uViewport;
uniform float uFocal;
uniform float uHeadOn;
uniform float uNightV;
out vec2 vCorner;
out vec3 vTint;
void main() {
  int flags = int(iColor.a + 0.5);
  int kind = int(aNormal.z + 0.5);
  vec3 local = aPos * iDims.xyz;
  float cy = cos(iPose.w), sy = sin(iPose.w);
  vec3 world = vec3(cy * local.x - sy * local.y, sy * local.x + cy * local.y, local.z) + iPose.xyz;
  vec3 toEye = uEye - world;
  float dist = length(toEye);
  vec3 fwd = vec3(cy, sy, 0.0);
  float facing = dot(fwd, toEye / max(dist, 1e-3));
  float intensity = 0.0;
  float size = 0.45;
  if (kind == 0) { intensity = uHeadOn * smoothstep(-0.15, 0.6, facing); size = 0.55; }
  else if (kind == 1) { bool braking = (flags & 1) != 0; intensity = (uHeadOn * 0.45 + (braking ? 0.9 : 0.0)) * smoothstep(-0.15, 0.6, -facing); size = braking ? 0.42 : 0.3; }
  else { intensity = uNightV; size = 1.6; }
  if ((flags & 8) != 0) intensity *= 0.4;
  world += toEye / max(dist, 1e-3) * 0.35;
  vec4 clip = uViewProj * vec4(world, 1.0);
  if (intensity < 0.02 || clip.w < 0.3) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCorner = vec2(0.0); vTint = vec3(0.0); return; }
  float px = size * uFocal / clip.w;
  float minPx = kind == 2 ? 3.0 : 2.2;
  float boost = px < minPx ? px / minPx : 1.0;
  px = max(px, minPx);
  clip.xy += aNormal.xy * px / uViewport * clip.w;
  clip.z -= 0.002 * clip.w;
  gl_Position = clip;
  vCorner = aNormal.xy;
  vTint = aColor.rgb * intensity * mix(0.55, 1.0, boost);
}`;

const GLOW_FS = `
precision mediump float;
in vec2 vCorner;
in vec3 vTint;
out vec4 outColor;
void main() {
  float r2 = dot(vCorner, vCorner);
  float g = exp(-r2 * 5.0) * 0.85 + exp(-r2 * 40.0) * 0.6;
  outColor = vec4(vTint * g, 1.0);
}`;

const LINE_VS = `
in vec3 aPos;
in vec4 aColor;
uniform mat4 uViewProj;
out vec4 vColor;
void main() { vColor = aColor; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

const LINE_FS = `
precision highp float;
in vec4 vColor;
out vec4 outColor;
void main() { outColor = vColor; }`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function program(gl, vs, fs, defines = []) {
  const header = `#version 300 es\n${defines.map(name => `#define ${name}\n`).join("")}`;
  const handle = gl.createProgram();
  gl.attachShader(handle, compile(gl, gl.VERTEX_SHADER, header + vs));
  gl.attachShader(handle, compile(gl, gl.FRAGMENT_SHADER, header + fs));
  for (const [name, location] of Object.entries(LOC)) gl.bindAttribLocation(handle, location, name);
  gl.linkProgram(handle);
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(handle));
  const uniforms = {};
  const count = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const { name } = gl.getActiveUniform(handle, i);
    uniforms[name.replace(/\[0\]$/, "")] = gl.getUniformLocation(handle, name);
  }
  const attributes = {};
  const attributeCount = gl.getProgramParameter(handle, gl.ACTIVE_ATTRIBUTES);
  for (let i = 0; i < attributeCount; i++) {
    const { name } = gl.getActiveAttrib(handle, i);
    attributes[name] = gl.getAttribLocation(handle, name);
  }
  return { handle, uniforms, attributes };
}

export class Programs {
  constructor(gl) {
    this.gl = gl;
    this.static = program(gl, STATIC_VS, STATIC_FS);
    this.agent = program(gl, AGENT_VS, AGENT_FS);
    this.line = program(gl, LINE_VS, LINE_FS);
    this.particle = program(gl, PARTICLE_VS, PARTICLE_FS);
    this.realism = null;
  }

  // Realistic variants are compiled on first use; a failure leaves the default renderer intact.
  ensureRealism() {
    if (this.realism) return this.realism;
    const gl = this.gl;
    this.realism = {
      static: program(gl, STATIC_VS, STATIC_FS, ["REALISM"]),
      agent: program(gl, AGENT_VS, AGENT_FS, ["REALISM"]),
      depthStatic: program(gl, DEPTH_STATIC_VS, DEPTH_FS),
      depthAgent: program(gl, AGENT_VS, DEPTH_FS),
      sky: program(gl, SKY_VS, SKY_FS),
      glow: program(gl, GLOW_VS, GLOW_FS),
    };
    return this.realism;
  }
}

function bindTemplateLayout(gl, buffer) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const bytes = 11 * 4;
  gl.enableVertexAttribArray(LOC.aPos);
  gl.vertexAttribPointer(LOC.aPos, 3, gl.FLOAT, false, bytes, 0);
  gl.enableVertexAttribArray(LOC.aNormal);
  gl.vertexAttribPointer(LOC.aNormal, 3, gl.FLOAT, false, bytes, 12);
  gl.enableVertexAttribArray(LOC.aColor);
  gl.vertexAttribPointer(LOC.aColor, 4, gl.FLOAT, false, bytes, 24);
  gl.enableVertexAttribArray(LOC.aPart);
  gl.vertexAttribPointer(LOC.aPart, 1, gl.FLOAT, false, bytes, 40);
}

function bindInstanceLayout(gl, buffer) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const instanceBytes = 16 * 4;
  for (const [name, offset] of [["iPose", 0], ["iDims", 16], ["iColor", 32], ["iExtra", 48]]) {
    gl.enableVertexAttribArray(LOC[name]);
    gl.vertexAttribPointer(LOC[name], 4, gl.FLOAT, false, instanceBytes, offset);
    gl.vertexAttribDivisor(LOC[name], 1);
  }
}

// Static or per-frame mesh in the 10-float layout.
export class Mesh {
  constructor(gl, programs, dynamic = false) {
    this.gl = gl;
    this.vao = gl.createVertexArray();
    this.buffer = gl.createBuffer();
    this.count = 0;
    this.usage = dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const bytes = STRIDE * 4;
    gl.enableVertexAttribArray(LOC.aPos);
    gl.vertexAttribPointer(LOC.aPos, 3, gl.FLOAT, false, bytes, 0);
    gl.enableVertexAttribArray(LOC.aNormal);
    gl.vertexAttribPointer(LOC.aNormal, 3, gl.FLOAT, false, bytes, 12);
    gl.enableVertexAttribArray(LOC.aColor);
    gl.vertexAttribPointer(LOC.aColor, 4, gl.FLOAT, false, bytes, 24);
    gl.bindVertexArray(null);
  }

  upload(array) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, array, this.usage);
    this.count = array.length / STRIDE;
  }

  draw() {
    if (!this.count) return;
    const { gl } = this;
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, this.count);
  }

  // Draw a vertex range (used by chunked scenery meshes).
  drawRange(first, count) {
    if (count <= 0) return;
    const { gl } = this;
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, first, count);
  }

  dispose() {
    this.gl.deleteBuffer(this.buffer);
    this.gl.deleteVertexArray(this.vao);
  }
}

// One template model drawn many times. Template vertices: 10 floats + part = 11 floats.
export class InstancedModel {
  constructor(gl, programs, template) {
    this.gl = gl;
    this.vao = gl.createVertexArray();
    this.templateBuffer = gl.createBuffer();
    this.instanceBuffer = gl.createBuffer();
    this.vertexCount = template.length / 11;
    this.instances = 0;
    this.capacity = 0;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.templateBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, template, gl.STATIC_DRAW);
    bindTemplateLayout(gl, this.templateBuffer);
    bindInstanceLayout(gl, this.instanceBuffer);
    gl.bindVertexArray(null);
    this.glows = [];
  }

  upload(instanceData, count) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    // Grow the store geometrically and update in place, so steady frames do not reallocate GPU memory.
    if (count > this.capacity) {
      this.capacity = Math.max(64, Math.ceil(count * 1.5));
      gl.bufferData(gl.ARRAY_BUFFER, this.capacity * 64, gl.DYNAMIC_DRAW);
    }
    if (count) gl.bufferSubData(gl.ARRAY_BUFFER, 0, instanceData, 0, count * 16);
    this.instances = count;
  }

  draw() {
    if (!this.instances) return;
    const { gl } = this;
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.vertexCount, this.instances);
  }

  // A second template (e.g. glow sprites) drawn with this model's instance buffer.
  shareInstances(template) {
    const { gl } = this;
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, template, gl.STATIC_DRAW);
    bindTemplateLayout(gl, buffer);
    bindInstanceLayout(gl, this.instanceBuffer);
    gl.bindVertexArray(null);
    const view = {
      vertexCount: template.length / 11,
      draw: () => {
        if (!this.instances || !view.vertexCount) return;
        gl.bindVertexArray(vao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, view.vertexCount, this.instances);
      },
      dispose: () => { gl.deleteBuffer(buffer); gl.deleteVertexArray(vao); },
    };
    this.glows.push(view);
    return view;
  }

  dispose() {
    const { gl } = this;
    for (const view of this.glows) view.dispose();
    gl.deleteBuffer(this.templateBuffer);
    gl.deleteBuffer(this.instanceBuffer);
    gl.deleteVertexArray(this.vao);
  }
}

export class LineMesh {
  constructor(gl, programs) {
    this.gl = gl;
    this.vao = gl.createVertexArray();
    this.buffer = gl.createBuffer();
    this.count = 0;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(LOC.aPos);
    gl.vertexAttribPointer(LOC.aPos, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(LOC.aColor);
    gl.vertexAttribPointer(LOC.aColor, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
  }

  upload(array) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, array, gl.DYNAMIC_DRAW);
    this.count = array.length / 7;
  }

  draw() {
    if (!this.count) return;
    this.gl.bindVertexArray(this.vao);
    this.gl.drawArrays(this.gl.LINES, 0, this.count);
  }
}

// Depth texture render target for the sun shadow map (hardware 2x2 PCF via compare mode).
export class ShadowMap {
  constructor(gl) {
    this.gl = gl;
    this.size = 0;
    this.texture = null;
    this.framebuffer = gl.createFramebuffer();
    // A 1x1 compare-mode texture keeps the shadow sampler valid while shadows are off.
    this.dummy = this.createTexture(1);
  }

  createTexture(size) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    if (size === 1) {
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
      gl.clearDepth(1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fb);
    }
    return texture;
  }

  ensure(size) {
    if (size === this.size) return;
    const { gl } = this;
    if (this.texture) gl.deleteTexture(this.texture);
    this.size = size;
    this.texture = this.createTexture(size);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  begin() {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, this.size, this.size);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.6, 3.0);
  }

  end() {
    const { gl } = this;
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Bind the map (or the dummy) for sampling on the given texture unit.
  bind(unit, enabled) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, enabled && this.texture ? this.texture : this.dummy);
    gl.activeTexture(gl.TEXTURE0);
  }
}

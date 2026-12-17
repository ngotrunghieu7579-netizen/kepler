// Dust follows the elevation of the two linked stars. Only the
// store's explicit memory pairs generate a bridge.

import { useFrame } from "@react-three/fiber";
import type { RefObject } from "react";
import { useEffect, useMemo, useRef } from "react";
import * as T from "three";
import { readToken } from "../../theme/tokens";
import type { Lens } from "./camera";
import type { Body, Galaxy, Pair, Selection, Star } from "./dynamics";
import { contextual, hash, streamHeight } from "./dynamics";
export interface FrameState {
  time: RefObject<number>;
  lens: RefObject<Lens | null>;
  selected: Selection;
  focus: string | null;
}
interface FieldProps {
  scene: Galaxy;
  api: FrameState;
  lit: string | null;
}

export const palette = {
  void: readToken("galaxy-void"),
  fine: readToken("galaxy-fine"),
  pearl: readToken("galaxy-pearl"),
  ember: readToken("galaxy-ember"),
  stone: readToken("galaxy-stone"),
  frost: readToken("galaxy-frost"),
};
// Warm to cool photospheres. Each family has a surface highlight, a
// limb colour and a dimmer dust colour. The personal cloud uses sand.
const stellarPalette: [string, string, string][] = [
  [
    readToken("galaxy-star-blue-light"),
    readToken("galaxy-star-blue-rim"),
    readToken("galaxy-star-blue-dust"),
  ],
  [
    readToken("galaxy-star-ivory-light"),
    readToken("galaxy-star-ivory-rim"),
    readToken("galaxy-star-ivory-dust"),
  ],
  [
    readToken("galaxy-star-copper-light"),
    readToken("galaxy-star-copper-rim"),
    readToken("galaxy-star-copper-dust"),
  ],
  [readToken("galaxy-star-cloud-light"), readToken("galaxy-star-cloud-rim"), palette.ember],
  [
    readToken("galaxy-star-silver-light"),
    readToken("galaxy-star-silver-rim"),
    readToken("galaxy-star-silver-dust"),
  ],
  [
    readToken("galaxy-star-peach-light"),
    readToken("galaxy-star-peach-rim"),
    readToken("galaxy-star-peach-dust"),
  ],
  [
    readToken("galaxy-star-white-light"),
    readToken("galaxy-star-white-rim"),
    readToken("galaxy-star-white-dust"),
  ],
  [
    readToken("galaxy-star-sand-light"),
    readToken("galaxy-star-sand-rim"),
    readToken("galaxy-star-sand-dust"),
  ],
];
export const pigment = (token: string) => new T.Color(token).convertLinearToSRGB();
export const stellarColors = (s: Star) =>
  stellarPalette[s.projectId === null ? 3 : s.i % 8 === 3 ? 6 : s.i % 8]!;

// Material colour comes mostly from the terrain, with a little of the
// host star in the reflected highlights. Moons share a muted stone ramp.
const surfaces: [string, string, string][] = [
  [
    readToken("galaxy-surface-ocean-dark"),
    readToken("galaxy-surface-ocean-mid"),
    readToken("galaxy-surface-ocean-light"),
  ],
  [
    readToken("galaxy-surface-sand-dark"),
    readToken("galaxy-surface-sand-mid"),
    readToken("galaxy-surface-sand-light"),
  ],
  [
    readToken("galaxy-surface-clay-dark"),
    readToken("galaxy-surface-clay-mid"),
    readToken("galaxy-surface-clay-light"),
  ],
  [
    readToken("galaxy-surface-slate-dark"),
    readToken("galaxy-surface-slate-mid"),
    readToken("galaxy-surface-slate-light"),
  ],
  [
    readToken("galaxy-surface-ochre-dark"),
    readToken("galaxy-surface-ochre-mid"),
    readToken("galaxy-surface-ochre-light"),
  ],
  [
    readToken("galaxy-surface-ash-dark"),
    readToken("galaxy-surface-ash-mid"),
    readToken("galaxy-surface-ash-light"),
  ],
];
export function shades(s: Star, kind: number, moon: boolean): [T.Color, T.Color, T.Color, T.Color] {
  const [hot, rim, dust] = stellarColors(s).map(pigment) as [T.Color, T.Color, T.Color];
  const [ink, mid, high] = (
    moon
      ? [readToken("galaxy-moon-dark"), readToken("galaxy-moon-mid"), palette.stone]
      : surfaces[kind]!
  ).map(pigment) as [T.Color, T.Color, T.Color];
  return [
    ink,
    mid.lerp(dust, moon ? 0.065 : 0.2),
    high.lerp(rim, moon ? 0.09 : 0.27),
    pigment(palette.frost).lerp(hot, 0.29),
  ];
}

function random(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function noiseTile() {
  const rand = random(1968);
  const t = new T.DataTexture(
    Uint8Array.from({ length: 256 * 256 }, () => rand() * 255),
    256,
    256,
    T.RedFormat,
  );
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.magFilter = t.minFilter = T.LinearFilter;
  t.needsUpdate = true;
  return t;
}

function density(scene: Galaxy) {
  // Bake the cluster at its reference epoch. Rotate the single group with
  // the stellar coordinates, so even late texture loads line up with stars.
  const atHome = (n: Body) => ({ ...n, x: n.homeX, z: n.homeZ });
  const roots = scene.roots.map(atHome);
  const half = Math.max(1100, ...roots.map((n) => Math.max(Math.abs(n.x), Math.abs(n.z)) + 830));
  const span = 2 * half;
  const w = span,
    h = span;
  const field = document.createElement("canvas");
  // Leave room outside the viewport for light from stars near the margin.
  const dpr = Math.min(1, 1800 / Math.max(w, h));
  field.width = Math.ceil(w * dpr);
  field.height = Math.ceil(h * dpr);
  const ctx = field.getContext("2d", { alpha: false })!;
  ctx.scale(field.width / w, field.height / h);
  ctx.translate(w / 2, h / 2);
  ctx.globalCompositeOperation = "lighter";
  const stamps = new Map<string, HTMLCanvasElement>();
  function mist(x: number, y: number, r: number, color: string, power: number) {
    if (!stamps.has(color)) {
      const stamp = document.createElement("canvas");
      stamp.width = stamp.height = 128;
      const c = stamp.getContext("2d")!;
      const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
      g.addColorStop(0, color);
      g.addColorStop(0.28, color + "9c");
      g.addColorStop(0.61, color + "30");
      g.addColorStop(1, color + "00");
      c.fillStyle = g;
      c.fillRect(0, 0, 128, 128);
      stamps.set(color, stamp);
    }
    ctx.globalAlpha = power;
    ctx.drawImage(stamps.get(color)!, x - r, y - r, 2 * r, 2 * r);
  }

  const particles: number[] = [],
    tints: number[] = [],
    grain: number[] = [],
    links: number[] = [];
  const ink = new Map<string, T.Color>();
  function emit(
    x: number,
    y: number,
    z: number,
    color: string,
    size: number,
    alpha: number,
    a: number,
    b: number,
  ) {
    if (!ink.has(color)) ink.set(color, pigment(color));
    const rgb = ink.get(color)!;
    particles.push(x, y, z);
    tints.push(rgb.r, rgb.g, rgb.b);
    grain.push(size, alpha);
    links.push(a, b);
  }
  for (const n of roots) {
    const color = stellarColors(n.star)[2],
      j = n.star.i;
    const rand = random(41400 + 937 * j);
    if (n.core) {
      mist(0, 0, 490, palette.ember, 0.115);
      mist(0, 0, 178, palette.ember, 0.28);
      mist(0, 0, 81, stellarPalette[3]![0], 0.3);
      continue;
    }
    mist(n.x, n.z, 614, color, 0.118);
    mist(n.x, n.z, 220, color, 0.138);
    for (let i = 0; i < Math.min(3900, 37800 / scene.roots.length); i++) {
      const a = rand() * 6.283,
        r = 12 + 420 * rand() ** 1.95;
      const t = rand() ** 6;
      emit(
        n.x + Math.cos(a) * r,
        n.homeY + (rand() - 0.5) * 53,
        n.z + Math.sin(a) * r,
        rand() < 0.4 ? palette.pearl : color,
        0.77 + 1.5 * t,
        (0.085 + 0.39 * t) * (1 - r / 450),
        j,
        j,
      );
    }
  }
  for (const { from, to, pairs } of scene.edges) {
    const a = atHome(from),
      b = atHome(to);
    const i = a.star.i,
      j = b.star.i,
      rand = random(i * 317 + j * 789 + 55);
    const dx = b.x - a.x,
      dz = b.z - a.z,
      len = Math.hypot(dx, dz);
    const tone = stellarColors(a.star)[2],
      end = stellarColors(b.star)[2];
    const bend = (rand() < 0.5 ? -1 : 1) * (0.069 + rand() * 0.106) * len;
    const phase = rand() * 6.283;
    const width = Math.min(92, len * 0.102);
    const gain = Math.min(1.35, 0.88 + 0.105 * pairs.length);
    const count = Math.floor(
      Math.min(len, 1180) * 13 * gain * Math.min(1, Math.sqrt(7 / scene.roots.length)),
    );
    for (let k = 0; k < count; k++) {
      const t = rand(),
        s = Math.sin(t * Math.PI);
      const wave = phase + t * 8;
      const ridge = rand() < 0.6 ? -1 : 1;
      const center =
        s * (bend + width * (0.32 * Math.sin(wave) + ridge * 0.33 * Math.sin(wave * 0.58)));
      const thickness =
        width * (0.16 + rand() ** 2 * 1.6) * (0.41 + 0.74 * Math.sin(wave * 0.85) ** 2);
      const dy = center + thickness * (rand() + rand() + rand() - 1.5) * 2;
      const x = a.x + t * dx - (dy * dz) / len,
        z = a.z + t * dz + (dy * dx) / len;
      const bright = rand() ** 6,
        color = rand() < t ? end : tone;
      if (k < 74) mist(x, z, width * (1.16 + 1.4 * rand()), color, 0.015 * gain);
      emit(
        x,
        streamHeight(a, b, t) +
          s * (Math.sin(wave) * width * 0.22 + (rand() - 0.5) * thickness * 0.96),
        z,
        rand() < 0.39 ? palette.fine : color,
        0.72 + rand() * 0.72 + bright * 0.69,
        (0.094 + bright * 0.37) * gain,
        i,
        j,
      );
    }
  }
  const map = new T.CanvasTexture(field);
  const geometry = new T.BufferGeometry();
  for (const [name, data, size] of [
    ["position", particles, 3],
    ["pigment", tints, 3],
    ["grain", grain, 2],
    ["links", links, 2],
  ] as const) {
    geometry.setAttribute(name, new T.Float32BufferAttribute(data, size));
  }
  // Bend the diffuse light along the same stellar heights as the grains.
  // Cache a coarse grid once instead of rebuilding a texture during a drag.
  const sheet = new T.PlaneGeometry(span, span, 64, 64);
  const p = sheet.attributes.position!;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      z = -p.getY(i);
    let weight = 0,
      height = 0;
    for (const n of roots) {
      const w = 1 / ((x - n.x) ** 2 + (z - n.z) ** 2 + 150 ** 2) ** 2;
      weight += w;
      height += w * n.homeY;
    }
    p.setZ(i, weight ? height / weight : 0);
  }
  return { map, geometry, sheet, span };
}
const skyVertex = `
  varying vec2 uv0;
  uniform float relief;
  void main(){ uv0=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position.xy,position.z*relief,1.); }
`;
const skyFragment = `
  varying vec2 uv0;
  uniform vec2 bounds;
  uniform float zoom;
  uniform sampler2D field;
  uniform sampler2D seeds;
  uniform vec3 base;
  float noise2(vec2 p){
    vec2 g=floor(p),f=fract(p);
    return texture2D(seeds,(g+f*f*(3.-2.*f)+.5)/256.).r;
  }
  float fb(vec2 p){
    float a=.56, sum=0.;
    for(int i=0;i<6;i++){
      sum+=a*(noise2(p)-.5);
      p=mat2(1.59,1.28,-1.28,1.59)*p+13.41;
      a*=.54;
    }
    return sum;
  }
  void main(){
    vec2 p=(uv0-.5)*bounds*.47;
    vec2 uv=uv0;
    vec2 w=vec2(fb(p*.007+22.),fb(p*.007-30.));
    float cl=fb(p*.029+w*1.1);
    float dust=fb(p*.097+w*1.6+cl);
    vec2 d=(w*28.+cl*7.+dust*3.)/(bounds*2.);
    vec3 wide=texture2D(field,uv+d).rgb;
    vec3 narrow=texture2D(field,uv+d*.18).rgb;
    float gain=.62+cl*.81+dust*.42+w.x*.56;
    float atten=mix(.47,.13,smoothstep(.55,4.,zoom));
    vec3 color=mix(narrow,wide,.72)*max(.23,gain)*atten;
    float edge=1.-.24*smoothstep(.35,.76,length(uv0-.5));
    float dith=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
    gl_FragColor=vec4((color*edge+dith*.005)* (1.-smoothstep(.42,.50,max(abs(uv0.x-.5),abs(uv0.y-.5)))),1.);
  }
`;
const grainsVertex = `
  attribute vec2 links;
  attribute vec2 grain;
  attribute vec3 pigment;
  uniform float focusId;
  uniform float relief;
  uniform float rangeToFocus;
  uniform float clock;
  uniform float zoom;
  uniform float dpr;
  varying vec3 radiance;
  void main(){
    vec3 grainPos=position;
    // Low-amplitude movement belongs only to the fine grains.
    grainPos.y=relief*(position.y+sin(clock*.082+position.x*.032+position.z*.018)*grain.x*2.7);
    vec4 cameraPos=modelViewMatrix*vec4(grainPos,1.);
    vec4 p=projectionMatrix*cameraPos;
    float fade=1.-.33*min(1.,relief)*smoothstep(1.,1.45,-cameraPos.z/rangeToFocus);
    gl_Position=p;
    float activeBranch=1.-step(.25,min(abs(links.x-focusId),abs(links.y-focusId)));
    float size=clamp(grain.x*pow(zoom*1.7,.26),1.,4.);
    gl_PointSize=dpr*size;
    radiance=pigment*grain.y*fade*(.94+activeBranch*.36)*(1.-.96*smoothstep(.5,2.85,zoom));
  }
`;
const grainsFragment = `
  varying vec3 radiance;
  void main(){
    vec2 p=gl_PointCoord*2.-1.;
    float d=dot(p,p);
    gl_FragColor=vec4(radiance*(exp(-d*3.1)+.14*exp(-d*1.2)),1.);
  }
`;

// A granular nucleus instead of a fourth photosphere. The bright centre
// resolves into warm knots and gently winding, sparse outer arms.
function PersonalCloud({ core, api, scene }: Omit<FieldProps, "lit"> & { core: Body }) {
  const shader = useRef<T.ShaderMaterial>(null!);
  const geometry = useMemo(() => {
    const rand = random(84715);
    const geo = new T.BufferGeometry(),
      pos: number[] = [],
      light: number[] = [],
      data: number[] = [];
    const hot = pigment(stellarPalette[3]![0]),
      gold = pigment(palette.ember),
      silver = pigment(palette.pearl);
    const population = 14800 + Math.min(7000, core.star.memories.length * 300);
    for (let i = 0; i < population; i++) {
      const centre = rand() < 0.21;
      const u = rand();
      const r = centre ? 2 + 63 * u ** 0.78 : 15 + 227 * u ** 1.13;
      const spread = rand() + rand() + rand() - 1.5;
      const phase =
        rand() < 0.21
          ? rand() * Math.PI * 2
          : (i % 3) * 2.0944 + 2.29 * Math.log(1 + r * 0.035) + spread * 0.5;
      const height =
        (rand() + rand() + rand() - 1.5) * (centre ? 52 : 8 + 36 * Math.exp(-r * 0.021));
      const mix = rand();
      const color = hot.clone().lerp(gold, Math.min(0.94, r * 0.01 + mix * 0.45));
      if (mix < 0.25) color.lerp(silver, 0.5 + rand() * 0.45);
      const sparkle = rand() ** 8;
      const density = centre ? 0.104 : 0.046 + 0.245 * (1 - r / 245) ** 1.32;
      pos.push(r * Math.cos(phase), height, r * Math.sin(phase));
      light.push(color.r, color.g, color.b);
      data.push(
        0.64 + 0.63 * rand() + 1.47 * sparkle,
        density * (0.38 + 0.96 * rand() + 1.4 * sparkle),
      );
    }
    geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    geo.setAttribute("pigment", new T.Float32BufferAttribute(light, 3));
    geo.setAttribute("grain", new T.Float32BufferAttribute(data, 2));
    return geo;
  }, [core]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const uniforms = useMemo(
    () => ({ relief: { value: 1 }, scale: { value: 1 }, dpr: { value: 1 }, clock: { value: 0 } }),
    [],
  );
  useFrame(({ gl }) => {
    const u = shader.current.uniforms;
    u.clock!.value = api.time.current;
    u.relief!.value = scene.relief;
    u.scale!.value = core.scale;
    u.dpr!.value = gl.getPixelRatio();
  });
  return (
    <points geometry={geometry} renderOrder={-40} frustumCulled={false}>
      <shaderMaterial
        ref={shader}
        uniforms={uniforms}
        transparent
        blending={T.AdditiveBlending}
        depthWrite={false}
        vertexShader={`
      attribute vec3 pigment;
      attribute vec2 grain;
      uniform float relief;
      uniform float scale;
      uniform float dpr;
      uniform float clock;
      varying vec3 radiance;
      void main(){
        float r=length(position.xz);
        float a=clock*(.0042+.021*exp(-r*.034));
        vec3 p=position;
        p.y*=relief;
        p.xz=mat2(cos(a),sin(a),-sin(a),cos(a))*p.xz;
        p.xz*=1.+.26*(1.-smoothstep(.2,.8,scale));
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
        float z=clamp(scale,.1,12.);
        gl_PointSize=dpr*clamp(grain.x*pow(z*2.7,.4),1.,4.);
        float strength=.49+.43*smoothstep(.21,.76,z);
        float falloff=1.-.78*smoothstep(1.7,7.5,z);
        radiance=pigment*grain.y*strength*falloff;
      }`}
        fragmentShader={grainsFragment}
      />
    </points>
  );
}

// A distant shell of very fine dust. This is a separate, non-interactive
// layer, with enough parallax to stay in the scene when the camera moves.
// It never connects projects or represents a memory.
function BackgroundDust({ api }: { api: FrameState }) {
  const shader = useRef<T.ShaderMaterial>(null!);
  const geo = useMemo(() => {
    const rand = random(622304);
    const count = 63000;
    const xyz = new Float32Array(count * 3),
      grain = new Float32Array(count * 2),
      rgb = new Float32Array(count * 3);
    const tones = [palette.fine, palette.pearl, palette.stone].map(pigment);
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2;
      const height = rand() * 2 - 1;
      const r = Math.sqrt(1 - height * height);
      const distance = 27500 + rand() * 38000;
      xyz.set([r * Math.cos(a) * distance, height * distance, r * Math.sin(a) * distance], 3 * i);
      // Broad, uneven density without a painted backdrop or smoke.
      const cloud =
        0.71 + 0.18 * Math.sin(a * 7 + height * 6) + 0.11 * Math.sin(20 * height + a * 14);
      const bright = rand() ** 8;
      grain.set(
        [0.68 + rand() * 0.82 + bright * 0.92, cloud * (0.056 + rand() * 0.132 + bright * 0.31)],
        2 * i,
      );
      const color = tones[Math.floor(rand() * tones.length)]!;
      color.toArray(rgb, 3 * i);
    }
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position", new T.BufferAttribute(xyz, 3));
    geometry.setAttribute("grain", new T.BufferAttribute(grain, 2));
    geometry.setAttribute("pigment", new T.BufferAttribute(rgb, 3));
    return geometry;
  }, []);
  const uniforms = useMemo(
    () => ({ dpr: { value: 1 }, strength: { value: 1 }, centre: { value: new T.Vector3() } }),
    [],
  );
  useEffect(() => () => geo.dispose(), [geo]);
  useFrame(({ gl, camera }) => {
    const lens = api.lens.current!;
    const u = shader.current.uniforms;
    u.dpr!.value = gl.getPixelRatio();
    u.strength!.value = 1 - 0.46 * Math.min(1, lens.scale! / 12);
    // Keep an observer inside the dust shell at every zoom level.
    u.centre!.value.copy(camera.position).multiplyScalar(0.64);
  });
  return (
    <points geometry={geo} renderOrder={-120} frustumCulled={false}>
      <shaderMaterial
        ref={shader}
        uniforms={uniforms}
        transparent
        blending={T.AdditiveBlending}
        depthWrite={false}
        vertexShader={`
      attribute vec2 grain;
      attribute vec3 pigment;
      uniform float strength;
      uniform float dpr;
      uniform vec3 centre;
      varying vec3 radiance;
      void main(){
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position+centre,1.);
        gl_PointSize=dpr*max(1.,grain.x);
        radiance=pigment*grain.y*strength;
      }`}
        fragmentShader={grainsFragment}
      />
    </points>
  );
}

function Dust({ scene, lit, api }: FieldProps) {
  const disc = useRef<T.Group>(null!);
  const backdrop = useRef<T.ShaderMaterial>(null!),
    grains = useRef<T.ShaderMaterial>(null!);
  const { map, geometry, sheet, span } = useMemo(() => density(scene), [scene]);
  const seeds = useMemo(noiseTile, []);
  const uniforms = useMemo(
    () => ({
      field: { value: map },
      seeds: { value: seeds },
      bounds: { value: new T.Vector2(span, span) },
      focusId: { value: -1 },
      relief: { value: 1 },
      clock: { value: 0 },
      rangeToFocus: { value: 1 },
      zoom: { value: 1 },
      dpr: { value: 1 },
    }),
    [map, seeds, span],
  );
  useEffect(
    () => () => {
      map.dispose();
      geometry.dispose();
      sheet.dispose();
    },
    [map, geometry, sheet],
  );
  useEffect(() => () => seeds.dispose(), [seeds]);
  useFrame(({ gl }) => {
    disc.current.rotation.y = -scene.turn;
    const z = api.lens.current!.scale!;
    backdrop.current.uniforms.zoom!.value = z;
    backdrop.current.uniforms.relief!.value = scene.relief;
    const u = grains.current.uniforms;
    u.focusId!.value = scene.byId.get(lit ?? "")?.star.i ?? -1;
    u.zoom!.value = z;
    u.clock!.value = api.time.current;
    u.relief!.value = scene.relief;
    u.rangeToFocus!.value = api.lens.current!.d;
    u.dpr!.value = gl.getPixelRatio();
  });
  return (
    <group ref={disc}>
      {scene.core && <PersonalCloud core={scene.core} api={api} scene={scene} />}
      <mesh rotation-x={-Math.PI / 2} position-y={-2} renderOrder={-100} geometry={sheet}>
        <shaderMaterial
          ref={backdrop}
          uniforms={uniforms}
          transparent
          blending={T.AdditiveBlending}
          depthWrite={false}
          vertexShader={skyVertex}
          fragmentShader={skyFragment}
        />
      </mesh>
      <points frustumCulled={false} geometry={geometry} renderOrder={-80}>
        <shaderMaterial
          ref={grains}
          uniforms={uniforms}
          transparent
          blending={T.AdditiveBlending}
          depthWrite={false}
          vertexShader={grainsVertex}
          fragmentShader={grainsFragment}
        />
      </points>
    </group>
  );
}

// Extra streams appear only in context. Their endpoints are the two
// selected memories or the two topic owners of a saved relationship.
function Filaments({ edges, api, scene }: Omit<FieldProps, "lit"> & { edges: Pair[] }) {
  const points = useMemo(() => {
    const rnd = random(451);
    const per = Array.isArray(api.selected) ? 1950 : 560,
      geo = new T.BufferGeometry();
    const pos = new T.BufferAttribute(new Float32Array(3 * edges.length * per), 3).setUsage(
      T.DynamicDrawUsage,
    );
    const color = new T.BufferAttribute(new Float32Array(3 * edges.length * per), 3);
    const samples: { edge: Pair; t: number; k: number; rise: number }[] = [];
    for (const edge of edges) {
      const tone = pigment(stellarColors(edge.from.star)[1]);
      for (let j = 0; j < per; j++) {
        const t = rnd(),
          i = samples.length,
          glow = 0.058 + rnd() ** 4 * 0.52;
        const hue = tone.clone().lerp(pigment(palette.fine), rnd());
        color.setXYZ(i, hue.r * glow, hue.g * glow, hue.b * glow);
        samples.push({
          edge,
          t,
          k: Math.sin(t * Math.PI) * (0.108 + (rnd() + rnd() - 1) * 0.063),
          rise: rnd() - 0.5,
        });
      }
    }
    geo.setAttribute("position", pos);
    geo.setAttribute("color", color);
    return { geo, samples, pos };
  }, [edges, api.selected]);
  useEffect(() => () => points.geo.dispose(), [points]);
  const material = useRef<T.PointsMaterial>(null!);
  useFrame(() => {
    const { samples, pos } = points;
    material.current.size = Array.isArray(api.selected) ? 1.65 : 1.24;
    material.current.opacity = Array.isArray(api.selected)
      ? 1
      : Math.min(0.62, api.lens.current!.scale! * 0.41);
    for (let i = 0; i < samples.length; i++) {
      const {
        edge: { from: a, to: b },
        k,
        t,
        rise,
      } = samples[i]!;
      const dx = b.x - a.x,
        dz = b.z - a.z;
      pos.setXYZ(
        i,
        a.x + t * dx - k * dz,
        a.y + (b.y - a.y) * t + rise * k * 6 * scene.relief,
        a.z + t * dz + k * dx,
      );
    }
    pos.needsUpdate = true;
  });
  return (
    <points geometry={points.geo} frustumCulled={false}>
      <pointsMaterial
        ref={material}
        sizeAttenuation={false}
        vertexColors
        transparent
        depthWrite={false}
        blending={T.AdditiveBlending}
      />
    </points>
  );
}

const vertex = `
  attribute vec4 info;
  attribute vec3 tint;
  varying vec4 style;
  varying vec3 hue;
  uniform float dpr;
  uniform float zoom;
  void main(){
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    style=info;
    hue=tint;
    float px=info.x;
    float diameter=info.w<.5?clamp(px,.85,2.4):max(info.w<1.5?2.45:1.75,2.*px);
    gl_PointSize=dpr*diameter;
    if(info.y<.001)gl_Position=vec4(3.,3.,3.,1.);
  }`;
const fragment = `
  varying vec4 style;
  varying vec3 hue;
  void main(){
    vec2 p=gl_PointCoord*2.-1.;
    float d=length(p);
    if(d>1.)discard;
    if(style.w<.5){
      gl_FragColor=vec4(hue,style.y*exp(-d*d*3.1));
      return;
    }
    vec3 n=vec3(p,sqrt(max(0.,1.-d*d)));
    float mu=dot(n,normalize(vec3(cos(style.z),sin(style.z),.38)));
    float light=.315+.64*smoothstep(-.4,.9,mu)+.08*(1.-n.z);
    if(style.w>2.5)light*=.84+.16*cos(p.x*3.+p.y*6.);
    gl_FragColor=vec4(hue*light*max(1.,style.y),min(1.,style.y)*(1.-smoothstep(.73,1.,d)));
  }`;

function makeBatch(scene: Galaxy) {
  const particles: ({ n: Body; tint: T.Color } & (
    | { object: true }
    | {
        object?: false;
        belt: true;
        phase: number;
        a: number;
        rate: number;
        size: number;
        brightness: number;
      }
  ))[] = [];
  for (const n of scene.nodes) {
    // At thumbnail size shade the same material as the corresponding mesh.
    const moon = n.type !== "topic";
    const kind = moon ? -1 : (n.topic!.slot + n.star.i * 3) % surfaces.length;
    const [, mid, high] = shades(n.star, kind, moon);
    const tint = mid.lerp(high, 0.65);
    if (n.type !== "star") particles.push({ n, tint, object: true });
    if (!n.belt) continue;
    // Fine gravel is decorative. Only the larger irregular stones are memories.
    const beltCount = scene.roots.length > 12 ? 180 : 510;
    for (let j = 0; j < beltCount; j++) {
      const a = n.belt.a + n.belt.zone * (hash("track" + j) * 2 - 1);
      particles.push({
        n,
        belt: true,
        tint,
        phase: j * 2.39996323,
        a,
        rate: ((2 * Math.PI) / n.belt.speed) * (n.belt.a / a) ** 1.5,
        size: 0.84 + hash("size" + j) ** 3 * 1.62,
        brightness: 0.19 + 0.59 * hash("value" + j) ** 2,
      });
    }
  }
  const geo = new T.BufferGeometry(),
    len = particles.length;
  const p = new T.BufferAttribute(new Float32Array(3 * len), 3).setUsage(T.DynamicDrawUsage);
  const param = new T.BufferAttribute(new Float32Array(4 * len), 4).setUsage(T.DynamicDrawUsage);
  const rgb = new T.BufferAttribute(new Float32Array(3 * len), 3);
  for (const [i, { tint }] of particles.entries()) rgb.setXYZ(i, tint.r, tint.g, tint.b);
  geo.setAttribute("position", p);
  geo.setAttribute("tint", rgb);
  geo.setAttribute("info", param);
  return { particles, geo, p, param };
}

export function FieldLight({ scene, api, lit }: FieldProps) {
  const batch = useMemo(() => makeBatch(scene), [scene]);
  const shader = useRef<T.ShaderMaterial>(null!);
  const uniforms = useMemo(() => ({ zoom: { value: 1 }, dpr: { value: 1 } }), []);
  const selected = api.selected;
  const target = scene.byId.get(lit ?? "");
  const hoveredTopic = target?.type === "topic" && target.star.id === api.focus ? target.id : null;
  const edges = useMemo(
    () => contextual(scene, api.focus, hoveredTopic, selected),
    [scene, api.focus, hoveredTopic, selected],
  );
  useEffect(() => () => batch.geo.dispose(), [batch]);
  useFrame(({ gl }) => {
    const { particles, p, param } = batch;
    const time = api.time.current,
      z = api.lens.current!.scale!;
    shader.current.uniforms.dpr!.value = gl.getPixelRatio();
    shader.current.uniforms.zoom!.value = z;
    for (let i = 0; i < particles.length; i++) {
      const q = particles[i]!,
        n = q.n;
      let x = n.x,
        y = n.y,
        depth = n.z;
      const active = lit === n.id || lit === n.parent?.id;
      if (q.object) {
        const type = n.type === "topic" ? 1 : n.type === "moon" ? 2 : 3;
        const strength = active ? 1.17 : type === 3 ? 1.12 : 1.02;
        const angle = Math.atan2(n.root.sy - n.sy, n.root.sx - n.sx);
        param.setXYZW(
          i,
          n.px,
          n.mesh || n.culled ? 0 : strength * n.opacity * (1 - 0.26 * n.haze),
          angle,
          type,
        );
      } else {
        if (n.scale < 0.45 || n.depth < 0) {
          param.setXYZW(i, 0, 0, 0, 0);
          continue;
        }
        const phase = q.phase + q.rate * time;
        const a = Math.cos(phase) * q.a,
          b = Math.sin(phase) * q.a;
        const plane = n.belt!.plane;
        x += a * plane.x[0] + b * plane.z[0];
        y += a * plane.x[1] + b * plane.z[1];
        depth += a * plane.x[2] + b * plane.z[2];
        const power = Math.min(1, Math.max(0, (n.scale - 0.45) * 1.28));
        param.setXYZW(i, q.size, q.brightness * power * 0.76, 0, 0);
      }
      p.setXYZ(i, x, y, depth);
    }
    p.needsUpdate = param.needsUpdate = true;
  });
  return (
    <>
      <BackgroundDust api={api} />
      {!api.focus && <Dust scene={scene} api={api} lit={lit} />}
      {api.focus && scene.core && <PersonalCloud core={scene.core} scene={scene} api={api} />}
      {edges.length > 0 && <Filaments edges={edges} api={api} scene={scene} />}
      <points frustumCulled={false} geometry={batch.geo} renderOrder={-10}>
        <shaderMaterial
          ref={shader}
          uniforms={uniforms}
          transparent
          blending={T.NormalBlending}
          depthWrite={false}
          vertexShader={vertex}
          fragmentShader={fragment}
        />
      </points>
    </>
  );
}

import { useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { AdditiveBlending, type InstancedMesh, Object3D } from "three";
import { readToken } from "../../theme/tokens";
import { useEffectiveTier } from "../quality-store";
import { focal } from "./camera";
import { type Galaxy, hash } from "./dynamics";
import { pigment } from "./Field";
import { fieldPoint, sequence } from "./system";

const grainVertex = `
 attribute vec3 traits;
 varying vec4 tint;
 uniform vec3 cool,warm;
 uniform float resolution;
 void main(){
   vec4 p=modelViewMatrix*vec4(position,1.);
   gl_Position=projectionMatrix*p;
   float light=1.-smoothstep(41.,159.,length(position));
   float scale=resolution/max(1.,-p.z);
   float size=traits.x*scale;
   gl_PointSize=clamp(size,1.,58.);
   float alpha=traits.y*min(1.,size)*smoothstep(10.,60.,-p.z);
   tint=vec4(mix(cool,warm,light)*(.72+light*.58+traits.z*.29),alpha);
 }`;
const grainFragment = `
 varying vec4 tint;
 void main(){
  vec2 p=gl_PointCoord*2.-1.;
  float mask=max(0.,1.-dot(p,p));
  gl_FragColor=vec4(tint.rgb,tint.a*mask*mask);
 }`;
const stoneVertex = `
 varying vec3 energy;
 uniform vec3 warm,cool;
 void main(){
   vec3 p=(instanceMatrix*vec4(position,1.)).xyz;
   vec3 n=normalize(transpose(inverse(mat3(instanceMatrix)))*normal);
   vec3 l=-normalize(p);
   float edge=1.-abs(dot(n,normalize(cameraPosition-p)));
   energy=mix(cool,warm,.45+.44*edge)*(.065+.89*max(0.,dot(l,n))+.18*edge);
   gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
 }`;
const stoneFragment = `
 varying vec3 energy;
 void main(){gl_FragColor=vec4(energy,1.);}`;

// A fixed sampling budget, independent of how many records are in the store.
// Diffuse and fine samples of the same volume share one draw call.
function distribution(scene: Galaxy, budget: number) {
  const root = scene.roots[0]!;
  const rand = sequence("matter/" + root.id);
  const phase = hash("tide/" + root.id) * Math.PI * 2;
  const spread = () => rand() + rand() + rand() - 1.5;
  const density = Math.min(1, Math.log2(root.star.memories.length + 1) / 9);
  const count = root.star.memories.length ? budget : 0;
  const positions = new Float32Array(count * 3),
    traits = new Float32Array(count * 3);
  // Home memories contribute density to a broad shared sheet. Secondary
  // references do not duplicate mass. A region never encloses its own planet.
  const regions = root.planets.filter((n) => n.topic!.list.length);
  const richness = 0.58 + 0.42 * density;
  const gain = (52000 / budget) * richness;
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2;
    const lane = rand();
    const inner = lane < 0.32;
    const width = 0.13 + 0.072 * Math.sin(3 * a + phase) + 0.035 * Math.sin(7 * a);
    const shift = spread();
    const r =
      (inner ? 0.64 : 0.965) +
      0.053 * Math.sin(3 * a + phase) +
      0.03 * Math.sin(8 * a) +
      shift * width * (lane > 0.74 ? 2.45 : 0.74);
    const warp =
      2.2 * Math.sin(4 * a + phase) +
      1.2 * Math.sin(11 * a + phase) +
      0.52 * Math.cos(23 * a + shift * 2);
    const lift = warp + (inner ? 5 : -3) + spread() * (lane > 0.74 ? 17 : 4);
    const p = fieldPoint(Math.cos(a) * r, Math.sin(a) * r, lift);
    let weight = 0.53 + 0.3 * Math.sin(a * 3 + phase) + 0.16 * Math.sin(8 * a - 1);
    if (regions.length && i % 5 === 0) {
      const n = regions[Math.floor(rand() * regions.length)]!;
      p.x = n.x + spread() * 49;
      p.y = n.y + spread() * 14;
      p.z = n.z + spread() * 33;
      weight = 0.32 + Math.min(0.8, Math.log2(1 + n.topic!.list.length) / 7);
    }
    // A warped stream peels away from the near side of the sheet.
    // Bright grains are concentrated in the folds, with dark breaks between them.
    if (i % 4 === 1) {
      const t = a / Math.PI - 1;
      const front = lane < 0.64;
      const fold =
        Math.sin(t * 7 + phase) * 2.1 + Math.sin(t * 17) * 0.72 + 0.33 * Math.sin(t * 46 + phase);
      const scatter = (0.75 + 0.48 * Math.sin(10 * t + phase)) * spread();
      const depth = (front ? 0.73 : -0.92) * Math.sqrt(1 - t * t) + shift * 0.063;
      const filament = fieldPoint(
        t,
        depth,
        fold + (front ? 5 : 6) + scatter * 5 + t * 8 + Math.sin(12 * t + phase + scatter) * 1.8,
      );
      Object.assign(p, filament);
      weight =
        (1 - t * t) *
        (0.74 + 0.39 * Math.cos(8 * t + phase) + 0.21 * Math.sin(16 * t)) *
        (front ? 1.55 : 1.05);
    }
    if (i % 7 === 0) {
      // A broken outer ridge at a lower inclination, reaching forward
      // beneath the main stream. It becomes a separate layer on rotation.
      const t = a / Math.PI - 1;
      const swell = Math.sin(6 * t + phase);
      const depth = 0.89 - 0.46 * t * t + 0.06 * swell + 0.1 * shift;
      const ridge = fieldPoint(t, depth, -3 + warp + spread() * 3 - 3 * Math.cos(8 * t));
      Object.assign(p, ridge);
      weight = (1 - t * t) * (1.14 + 0.67 * swell);
    }
    // Match the larger variations in the material with smaller rippled wakes.
    const ripple =
      Math.sin(0.16 * p.x + 0.31 * p.z + phase) + 0.42 * Math.cos(0.49 * p.x - 0.24 * p.z);
    p.y += ripple * (1 + 0.48 * Math.sin(0.28 * p.x));
    const haze = rand() < 0.26;
    positions.set([p.x, p.y, p.z], 3 * i);
    const widthWorld = haze ? 3.4 + rand() * 5.2 : 0.245 + rand() ** 4 * 0.6;
    const alpha = (haze ? 0.031 : 0.24 + 0.54 * rand() ** 3) * gain * weight;
    traits.set([widthWorld, alpha, rand()], 3 * i);
  }
  const chips = [];
  const loose = root.star.free.length;
  const total = count
    ? Math.round((510 + 420 * density + Math.min(190, loose * 4)) * Math.sqrt(budget / 52000))
    : 0;
  const rock = sequence("chips/" + root.id);
  const scatter = () => rock() + rock() + rock() - 1.5;
  const transform = new Object3D();
  for (let i = 0; i < total; i++) {
    const a = [0.88, 2.48, 3.8, 5.63][i % 4]! + 0.21 * Math.sin(phase + (i % 4)) + scatter() * 0.67;
    const r = 0.97 + scatter() * 0.11 + 0.054 * Math.sin(3 * a + phase);
    const p = fieldPoint(r * Math.cos(a), r * Math.sin(a), scatter() * 8 - 3);
    if (i % 3 === 0) {
      const t = 0.43 + scatter() * 0.43;
      Object.assign(p, fieldPoint(t, 0.89 - 0.46 * t * t + 0.075 * scatter(), scatter() * 7 - 3));
    }
    const size = 0.19 + rock() ** 5 * 1.28;
    transform.position.set(p.x, p.y, p.z);
    transform.rotation.set(rock() * 6, rock() * 6, rock() * 6);
    transform.scale.set(size * (0.88 + rock()), size * (0.32 + 0.51 * rock()), size * 0.76);
    transform.updateMatrix();
    chips.push(transform.matrix.clone());
  }
  return { positions, traits, chips };
}

export function Matter({ scene }: { scene: Galaxy }) {
  const tier = useEffectiveTier();
  const resolution = useThree((s) => s.size.height * s.viewport.dpr);
  const { positions, traits, chips } = useMemo(
    () => distribution(scene, { high: 78000, balanced: 52000, low: 26000 }[tier]),
    [scene, tier],
  );
  const rocks = useRef<InstancedMesh>(null!);
  const uniforms = useMemo(
    () => ({
      resolution: { value: focal(resolution) },
      cool: { value: pigment(readToken("galaxy-star-blue-dust")) },
      warm: { value: pigment(readToken("galaxy-star-ivory-rim")) },
    }),
    [resolution],
  );
  useLayoutEffect(() => {
    if (!rocks.current) return;
    for (const [i, m] of chips.entries()) rocks.current.setMatrixAt(i, m);
    rocks.current.instanceMatrix.needsUpdate = true;
    rocks.current.computeBoundingSphere();
  }, [chips]);
  if (!positions.length) return null;
  return (
    <>
      <points>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[positions, 3]} />
          <bufferAttribute attach="attributes-traits" args={[traits, 3]} />
        </bufferGeometry>
        <shaderMaterial
          uniforms={uniforms}
          vertexShader={grainVertex}
          fragmentShader={grainFragment}
          transparent
          depthWrite={false}
          blending={AdditiveBlending}
        />
      </points>
      <instancedMesh ref={rocks} args={[undefined, undefined, chips.length]}>
        <icosahedronGeometry args={[1, 0]} />
        <shaderMaterial
          uniforms={uniforms}
          vertexShader={stoneVertex}
          fragmentShader={stoneFragment}
        />
      </instancedMesh>
    </>
  );
}

// The sun: About me, at the centre, and the scene's only key light (space spec §3, §6.3).
// A Photosphere, as in the approved prototype (Agreed 2026-12-07): granulation cells, larger
// mottling and a few darker spots, darkening at the limb to orange, every colour from the tokens.
// Its surface drifts slowly (`flow`, the orbit clock's time); under reduced motion it holds still.
// A short, tight halo on a camera-facing quad. No flare, no bloom pass, no rays.
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { AdditiveBlending, type Group, type Mesh, ShaderMaterial } from "three";
import { bodyScale } from "./body-scale";
import { orbitClock, SUN_FLOW } from "./orbit-motion";
import { type SceneTheme, sceneColor } from "./scene-theme";

/** The sun's radius: the unit of the space's distances. */
export const SUN_RADIUS = 1;
/** The halo's quad reaches this many sun radii out from the centre. */
const HALO_REACH = 1.7;

// Every light is sunlight, in the sun's core color. The intensities are tokens (--sun-key,
// --sun-fill, --sun-rim). The planets light themselves from the sun (planet-material.ts); these
// lights are the moons'. The sun's own light has no falloff (decay 0), so far moons are lit too.

/** Value noise and five octaves of it, shared by the sun's and the planets' shaders. */
export const NOISE = /* glsl */ `
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x),
          mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
          mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }
  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec3(1.7, 9.2, 3.1);
      a *= 0.5;
    }
    return v;
  }
`;

/** The body vertex shader: object direction, world normal and place, view normal and view direction. */
export const BODY_VERTEX = /* glsl */ `
  varying vec3 vObj;
  varying vec3 vWN;
  varying vec3 vWP;
  varying vec3 vVN;
  varying vec3 vVD;
  void main() {
    vObj = normalize(position);
    vWN = normalize(mat3(modelMatrix) * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWP = wp.xyz;
    vec4 mv = viewMatrix * wp;
    vVN = normalize(normalMatrix * normal);
    vVD = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform float t;
  uniform vec3 cCore;
  uniform vec3 cBright;
  uniform vec3 cMid;
  uniform vec3 cLimb;
  uniform vec3 cEdge;
  varying vec3 vObj;
  varying vec3 vVN;
  varying vec3 vVD;
  ${NOISE}
  void main() {
    float mu = clamp(dot(normalize(vVN), normalize(vVD)), 0.0, 1.0);
    vec3 q = vObj + vec3(0.0, t * 0.006, t * 0.004);
    float cells = fbm(q * 22.0);
    float big = fbm(q * 4.0 + fbm(q * 2.0));
    float spots = smoothstep(0.62, 0.75, fbm(q * 7.0 + 3.0));
    float h = pow(mu, 0.5) * 0.92 + (cells - 0.5) * 0.32 + (big - 0.5) * 0.22 - spots * 0.18;
    h = clamp(h, 0.0, 1.0);
    vec3 c = mix(cEdge, cLimb, smoothstep(0.0, 0.3, h));
    c = mix(c, cMid, smoothstep(0.25, 0.55, h));
    c = mix(c, cBright, smoothstep(0.5, 0.8, h));
    c = mix(c, cCore, smoothstep(0.78, 1.0, h));
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const HALO_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// r is the distance from the centre in sun radii: clear inside the disc, strongest at its edge,
// gone well before the quad's edge (so no square shows).
const HALO_FRAGMENT = /* glsl */ `
  uniform vec3 c1;
  uniform vec3 c2;
  uniform float strength;
  varying vec2 vUv;
  void main() {
    float r = length(vUv - 0.5) * 2.0 * ${HALO_REACH.toFixed(1)};
    float a = r < 0.98 ? 0.0 : exp(-(r - 0.98) * 5.5) * strength * smoothstep(1.7, 1.25, r);
    gl_FragColor = vec4(mix(c1, c2, clamp((r - 1.0) * 1.5, 0.0, 1.0)) * a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function Sun({ theme }: { theme: SceneTheme }) {
  const [coreToken, brightToken, midToken, limbToken, edgeToken] = theme.sunRamp;
  const surface = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: BODY_VERTEX,
        fragmentShader: FRAGMENT,
        uniforms: {
          t: { value: 0 },
          cCore: { value: sceneColor(coreToken) },
          cBright: { value: sceneColor(brightToken) },
          cMid: { value: sceneColor(midToken) },
          cLimb: { value: sceneColor(limbToken) },
          cEdge: { value: sceneColor(edgeToken) },
        },
      }),
    [coreToken, brightToken, midToken, limbToken, edgeToken],
  );
  useEffect(() => () => surface.dispose(), [surface]);

  const haloMaterial = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: HALO_VERTEX,
        fragmentShader: HALO_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: {
          c1: { value: sceneColor(midToken) },
          c2: { value: sceneColor(limbToken) },
          // The halo token's alpha, doubled: the prototype's 0.42 from --sun-halo's 0.2.
          strength: { value: theme.sunHalo.alpha * 2.1 },
        },
      }),
    [midToken, limbToken, theme.sunHalo.alpha],
  );
  useEffect(() => () => haloMaterial.dispose(), [haloMaterial]);

  const light = useMemo(() => sceneColor(theme.sun), [theme.sun]);
  const ambient = useMemo(() => sceneColor(theme.moonLit), [theme.moonLit]);
  const lighting = theme.lighting;

  // Each drawn frame: the overview boost, the surface's drift, and the halo turned to the camera.
  const body = useRef<Group>(null);
  const halo = useRef<Mesh>(null);
  useFrame(({ camera }) => {
    body.current?.scale.setScalar(bodyScale.get());
    (surface.uniforms.t as { value: number }).value = orbitClock.time() * SUN_FLOW;
    halo.current?.quaternion.copy(camera.quaternion);
  });

  return (
    <group>
      <group ref={body}>
        <mesh material={surface}>
          <sphereGeometry args={[SUN_RADIUS, 96, 64]} />
        </mesh>
        <mesh ref={halo} material={haloMaterial}>
          <planeGeometry args={[2 * SUN_RADIUS * HALO_REACH, 2 * SUN_RADIUS * HALO_REACH]} />
        </mesh>
      </group>
      <pointLight color={light} intensity={lighting.key} decay={0} />
      <ambientLight color={ambient} intensity={lighting.fill} />
      {lighting.rim > 0 && (
        <directionalLight color={light} intensity={lighting.rim} position={[0, 6, -20]} />
      )}
    </group>
  );
}

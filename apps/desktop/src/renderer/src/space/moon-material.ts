// The moons' material (space spec §6.2): small matte spheres in the project's ramp, with a fine
// shared rock texture. One program for every moon: the colour is the instance colour, the texture
// a grey detail map that darkens and lightens it a little.
//
// The fade by distance (lod.ts moonOpacity) runs here, in the vertex shader, from each instance's
// planet centre and the camera's position, so a glide fades the moons with no JavaScript per frame
// and no instance data rewritten. `aAlways` (per instance, written only when focus, selection or
// a search changes) keeps a moon fully shown whatever the distance.
import {
  InstancedBufferAttribute,
  type InstancedMesh,
  type IUniform,
  MeshStandardMaterial,
  NoColorSpace,
  type Texture,
  Vector2,
} from "three";
import { MOONS_FULL, MOONS_GONE } from "./lod";

/** The moon detail map's grey range in bytes, from textures/manifest.json (`greyRange.moonDetail`). */
export const MOON_GREY_RANGE: readonly [number, number] = [56, 200];

/** The detail darkens a moon at its darkest texel to this, and lightens it at its brightest. */
const DETAIL_DARK = 0.72;
const DETAIL_LIGHT = 1.12;

const ROUGHNESS = 0.95;

export interface MoonUniforms {
  uDetail: IUniform<Texture | null>;
  uDetailReady: IUniform<number>;
  uDetailRange: IUniform<Vector2>;
}

const VERTEX_HEAD = /* glsl */ `
attribute vec3 aCentre;
attribute float aAlways;
varying float vMoonFade;
varying vec2 vMoonUv;
`;

// lod.ts moonOpacity: 1 under MOONS_FULL, 0 beyond MOONS_GONE, a smoothstep between.
const VERTEX_FADE = /* glsl */ `
#include <begin_vertex>
vMoonFade = aAlways > 0.5
  ? 1.0
  : 1.0 - smoothstep(${MOONS_FULL.toFixed(1)}, ${MOONS_GONE.toFixed(1)}, distance(cameraPosition, aCentre));
vMoonUv = uv;
`;

const FRAGMENT_HEAD = /* glsl */ `
uniform sampler2D uDetail;
uniform float uDetailReady;
uniform vec2 uDetailRange;
varying float vMoonFade;
varying vec2 vMoonUv;
`;

const FRAGMENT_COLOUR = /* glsl */ `
#include <color_fragment>
if (vMoonFade < 0.01) discard;
if (uDetailReady > 0.5) {
  float moonGrey = texture2D(uDetail, vMoonUv).r;
  float moonT = clamp((moonGrey - uDetailRange.x) / (uDetailRange.y - uDetailRange.x), 0.0, 1.0);
  diffuseColor.rgb *= mix(${DETAIL_DARK.toFixed(2)}, ${DETAIL_LIGHT.toFixed(2)}, moonT);
}
diffuseColor.a *= vMoonFade;
`;

/** The moons' material. `detail` may be null until the map arrives (setMoonDetail). */
export function createMoonMaterial(detail: Texture | null = null): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    metalness: 0,
    roughness: ROUGHNESS,
    // Blended only so the fade can show; moons are drawn after the opaque planets.
    transparent: true,
  });
  const uniforms: MoonUniforms = {
    uDetail: { value: asData(detail) },
    uDetailReady: { value: detail ? 1 : 0 },
    uDetailRange: { value: new Vector2(MOON_GREY_RANGE[0] / 255, MOON_GREY_RANGE[1] / 255) },
  };
  material.userData.moon = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `${VERTEX_HEAD}${shader.vertexShader}`.replace(
      "#include <begin_vertex>",
      VERTEX_FADE,
    );
    shader.fragmentShader = `${FRAGMENT_HEAD}${shader.fragmentShader}`.replace(
      "#include <color_fragment>",
      FRAGMENT_COLOUR,
    );
  };
  material.customProgramCacheKey = () => "kepler-moon";
  return material;
}

const asData = (map: Texture | null): Texture | null => {
  if (map && map.colorSpace !== NoColorSpace) map.colorSpace = NoColorSpace;
  return map;
};

/** The detail map arrived (or was swapped for another size), in place. Ask for a frame after. */
export function setMoonDetail(material: MeshStandardMaterial, map: Texture | null): void {
  const u = material.userData.moon as MoonUniforms;
  u.uDetail.value = asData(map);
  u.uDetailReady.value = map ? 1 : 0;
}

/** The per-instance attributes the shader reads: each moon's planet centre and "always shown". */
export function moonAttributes(
  mesh: InstancedMesh,
  centres: Float32Array,
  always: Float32Array,
): void {
  const geometry = mesh.geometry;
  geometry.setAttribute("aCentre", new InstancedBufferAttribute(centres, 3));
  geometry.setAttribute("aAlways", new InstancedBufferAttribute(always, 1));
}

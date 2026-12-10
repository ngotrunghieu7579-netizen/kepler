// The shadows per quality tier (space spec §11; what each tier mounts is shadow-tiers.ts). High: a
// shadow-only light just above the sun casts the planets' soft shadows onto an invisible plane
// under the bodies. Balanced: a contact shadow under the planets, baked once into a texture. Low: none.
//
// Neither ever adds light: the caster's intensity is 0 and the planets don't receive shadows, so
// the planets look the same on every tier and the sun stays the only key light. Both are drawn
// again only when `bake` changes (a planet appears, moves or grows) or the theme does, so a glide
// costs no shadow pass and an idle window draws nothing.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import {
  Color,
  Mesh,
  MeshDepthMaterial,
  OrthographicCamera,
  PlaneGeometry,
  type PointLight,
  ShaderMaterial,
  SRGBColorSpace,
  WebGLRenderTarget,
} from "three";
import { HorizontalBlurShader } from "three/examples/jsm/shaders/HorizontalBlurShader.js";
import { VerticalBlurShader } from "three/examples/jsm/shaders/VerticalBlurShader.js";
import { type SceneColor, sceneColor } from "./scene-theme";
import { CASTER_LAYER, type Ground, type ShadowSetup } from "./shadow-tiers";

/**
 * How far above the sun the shadow-only light sits, in sun radii. At the sun's own height (on the
 * plane of the bodies) a planet's shadow would only reach the ground far behind it, as a hard
 * wedge running out to the horizon; from a little above, each shadow falls just beyond its planet,
 * away from the sun.
 */
const SUN_SHADOW_HEIGHT = 8;
/**
 * Cube faces of the sun's shadow map. Small on purpose: with the PCF filter's reach below, the
 * edges come out soft (a product render). Six faces are about 1.6M texels, fewer than one 2048 map.
 */
const SUN_MAP_SIZE = 512;
/** The PCF filter's reach in texels. */
const SUN_SHADOW_RADIUS = 6;

export function Shadows({
  setup,
  ground,
  color,
  bake,
}: {
  setup: ShadowSetup;
  ground: Ground;
  /** --shadow-scene: its rgb is the shadow's color, its alpha the darkest it gets. */
  color: SceneColor;
  /** shadowSignature: when it changes, the shadows are drawn again. */
  bake: string;
}) {
  return (
    <>
      {setup.sunCasts && <SunShadow bake={bake} ground={ground} />}
      {setup.plane === "shadow-map" && <ShadowPlane ground={ground} color={color} />}
      {setup.contact && <ContactShadow ground={ground} color={color} bake={bake} />}
    </>
  );
}

/**
 * A light above the sun that only casts: intensity 0, so it lights nothing, and the shadow material
 * under the bodies shows its shadows. Its map is drawn once and again only when `bake` changes.
 */
function SunShadow({ bake, ground }: { bake: string; ground: Ground }) {
  const light = useRef<PointLight>(null);
  const invalidate = useThree((state) => state.invalidate);

  // biome-ignore lint/correctness/useExhaustiveDependencies: bake is what changes the shadow.
  useEffect(() => {
    const shadow = light.current?.shadow;
    if (!shadow) return;
    shadow.autoUpdate = false;
    shadow.needsUpdate = true;
    invalidate();
  }, [bake, invalidate]);

  return (
    <pointLight
      ref={light}
      position={[0, SUN_SHADOW_HEIGHT, 0]}
      intensity={0}
      decay={0}
      castShadow
      shadow-autoUpdate={false}
      shadow-mapSize={[SUN_MAP_SIZE, SUN_MAP_SIZE]}
      shadow-radius={SUN_SHADOW_RADIUS}
      shadow-bias={-0.002}
      shadow-camera-near={0.5}
      // Far enough for the ground's farthest edge.
      shadow-camera-far={Math.hypot(ground.extent, SUN_SHADOW_HEIGHT - ground.y) + 1}
    />
  );
}

/** Invisible but for the shadows on it: a ShadowMaterial disc under the bodies. */
function ShadowPlane({ ground, color }: { ground: Ground; color: SceneColor }) {
  const tint = useMemo(() => sceneColor(color), [color]);
  return (
    <mesh position={[0, ground.y, 0]} rotation-x={-Math.PI / 2} receiveShadow>
      <circleGeometry args={[ground.extent, 128]} />
      <shadowMaterial color={tint} opacity={color.alpha} transparent depthWrite={false} />
    </mesh>
  );
}

const setUniform = (material: ShaderMaterial, name: string, value: unknown) => {
  const uniform = material.uniforms[name];
  if (uniform) uniform.value = value;
};

/** The contact shadow's texture edge in pixels, over the whole ground. */
const CONTACT_RESOLUTION = 1024;
/** Blur of the two passes, in drei's units (1 = 1/256 of the texture per tap). */
const CONTACT_BLUR = 1.6;

/**
 * A soft shadow under each planet, as if on a table: the planets' depth seen from below, blurred,
 * on a plane at the ground. Baked once into a texture, and again only when `bake` or the color
 * changes. Only the planets are in it (CASTER_LAYER): never the sun, its halo or the rings.
 */
function ContactShadow({
  ground,
  color,
  bake,
}: {
  ground: Ground;
  color: SceneColor;
  bake: string;
}) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);
  const size = ground.extent * 2;
  /** From the ground up to over the top of the largest body. */
  const height = -2 * ground.y;

  const parts = useMemo(() => {
    const target = new WebGLRenderTarget(CONTACT_RESOLUTION, CONTACT_RESOLUTION);
    const blurTarget = new WebGLRenderTarget(CONTACT_RESOLUTION, CONTACT_RESOLUTION);
    target.texture.generateMipmaps = blurTarget.texture.generateMipmaps = false;

    // Looks up from the ground (its group is turned to face +y), seeing only the planets.
    const camera = new OrthographicCamera(-size / 2, size / 2, size / 2, -size / 2, 0, height);
    camera.layers.set(CASTER_LAYER);

    const tint = { value: new Color() };
    const depth = new MeshDepthMaterial();
    depth.depthTest = depth.depthWrite = false;
    depth.onBeforeCompile = (shader) => {
      shader.uniforms.ucolor = tint;
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "uniform vec3 ucolor;\nvoid main() {")
        // Darker the closer to the ground, fading out with height.
        .replace(
          "vec4( vec3( 1.0 - fragCoordZ ), opacity );",
          "vec4( ucolor * fragCoordZ * 2.0, ( 1.0 - fragCoordZ ) * 1.0 );",
        );
    };

    const horizontal = new ShaderMaterial(HorizontalBlurShader);
    const vertical = new ShaderMaterial(VerticalBlurShader);
    horizontal.depthTest = vertical.depthTest = false;
    // A full-target quad for the blur passes.
    const quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new Mesh(new PlaneGeometry(2, 2), horizontal);

    // The shown plane: the same orientation as drei's ContactShadows, so the texture isn't mirrored.
    const plane = new PlaneGeometry(size, size).rotateX(Math.PI / 2);
    return {
      target,
      blurTarget,
      camera,
      tint,
      depth,
      horizontal,
      vertical,
      quadCamera,
      quad,
      plane,
    };
  }, [size, height]);

  useEffect(
    () => () => {
      parts.target.dispose();
      parts.blurTarget.dispose();
      parts.depth.dispose();
      parts.horizontal.dispose();
      parts.vertical.dispose();
      parts.quad.geometry.dispose();
      parts.plane.dispose();
    },
    [parts],
  );

  // The color is a uniform: a theme change re-bakes without a new program.
  useEffect(() => {
    parts.tint.value.setRGB(color.r / 255, color.g / 255, color.b / 255, SRGBColorSpace);
  }, [parts, color]);

  const pending = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: bake and color are what change the shadow.
  useEffect(() => {
    pending.current = true;
    invalidate();
  }, [parts, bake, color, invalidate]);

  const blur = (amount: number) => {
    const { target, blurTarget, horizontal, vertical, quad, quadCamera } = parts;
    quad.material = horizontal;
    setUniform(horizontal, "tDiffuse", target.texture);
    setUniform(horizontal, "h", amount / 256);
    gl.setRenderTarget(blurTarget);
    gl.render(quad, quadCamera);
    quad.material = vertical;
    setUniform(vertical, "tDiffuse", blurTarget.texture);
    setUniform(vertical, "v", amount / 256);
    gl.setRenderTarget(target);
    gl.render(quad, quadCamera);
  };

  // Before fiber's own render (priority 0), only on a frame that was drawn anyway after a change.
  useFrame(() => {
    if (!pending.current) return;
    pending.current = false;
    const background = scene.background;
    const override = scene.overrideMaterial;
    scene.background = null;
    scene.overrideMaterial = parts.depth;
    gl.setRenderTarget(parts.target);
    gl.render(scene, parts.camera);
    scene.overrideMaterial = override;
    scene.background = background;
    blur(CONTACT_BLUR);
    blur(CONTACT_BLUR * 0.4);
    gl.setRenderTarget(null);
  });

  return (
    <group position={[0, ground.y, 0]} rotation-x={Math.PI / 2}>
      <mesh geometry={parts.plane} scale={[1, -1, 1]} rotation={[-Math.PI / 2, 0, 0]}>
        <meshBasicMaterial
          map={parts.target.texture}
          transparent
          opacity={color.alpha}
          depthWrite={false}
        />
      </mesh>
      <primitive object={parts.camera} />
    </group>
  );
}

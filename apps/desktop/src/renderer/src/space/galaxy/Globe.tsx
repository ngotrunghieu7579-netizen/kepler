import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  AdditiveBlending,
  type Group,
  type Mesh,
  type ShaderMaterial,
  type Texture,
  Vector3,
} from "three";
import { rampColors, readToken } from "../../theme/tokens";
import { NOISE } from "../Sun";
import { type Body, spin } from "./dynamics";
import { type FrameState, pigment, shades, stellarColors } from "./Field";
import { atmosphere, photosphere } from "./photosphere";
import { identity } from "./system";

// Map-only rendering. Surface maps are the processed monochrome assets already
// attributed under Settings → About. They are data, not display-referred colours.
const surfaceNames = [
  "basalt-plains",
  "banded-haze",
  "fractured-crust",
  "frost-shale",
  "dust-basins",
  "streaked-quartz",
];
const bodyVertex = `
  uniform float roundBody;
  varying vec2 coords;
  varying vec3 eye;
  varying vec3 normalView;
  varying vec3 local;
  void main(){
    coords=uv;
    eye=-(modelViewMatrix*vec4(position,1.)).xyz;
    normalView=normalMatrix*normal;
    local=position;
    vec4 clip=projectionMatrix*vec4(-eye,1.);
    // Keep a round limb away from the optical axis. Project the centre
    // with perspective and its small sphere in the local tangent plane.
    if(roundBody>0.){
      vec4 center=projectionMatrix*modelViewMatrix[3];
      clip.xy-=center.xy*(center.w-clip.w)/center.w;
    }
    gl_Position=clip;
  }`;
const radiance = `
  uniform float haze;
  ${NOISE}
  varying vec3 local;
  varying vec3 normalView;
  uniform vec3 hot;
  uniform vec3 rim;
  uniform float t;
  uniform float detail;
  uniform float seed;
  void main(){
    float mu=clamp(normalize(normalView).z,0.,1.);
    float limb=pow(mu,.66);
    vec3 smoothLight=mix(rim,hot,smoothstep(.16,1.,limb));
    smoothLight=mix(smoothLight,vec3(1.),.19*mu)*(.85+.15*mu);
    if(detail<.002){gl_FragColor=vec4(smoothLight*(1.-.22*haze),1.);return;}
    // Large convection cells, tangled bright active regions, fine granulation.
    vec3 p=normalize(local);
    vec3 q=p*3.1+seed+vec3(0.,t*.012,0.);
    float cell=fbm(q);
    float eddy=fbm(q*2.7+cell*3.2+vec3(t*.013,0.,0.));
    float flow=fbm(q*7.+eddy*3.+cell*1.6);
    float granules=noise(p*98.+flow*1.7+t*.03)-.5;
    float spot=smoothstep(.68,.815,cell+.26*(flow-.5)+.07*granules);
    float arch=exp(-abs(eddy-.45)*55.)*smoothstep(.42,.64,cell);
    float flux=(cell-.5)*.24+(eddy-.5)*.30+(flow-.5)*.61+granules*.22+arch*.29-spot*.57;
    float heat=smoothstep(.22,1.,limb*.92+flux);
    vec3 light=mix(rim*.87,hot,clamp(.17+.75*mu+flux,0.,1.));
    light=mix(light,vec3(1.),.29*heat)*(.93+.37*flux);
    gl_FragColor=vec4(mix(smoothLight,light,detail)*(1.-.22*haze),1.);
  }`;
const shellVertex = `
  varying vec2 offset;
  void main(){
    offset=position.xy;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }`;
const corona = `
  uniform float haze;
  ${NOISE}
  varying vec2 offset;
  uniform vec3 hot;
  uniform vec3 rim;
  uniform float seed;
  uniform float t;
  uniform float detail;
  void main(){
    float r=length(offset);
    if(r>5.||r<.96)discard;
    float h=max(0.,r-1.);
    float fire=0.;
    if(h<1.17&&detail>.002){
      vec3 p=vec3(normalize(offset)*4.,h*1.38+t*.026)+seed;
      float flow=fbm(p);
      float loops=fbm(p*2.35+flow*2.+t*.015);
      float fine=fbm(vec3(normalize(offset)*43.,h*7.-t*.025)+loops*1.5);
      float rise=.025+.17*smoothstep(.4,.8,loops)+.13*max(0.,flow-.57);
      fire=exp(-h/rise)*(.2+.81*smoothstep(.31,.77,fine));
    }
    vec3 glow=hot*(.18*exp(-h*12.)+detail*.23*fire);
    glow+=rim*(.16*exp(-h*3.1)+.068*exp(-h*1.12)+.025*exp(-h*.44));
    gl_FragColor=vec4(glow*(1.-.38*haze)*(1.-smoothstep(3.,5.,r))*(1.-.24*detail),1.);
  }`;

// Warped cell boundaries make recessed faults and raised mineral lips.
// Evaluate in object space so the seams continue across the map's UV cut.
const mineral = `
  ${NOISE}
  varying vec2 coords;
  varying vec3 local;
  varying vec3 normalView;
  uniform sampler2D map;
  varying vec3 eye;
  uniform vec3 ink,mid,high,snow,sunlight,toSun;
  uniform float seed,haze,detail,kind;
  vec2 plates(vec3 p){
    vec3 base=floor(p);
    vec3 f=fract(p);
    float first=9.,second=9.,tone=0.;
    for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++)for(int k=-1;k<=1;k++){
      vec3 g=vec3(float(i),float(j),float(k));
      vec3 q=base+g;
      vec3 delta=g+.12+.76*vec3(hash(q),hash(q+11.),hash(q-7.))-f;
      float d=dot(delta,delta);
      if(d<first){second=first;first=d;tone=hash(q+31.);}
      else second=min(second,d);
    }
    return vec2(sqrt(second)-sqrt(first),tone);
  }
  void main(){
    vec3 p=normalize(local);
    vec3 n=normalize(normalView);
    vec3 l=normalize(toSun);
    float terrain=texture2D(map,coords).r;
    float strata=fbm(4.*p+seed);
    float rough=(fbm(16.*p+seed)-.5)*detail;
    float vein=0.;
    float level=.54*terrain+.46*strata;
    float wall=0.;
    if(kind==5.){
      // A folded stratum follows the planet's own tilted axis.
      float layer=p.y+.19*(strata-.5)+.043*rough;
      float belt=sin(16.*layer+3.*strata);
      level+=.10*belt+.044*cos(52.*layer);
      vein=.5*pow(max(0.,belt),9.);
    }else if(kind==0.){
      // An eroded basin with a pale mineral shelf around its shore.
      float basin=strata+.17*terrain+.065*rough;
      level=mix(.17+.16*terrain,level+.095,smoothstep(.52,.56,basin));
      vein=.75*exp(-abs(basin-.55)*59.);
    }else if(detail>.68){
      vec2 cell=plates(p*(1.9+mod(seed,2.4))+seed+.36*strata+.13*rough);
      float aa=max(.005,fwidth(cell.x)*.42);
      float gap=kind==2.?.018+.087*smoothstep(.32,.68,strata):.006;
      wall=smoothstep(gap-aa,gap+aa,cell.x);
      vein=1.-smoothstep(.0,aa+.013,abs(cell.x-gap-.012));
      level+=.24*(cell.y-.5)-(kind==2.?.33:.095)*(1.-wall);
    }
    // Deep fractures remain visible on the unlit face. The high ridges
    // catch a sliver of the same light as the horizon.
    float fissure=0.;
    if(detail>.82){
      vec2 crust=plates(p*2.35+seed+strata*.53+rough*.19);
      float width=.014+.052*smoothstep(.35,.68,strata);
      float aa=max(.003,fwidth(crust.x)*.42);
      float cut=1.-smoothstep(width-aa,width+aa,crust.x);
      fissure=1.-smoothstep(.0,.009+aa,abs(crust.x-width-.006));
      level+=.10*(crust.y-.5)-.28*cut;
    }
    float fine=noise(117.*p+rough*3.)-.5;
    float height=level+.12*rough+.035*fine;
    vec2 slope=vec2(dFdx(height),dFdy(height));
    float day=dot(n,l);
    float diffuse=max(0.,dot(normalize(n-vec3(slope,0.)*2.7),l));
    vec3 view=vec3(0.,0.,1.);
    float mu=clamp(dot(n,view),0.,1.);
    float edge=1.-mu;
    vec3 sunPlane=l-view*dot(view,l);
    float facing=max(0.,dot(n,sunPlane)/max(length(sunPlane),.01));
    float value=clamp(.47+1.12*(height-.45),0.,1.);
    vec3 base=mix(ink,mid,smoothstep(.04,.52,value));
    base=mix(base,high,smoothstep(.43,.88,value));
    vec3 light=mix(sunlight,snow,.24);
    float scatter=smoothstep(-.8,.46,day);
    float fill=.225+.23*scatter+.045*n.y;
    float relief=clamp(dot(slope,normalize(l.xy+vec2(.0001)))*2.65,-.27,.32);
    fill+=relief*(.35+.65*scatter)*detail*detail;
    vec3 color=base*(fill+.71*mix(max(0.,day),diffuse,detail*detail))+light*(.018+.25*vein+.59*fissure)*scatter;
    color+=high*(.055+.16*edge*edge);
    color+=sunlight*pow(edge,3.)*(.08+1.13*pow(facing,3.));
    color+=light*pow(facing,6.)*(.095+.28*max(day,0.));
    color+=snow*pow(edge,15.)*facing;
    color+=sunlight*fissure*pow(facing,2.)*.26;
    gl_FragColor=vec4(color*(1.-.37*haze),1.);
  }`;

const terrain = `
  uniform float haze;
  ${NOISE}
  varying vec2 coords;
  varying vec3 local;
  varying vec3 normalView;
  uniform sampler2D map;
  uniform vec3 ink;
  uniform vec3 mid;
  uniform vec3 high;
  uniform vec3 snow;
  uniform vec3 toSun;
  uniform vec3 sunlight;
  uniform float kind;
  uniform float detail;
  uniform float seed;
  uniform float t;
  void main(){
    vec3 N=normalize(normalView);
    vec3 L=normalize(toSun);
    float mu=max(0.,N.z);
    float incidence=dot(L,N);
    float terminator=smoothstep(-.19,.60,incidence);
    float f=pow(1.-mu,3.);
    bool moon=kind<0.;
    vec3 tint=mix(mid,high,moon?.77:.56);
    // Keep silhouettes readable even at three pixels. No noisy surface samples here.
    vec3 distant=tint*(.33+.65*terminator+.085*mu)+high*f*.24;
    if(detail<.002){gl_FragColor=vec4(distant*(1.-.26*haze),1.);return;}
    vec3 p=normalize(local);
    float height=texture2D(map,coords).r;
    float value=clamp((height-.17)*1.58,0.,1.);
    float grain=fbm(p*33.+seed)-.5;
    float wet=0.;
    float cloud=0.;
    float bump=0.;
    if(moon){
      float mare=smoothstep(.35,.68,fbm(p*2.35+seed));
      value=clamp(.49+.99*(height-.51)+grain*.19+(mare-.5)*.24,.15,.86);
      bump=.085;
    }else if(kind==1.){
      // Layer torn cloud belts over the gas giant's broad bands.
      vec3 q=vec3(p.x*3.,p.y*22.,p.z*3.)+seed;
      float warp=fbm(p*5.+seed);
      float turbulence=fbm(q+warp*2.3+t*.003);
      float belt=sin(38.*p.y+3.*turbulence+warp*1.8);
      value=clamp(.17+.65*value+.067*belt+.42*(turbulence-.5),0.,1.);
    }else if(kind==0.){
      float continental=fbm(p*3.+seed);
      float land=.51*continental+.49*value+grain*.07;
      wet=1.-smoothstep(.45,.475,land);
      value=mix(.53+(land-.45)*1.04,.13+.47*land,wet);
      float stream=fbm(p*4.+seed+t*.002);
      cloud=.76*smoothstep(.51,.705,fbm(p*8.+stream*3.+seed)+grain*.23);
      value=mix(value,.96,smoothstep(.8,1.,abs(p.y)+grain*.22));
      bump=.093*(1.-wet);
    }else{
      value=clamp(.12+.80*value+grain*.23,0.,1.);
      bump=.11;
    }
    vec3 albedo=mix(ink,mid,smoothstep(0.,.48,value));
    albedo=mix(albedo,high,smoothstep(.36,.75,value));
    albedo=mix(albedo,snow,smoothstep(.7,1.,value));
    albedo=mix(albedo,snow,cloud);
    vec2 relief=vec2(dFdx(height),dFdy(height));
    float light=dot(normalize(N-vec3(relief,0.)*bump*8.),L);
    float day=pow(max(0.,.5*(light+sqrt(light*light+.005))),.71);
    vec3 key=mix(vec3(1.),sunlight,.38);
    vec3 color=albedo*(.135+key*(.91*day+.125*terminator));
    color+=mid*.092+ink*.22*(1.-terminator);
    float gloss=pow(max(0.,dot(N,normalize(L+vec3(0.,0.,1.)))),48.);
    color+=snow*gloss*wet*(1.-cloud)*.54;
    float atmosphere=moon?.04:.29;
    color+=mix(high,sunlight,.43)*f*atmosphere*(.14+.92*terminator);
    // A filtered portion of the map is visible even on the overview.
    // Avoid losing the identity of a system to the night-side terminator.
    color+=high*.075*(1.-terminator);
    gl_FragColor=vec4(mix(distant,color,detail*(1.-.35*haze))*(1.-.26*haze),1.);
  }`;
const limb = `
  uniform float haze;
  varying vec2 offset;
  uniform vec3 high;
  uniform vec3 toSun;
  uniform float detail;
  void main(){
    float r=length(offset);
    if(r<.997||r>1.085)discard;
    float lit=clamp(dot(normalize(offset),toSun.xy)+.21,0.,1.);
    vec3 col=high*exp(-max(0.,r-1.)*60.)*lit*(.04+.19*detail);
    gl_FragColor=vec4(col*(1.-.28*haze),1.);
  }`;

export function Globe({
  body: n,
  api,
  local,
}: {
  local: boolean;
  body: Body;
  api: FrameState & { maps: Texture[] };
}) {
  const sphere = useRef<Mesh<import("three").BufferGeometry, ShaderMaterial>>(null!),
    shell = useRef<Mesh<import("three").BufferGeometry, ShaderMaterial>>(null!),
    position = useRef<Group>(null!);
  const star = n.type === "star",
    asteroid = n.type === "asteroid",
    moon = n.type === "moon" || asteroid;
  const axis = useMemo(() => spin(n.id, n.type), [n.id, n.type]);
  const material = useMemo(() => (local && n.type === "topic" ? identity(n.id) : null), [n, local]);
  const kind =
    material?.map ?? (moon ? -1 : star ? 0 : (n.topic!.slot + n.star.i * 3) % surfaceNames.length);
  const map = star ? null : api.maps[moon ? surfaceNames.length : kind];
  const uniforms = useMemo(() => {
    const [hot, rim] = stellarColors(n.star);
    const [ink, mid, high, snow] = shades(n.star, kind, moon);
    if (material) {
      const ramp = rampColors(material.ramp);
      ink.copy(pigment(ramp.dark));
      mid.copy(pigment(ramp.mid));
      high.copy(pigment(ramp.light));
    }
    const values = {
      roundBody: material ? 1 : 0,
      haze: 0,
      t: 0,
      seed: material ? material.seed * 23 : axis.phase * 3,
      detail: 0,
      kind,
      map,
      toSun: new Vector3(1, 0, 0.34),
      hot: pigment(local ? readToken("galaxy-star-ivory-light") : hot),
      rim: pigment(local ? readToken("sun-limb") : rim),
      sunlight: pigment(local ? readToken("galaxy-star-ivory-light") : hot),
      ink,
      mid,
      high,
      snow,
    };
    return Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]));
  }, [n, axis, kind, map, moon, material, local]);
  useLayoutEffect(() => {
    n.mesh = true;
    if (asteroid) {
      const geo = sphere.current.geometry,
        attr = geo.attributes.position!;
      for (let i = 0; i < attr.count; i++) {
        const x = attr.getX(i),
          y = attr.getY(i),
          z = attr.getZ(i);
        const r =
          0.97 +
          0.11 * Math.sin(5 * x + axis.phase) * Math.cos(3 * y) +
          0.055 * Math.cos(8 * z + 3 * y);
        attr.setXYZ(i, 1.14 * r * x, 0.78 * r * y, r * z);
      }
      geo.computeVertexNormals();
    }
    return () => {
      n.mesh = false;
    };
  }, [n, asteroid, axis]);
  useFrame(({ camera }) => {
    if (!position.current) return;
    position.current.visible = !n.culled;
    position.current.position.set(n.x, n.y, n.z);
    position.current.scale.setScalar(n.px / Math.max(0.00001, n.scale));
    if (shell.current) shell.current.quaternion.copy(camera.quaternion);
    const px = n.px;
    const d =
      local && star
        ? 1
        : moon
          ? 0.34 + 0.66 * smooth(px, 4, 24)
          : star
            ? 0.23 + 0.77 * smooth(px, 18, 103)
            : 0.57 + 0.43 * smooth(px, 6, 56);
    const time = local ? 0 : api.time.current;
    sphere.current.rotation.y = axis.phase + axis.speed * time;
    if (asteroid) sphere.current.rotation.z = axis.tilt + time * 0.071;
    const u = sphere.current.material.uniforms;
    if (!star) {
      u.toSun!.value.set(n.root.x - n.x, n.root.y - n.y, n.root.z - n.z).transformDirection(
        camera.matrixWorldInverse,
      );
    }
    u.haze!.value = n.haze;
    u.t!.value = time;
    u.detail!.value = d;
    if (shell.current) {
      shell.current.material.uniforms.haze!.value = n.haze;
      shell.current.material.uniforms.t!.value = time;
      shell.current.material.uniforms.detail!.value = d;
    }
  });
  return (
    <group ref={position} scale={n.r}>
      <group rotation={[0.15, 0, axis.tilt, "ZXY"]}>
        <mesh ref={sphere}>
          {asteroid ? (
            <icosahedronGeometry args={[1, 4]} />
          ) : (
            <sphereGeometry
              args={moon ? [1, 32, 24] : local && !star ? [1, 48, 36] : [1, 72, 48]}
            />
          )}
          <shaderMaterial
            vertexShader={bodyVertex}
            fragmentShader={
              star ? (local ? photosphere : radiance) : material && kind !== 1 ? mineral : terrain
            }
            uniforms={uniforms}
          />
        </mesh>
      </group>
      {!moon && (
        <mesh ref={shell} renderOrder={-1}>
          <planeGeometry args={star ? [10, 10] : [2.2, 2.2]} />
          <shaderMaterial
            uniforms={uniforms}
            vertexShader={shellVertex}
            fragmentShader={star ? (local ? atmosphere : corona) : limb}
            transparent
            depthWrite={false}
            blending={AdditiveBlending}
          />
        </mesh>
      )}
    </group>
  );
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
export function smooth(x: number, lo: number, hi: number) {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}
// Use relative URLs so the same files resolve over Vite and packaged file URLs.
export function surfaceMaps(size: 1024 | 2048) {
  return [...surfaceNames, "moon-detail"].map((name) => `./textures/${name}-${size / 1024}k.webp`);
}

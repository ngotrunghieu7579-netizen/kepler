import { NOISE } from "../Sun";

// Sample on the spherical surface so the granules stay attached on rotation.
export const photosphere = `
 ${NOISE}
 varying vec3 local,normalView,eye;
 uniform vec3 hot,rim;
 uniform float seed;
 void main(){
  vec3 p=normalize(local);
  float mu=clamp(dot(normalize(normalView),normalize(eye)),0.,1.);
  vec3 q=p*3.1+seed;
  float flow=fbm(q);
  float swell=fbm(q*2.7+flow*3.4);
  float cells=fbm(q*3.5+swell*2.35+flow*1.4);
  float grain=noise(p*40.+cells*.68);
  float lace=exp(-abs(cells-.5)*43.);
  float filaments=exp(-abs(swell-.48)*65.)*smoothstep(.38,.7,flow);
  float spot=smoothstep(.72,.86,swell+.2*(flow-.5)+.1*(cells-.5));
  float flux=(cells-.5)*.94+(grain-.5)*.29+(swell-.5)*.42+
   .18*lace+.38*filaments-.66*spot;
  vec3 light=mix(rim,hot,clamp(.28+.40*mu+flux,0.,1.));
  light*=.78+.22*flux;
  light+=hot*(.036+pow(1.-mu,6.)*.27);
  gl_FragColor=vec4(min(light,hot*.968),1.);
 }`;

// Small radial plumes and a few arched prominences in a depth-tested
// shell. The brightness falls away locally, without a full-frame blur.
export const atmosphere = `
 ${NOISE}
 varying vec2 offset;
 uniform vec3 hot,rim;
 uniform float seed;
 void main(){
   float r=length(offset);
   if(r<1.||r>4.)discard;
   float h=max(0.,r-1.);
   float halo=.20*exp(-h*2.)+.07*exp(-h*6.)+.027*exp(-h*1.1);
   float glow=.29*exp(-h*29.);
   if(h<.64){
    vec2 dir=offset/r;
    vec3 q=vec3(dir*6.,h*2.)+seed;
    float wind=fbm(q);
    float rays=fbm(vec3(dir*44.,h*6.)+wind*2.);
    glow+=.46*pow(rays,2.)*exp(-h/(.027+.15*wind*wind));
    for(int i=0;i<5;i++){
      float t=seed+float(i)*2.41+.34*sin(float(i)*7.);
      float side=dot(dir,vec2(cos(t),sin(t)));
      float up=dot(dir,vec2(-sin(t),cos(t)));
      float rise=.11+.12*sin(2.*t)*sin(2.*t);
      float bend=side-h*.46;
      float arc=length(vec2(bend*1.7,h))+.04*(rays-.5);
      glow+=step(0.,up)*exp(-abs(arc-rise)*115.)*.23*exp(-h*3.);
    }
   }
   gl_FragColor=vec4((mix(rim,hot,.31)*halo+hot*glow)*(1.-smoothstep(2.,3.,h)),1.);
 }`;

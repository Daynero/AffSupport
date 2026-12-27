/**
 * The wall's shaders. One draw call per cell; every glass case holds two planes of one drawing
 * (the backdrop on the floor, the objects nearer the glass), so a look from the side and the
 * pointer's movement give real depth. Numbers here are drawing data, not interface tokens.
 */

/** Uniforms: M view-projection, C cell (centre, height, scale). */
export const CELL_VERTEX = `#version 300 es
in vec3 a; in vec3 n; uniform mat4 M; uniform vec4 C; out vec3 w; out vec2 p; flat out vec3 N;
void main(){ p=a.xy*.98; N=n; w=vec3(C.xy+p*C.w, a.z>.5 ? -1.3 : C.z); gl_Position=M*vec4(w,1.); }`;

/**
 * Uniforms: E eye; S live, hover, dim, random; L/LC the four lights; K fog; Z depth blur;
 * LK saturation and lightness; T time; LT how much the wall faces the reader; Q texture sizes;
 * A backdrop, B objects.
 */
export const CELL_FRAGMENT = `#version 300 es
precision highp float;
in vec3 w; in vec2 p; flat in vec3 N; out vec4 o;
uniform vec3 E; uniform vec4 C, S, L[4], LC[4]; uniform vec3 K, Z; uniform vec2 LK; uniform float T, LT; uniform vec2 Q; uniform sampler2D A, B;
const float R3=.8660254; const vec2 H1=vec2(1.,0.), H2=vec2(.5,R3), H3=vec2(-.5,R3);
float rhex(vec2 q, float r, float c){ q=abs(q.yx); r-=c; const vec2 k=vec2(-R3,.5); q-=2.*min(dot(k,q),0.)*k; q-=vec2(clamp(q.x,-.57735*r,.57735*r),r); return length(q)*sign(q.y)-c; }
float box(vec2 q, vec2 c, vec2 h, float s){ q=abs(q-c)-h; vec2 e=smoothstep(vec2(s),vec2(-s),q); return e.x*e.y; }
vec3 lights(vec3 pos, vec3 nn, float wrap){ vec3 c=vec3(0.); for(int i=0;i<4;i++){ if(L[i].w<.01) continue; vec3 d=L[i].xyz-pos; float r2=dot(d,d);
  c+=LC[i].rgb*L[i].w*max(0.,(dot(nn,d)/sqrt(r2)+wrap)/(1.+wrap))/(.5+r2*1.2+r2*r2*.35); } return c; }
// The detail level is worked out by hand: the automatic one draws a dotted line along the edges.
float ld;
vec4 smp(sampler2D s, vec2 q, float n, float l){ return textureLod(s, vec2(.5+q.x*.5,.5-q.y*.5), max(0.,ld+log2(n)+l)); }
float hash(vec2 q){ return fract(sin(dot(q,vec2(12.9898,78.233)))*43758.5453); }
void main(){
  vec3 V=normalize(w-E); float dist=length(w-E); vec3 c; float live=S.x, px=length(vec2(dFdx(p.x),dFdy(p.x)))+1e-5;
  ld=log2(sqrt(length(dFdx(p))*length(dFdy(p)))*.5)-.55+clamp((dist-Z.x)/Z.y,0.,1.)*Z.z;
  if(N.z<.5){ float dz=C.z-w.z; c=vec3(.0010,.0008,.0016)+lights(w,N,.1)*.30*exp(-max(0.,dz-.1)*1.6); }
  else {
    float r=R3*.98, od=rhex(p,r-.004,.05), wd=.042, id=rhex(p,r-wd,.05), aa=px*1.2; vec3 inn=vec3(0.), fr=vec3(0.);
    if(id<aa){ // the case: the backdrop and the objects above it, neither with a visible wall
      vec2 sh=V.xy/max(.35,-V.z); sh/=1.+.35*length(sh); vec2 pb=p*.86+sh*.20; float dimk=mix(1.,.03,S.z);
      vec3 bg=smp(A,pb,Q.x,0.).rgb; bg*=bg; vec4 f=smp(B,p+sh*.10,Q.y,0.); vec3 fc=f.a>0.?f.rgb/max(f.a,1e-3):vec3(0.); fc*=fc;
      bg*=1.-.55*smp(B,p+sh*.16+vec2(-.03,.08),Q.y,4.8).a;
      float back=rhex(p+sh*.20,r-wd,.12); bg*=1.-.62*smoothstep(-.20,.10,back); // the floor darkens softly towards the rim
      bg*=mix(1.12,.80,smoothstep(.75,-.55,p.y)); // one light, from above
      bg*=1.-.80*smoothstep(.02,-.46,p.y);
      float g=mix(mix(.74,1.,LT),1.16,live)*LK.y; bg*=g; float l=dot(bg,vec3(.25,.6,.15)); bg=max(vec3(0.),mix(vec3(l),bg,LK.x)); bg=mix(bg,bg*bg*(3.-2.*min(bg,1.))*1.25,.35*step(0.,l));
      l=dot(fc,vec3(.25,.6,.15)); fc=max(vec3(0.),mix(vec3(l),fc,mix(1.,LK.x,.6)))*mix(mix(.80,1.,LT),1.04,live);
      inn=mix(bg,fc,f.a)*dimk+S.y*.02*(1.-f.a);
      vec3 gn=normalize(vec3((vec2(fract(S.w*7.31),fract(S.w*13.7))-.5)*.17+p*.05,1.)), rr=reflect(V,gn); vec2 q=rr.xy/max(.08,rr.z); float ct=max(0.,-dot(V,gn)), F=.040+.75*pow(1.-ct,5.);
      inn+=vec3(.80,.82,.95)*box(q,vec2(-.75+sin(T*.21)*.35,1.15),vec2(.50,.16),.06)*F*.8*dimk;
      inn*=1.-.45*smoothstep(-.06,0.,id)*(1.-live*.6); }
    if(id>-aa){ // the frame: almost black, light lies only on its two thin edges
      float k=clamp(id/wd,0.,1.), pw=px/wd; vec2 en=normalize(p+1e-5); vec3 ad=vec3(dot(p,H1),dot(p,H2),dot(p,H3)), aw=pow(abs(ad),vec3(24.)); en=normalize((H1*sign(ad.x)*aw.x+H2*sign(ad.y)*aw.y+H3*sign(ad.z)*aw.z)+1e-7);
      float up=dot(en,normalize(vec2(-.45,1.))), li=smoothstep(.34+pw,0.,k), lo=smoothstep(.62-pw,1.,k);
      fr=vec3(.0030,.0026,.0044); fr+=vec3(.86,.84,1.)*(li*.030*max(0.,-up)+lo*.050*max(0.,up)*max(0.,up));
      fr+=lights(w+vec3(0.,0.,.02),normalize(vec3(en*(lo*.9-li),1.)),.05)*.40; fr*=mix(1.,.38,S.z);
      fr+=vec3(1.,.88,.76)*.24*live*li+vec3(.7,.7,1.)*.05*S.y; }
    c=mix(inn,fr,smoothstep(-aa,aa,id)); c=mix(c,vec3(.0010,.0008,.0016),smoothstep(-aa,aa,od));
  }
  float f=1.-exp(-pow(max(0.,dist-K.x)/K.y,1.6)); c*=1.-clamp(f*K.z,0.,1.); c+=vec3(.0008,.0006,.0013);
  c=mix(c,.8+.2*(1.-exp(-(c-.8)/.2)),step(.8,c)); c=sqrt(max(c,0.)); c+=(hash(gl_FragCoord.xy+fract(T))-.5)/255.; o=vec4(c,1.);
}`;

/** The soft halo behind a live cell. Uniforms: M, C (centre, height, radius), G colour and strength. */
export const HALO_VERTEX = `#version 300 es
in vec2 a; uniform mat4 M; uniform vec4 C; out vec2 p; void main(){ p=a; gl_Position=M*vec4(C.xy+a*C.w,C.z,1.); }`;

export const HALO_FRAGMENT = `#version 300 es
precision mediump float; in vec2 p; uniform vec4 G; out vec4 o; void main(){ float r=length(p); float g=pow(max(0.,1.-r),2.6); o=vec4(G.rgb*g*G.a,0.); }`;

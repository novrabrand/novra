import*as T from'/vendor/three.min.js';
const ease=u=>1-Math.pow(1-u,3),eb=u=>{const c=1.70158;return 1+(c+1)*Math.pow(u-1,3)+c*Math.pow(u-1,2)},cl=(v,a,b)=>Math.max(a,Math.min(b,v));
export default function play(report){const rp=m=>{try{report&&report(m)}catch(e){}};
let ov,rd,raf,done=false,err='',frames=0,ac=null,master=null;const disposables=[];const dd=o=>(disposables.push(o),o);
const close=()=>{if(done)return;done=true;if(!err)rp(frames?'Animation finished.':'Animation closed before it drew a frame.');cancelAnimationFrame(raf);removeEventListener('resize',onRs);removeEventListener('keydown',onKey);if(ov){ov.style.opacity='0';setTimeout(()=>ov&&ov.remove(),350)}try{ac&&ac.close()}catch(e){}try{disposables.forEach(o=>o.dispose&&o.dispose());rd&&rd.dispose();rd&&rd.forceContextLoss&&rd.forceContextLoss()}catch(e){}};
const onKey=e=>{if(e.key=='Escape')close()};let onRs=()=>{};
try{
const mob=innerWidth<700;rp('Animation starting...');
ov=document.createElement('div');ov.setAttribute('role','dialog');ov.setAttribute('aria-label','Order confirmed');
ov.style.cssText='position:fixed;inset:0;z-index:99999;background:#000;opacity:0;transition:opacity .35s;touch-action:none';
const sr=document.createElement('div');sr.style.cssText='position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)';sr.textContent='Order confirmed. Thank you for your order.';ov.append(sr);
const btn=document.createElement('button');btn.type='button';btn.textContent='Skip';btn.style.cssText='position:absolute;top:max(16px,env(safe-area-inset-top));right:16px;z-index:2;background:rgba(0,0,0,.5);color:#e8ecf0;border:1px solid #9aa2ab;border-radius:999px;padding:10px 22px;font:600 14px/1 system-ui,Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;cursor:pointer';btn.onclick=close;ov.append(btn);
const muted=()=>{try{return localStorage.getItem('nvmute')=='1'}catch(e){return false}};
try{const AC=window.AudioContext||window.webkitAudioContext;if(AC){ac=new AC();master=ac.createGain();master.gain.value=muted()?0:.35;master.connect(ac.destination);if(ac.state=='suspended')ac.resume().catch(()=>{})}}catch(e){ac=null}
if(ac){const mb=document.createElement('button');mb.type='button';const lab=()=>mb.textContent=muted()?'Sound off':'Sound on';lab();mb.style.cssText=btn.style.cssText;mb.style.right='auto';mb.style.left='16px';mb.onclick=()=>{try{localStorage.setItem('nvmute',muted()?'0':'1')}catch(e){}master.gain.value=muted()?0:.35;lab();if(ac.state=='suspended')ac.resume().catch(()=>{})};ov.append(mb)}
const noise=d=>{const b=ac.createBuffer(1,Math.floor(ac.sampleRate*d),ac.sampleRate),a=b.getChannelData(0);for(let i=0;i<a.length;i++)a[i]=Math.random()*2-1;const s=ac.createBufferSource();s.buffer=b;return s};
const osc=(f0,f1,d,v)=>{const t=ac.currentTime,o=ac.createOscillator(),g=ac.createGain();o.frequency.setValueAtTime(f0,t);o.frequency.exponentialRampToValueAtTime(f1,t+d*.6);g.gain.setValueAtTime(v,t);g.gain.exponentialRampToValueAtTime(.001,t+d);o.connect(g);g.connect(master);o.start(t);o.stop(t+d+.05)};
const thud=()=>{try{if(ac)osc(110,40,.2,.8)}catch(e){}};
const boom=()=>{try{if(!ac)return;const t=ac.currentTime;const n=noise(1.6),f=ac.createBiquadFilter(),g=ac.createGain();f.type='lowpass';f.frequency.setValueAtTime(2400,t);f.frequency.exponentialRampToValueAtTime(70,t+1.2);g.gain.setValueAtTime(1,t);g.gain.exponentialRampToValueAtTime(.001,t+1.5);n.connect(f);f.connect(g);g.connect(master);n.start(t);osc(130,30,1,.9);const c=noise(.5),h=ac.createBiquadFilter(),cg=ac.createGain();h.type='highpass';h.frequency.value=3500;cg.gain.setValueAtTime(.3,t);cg.gain.exponentialRampToValueAtTime(.001,t+.45);c.connect(h);h.connect(cg);cg.connect(master);c.start(t)}catch(e){}};
rd=new T.WebGLRenderer({antialias:!mob,powerPreference:'high-performance'});rd.setPixelRatio(Math.min(devicePixelRatio||1,mob?1.75:2));rd.setClearColor(0x000000);rd.toneMapping=T.ACESFilmicToneMapping;rd.toneMappingExposure=1.1;rd.outputColorSpace=T.SRGBColorSpace;
rd.domElement.addEventListener('webglcontextlost',e=>{e.preventDefault();err='WebGL context lost';rp('Animation error: WebGL context lost');close()});rd.domElement.style.cssText='width:100%;height:100%;display:block';ov.append(rd.domElement);document.body.append(ov);requestAnimationFrame(()=>ov.style.opacity='1');
const sc=new T.Scene();sc.fog=new T.Fog(0x000000,10,22);
const cam=new T.PerspectiveCamera(45,1,.1,60);const look=new T.Vector3(0,1.3,0);
onRs=()=>{const w=innerWidth,h=innerHeight;rd.setSize(w,h);cam.aspect=w/h;const p=w/h<.8;cam.userData.base=p?new T.Vector3(0,2.3,11.5):new T.Vector3(0,2,8.2);cam.updateProjectionMatrix()};addEventListener('resize',onRs);onRs();addEventListener('keydown',onKey);
// environment for metal reflections
const es=new T.Scene();const pan=(c,x,y,z,w,h,ry)=>{const m=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({color:c,side:T.DoubleSide}));m.position.set(x,y,z);m.rotation.y=ry||0;es.add(m)};
es.add(new T.Mesh(new T.SphereGeometry(30,16,12),new T.MeshBasicMaterial({color:0x0b0c0f,side:T.BackSide})));
pan(0xffffff,-6,8,6,12,3,.6);pan(0x9fc8ff,8,3,2,3,10,-1.2);pan(0xcfd5dc,-9,2,-4,4,8,1);pan(0x3aa8ff,2,-1,8,10,1,0);pan(0xffffff,0,12,0,10,10,0);es.children[es.children.length-1].rotation.x=Math.PI/2;
const pm=new T.PMREMGenerator(rd);const envRT=dd(pm.fromScene(es,.04));sc.environment=envRT.texture;pm.dispose();
sc.add(new T.AmbientLight(0xffffff,.25));const key=new T.DirectionalLight(0xffffff,2.2);key.position.set(2,6,5);sc.add(key);
const blue=new T.PointLight(0x2ea8ff,14,14);blue.position.set(-3,2,2.5);sc.add(blue);const flash=new T.PointLight(0x8fd0ff,0,16);flash.position.set(0,.8,.5);sc.add(flash);const rim=new T.PointLight(0xdfe8f5,6,12);rim.position.set(3,3,-2);sc.add(rim);
// ground
const gm=new T.MeshStandardMaterial({color:0x060607,metalness:.85,roughness:.38});const g=new T.Mesh(dd(new T.CircleGeometry(7,64)),dd(gm));g.rotation.x=-Math.PI/2;sc.add(g);
const rg=new T.Mesh(dd(new T.RingGeometry(1.9,1.95,96)),dd(new T.MeshBasicMaterial({color:0x9aa6b4,transparent:true,opacity:.35})));rg.rotation.x=-Math.PI/2;rg.position.y=.01;sc.add(rg);
// textures
const gt=(()=>{const c=document.createElement('canvas');c.width=c.height=64;const x=c.getContext('2d'),gr=x.createRadialGradient(32,32,0,32,32,32);gr.addColorStop(0,'rgba(255,255,255,1)');gr.addColorStop(.35,'rgba(255,255,255,.5)');gr.addColorStop(1,'rgba(255,255,255,0)');x.fillStyle=gr;x.fillRect(0,0,64,64);return dd(new T.CanvasTexture(c))})();
// bomb
const bomb=new T.Group();const bm=dd(new T.MeshStandardMaterial({color:0x0a0a0c,metalness:.65,roughness:.22,envMapIntensity:1.4,emissive:0x000000}));
const body=new T.Mesh(dd(new T.SphereGeometry(.55,48,32)),bm);bomb.add(body);
const sil=dd(new T.MeshStandardMaterial({color:0xc4cad2,metalness:1,roughness:.25}));const neck=new T.Mesh(dd(new T.CylinderGeometry(.15,.19,.2,24)),sil);neck.position.y=.58;bomb.add(neck);
const curve=new T.CatmullRomCurve3([new T.Vector3(0,.66,0),new T.Vector3(.08,.84,0),new T.Vector3(.26,.95,0),new T.Vector3(.4,.9,0)]);bomb.add(new T.Mesh(dd(new T.TubeGeometry(curve,16,.025,8)),dd(new T.MeshStandardMaterial({color:0x8a7a5a,roughness:.8}))));
const sp=new T.Sprite(dd(new T.SpriteMaterial({map:gt,color:0xffb347,blending:T.AdditiveBlending,transparent:true,depthWrite:false})));sp.position.set(.4,.9,0);sp.scale.set(.5,.5,1);bomb.add(sp);
const wm=dd(new T.MeshStandardMaterial({color:0xffffff,roughness:.3})),pmm=dd(new T.MeshBasicMaterial({color:0x000000}));[-1,1].forEach(s=>{const e=new T.Mesh(dd(new T.SphereGeometry(.12,20,16)),wm);e.position.set(s*.2,.08,.46);e.scale.z=.6;bomb.add(e);const p=new T.Mesh(dd(new T.SphereGeometry(.06,16,12)),pmm);p.position.set(s*.2,.06,.54);bomb.add(p)});
bomb.position.y=9;sc.add(bomb);
// card
const CW=2.2,CH=3.1;const cv=document.createElement('canvas');cv.width=880;cv.height=1240;const x=cv.getContext('2d');
let bg=x.createLinearGradient(0,0,880,1240);bg.addColorStop(0,'#0c0c0f');bg.addColorStop(.5,'#1a1b20');bg.addColorStop(1,'#050506');x.fillStyle=bg;x.fillRect(0,0,880,1240);
x.save();x.globalAlpha=.05;x.fillStyle='#fff';for(let i=-3;i<8;i++){x.beginPath();x.moveTo(i*200,0);x.lineTo(i*200+90,0);x.lineTo(i*200+90-600,1240);x.lineTo(i*200-600,1240);x.fill()}x.restore();
const sg=(y0,y1)=>{const q=x.createLinearGradient(0,y0,0,y1);[[0,'#7d848c'],[.3,'#f7f9fb'],[.5,'#aab1b9'],[.72,'#ffffff'],[1,'#7a828b']].forEach(a=>q.addColorStop(a[0],a[1]));return q};
x.lineWidth=5;x.strokeStyle=sg(0,1240);x.strokeRect(30,30,820,1180);x.lineWidth=1.5;x.globalAlpha=.55;x.strokeRect(50,50,780,1140);x.globalAlpha=1;
const sp2=(t,cx,y,size,gap,w,wt)=>{let s=size;const font=()=>x.font=(wt||'700')+' '+s+'px "Helvetica Neue",Helvetica,Arial,sans-serif';font();const meas=()=>[...t].reduce((a,c)=>a+x.measureText(c).width+gap*s/size,0)-gap*s/size;while(meas()>w&&s>16){s-=2;font()}const gp=gap*s/size;let px=cx-meas()/2;x.textBaseline='alphabetic';x.fillStyle=sg(y-s,y);for(const c of t){x.fillText(c,px,y);px+=x.measureText(c).width+gp}};
sp2('NØVRA',440,330,170,34,700,'800');
x.fillStyle=sg(390,410);x.fillRect(250,400,380,2);x.save();x.translate(440,401);x.rotate(Math.PI/4);x.fillRect(-7,-7,14,14);x.restore();
sp2('THANK YOU!',440,610,118,8,720,'800');
x.fillStyle='#e6eaee';sp2('Your order means a lot to us.',440,730,44,1,700,'400');
x.fillStyle=sg(1000,1010);x.fillRect(250,1010,380,1.5);
sp2('WEAR YOUR IDENTITY.',440,1090,46,9,720,'700');
const ft=dd(new T.CanvasTexture(cv));ft.colorSpace=T.SRGBColorSpace;ft.anisotropy=Math.min(8,rd.capabilities.getMaxAnisotropy());
const card=new T.Group();const fm=dd(new T.MeshStandardMaterial({map:ft,metalness:.55,roughness:.34,envMapIntensity:1.1}));
const front=new T.Mesh(dd(new T.PlaneGeometry(CW,CH)),fm);front.position.z=.026;card.add(front);
const bc=document.createElement('canvas');bc.width=440;bc.height=620;const b2=bc.getContext('2d');b2.fillStyle='#0b0b0d';b2.fillRect(0,0,440,620);b2.font='800 90px Helvetica,Arial,sans-serif';b2.textAlign='center';const bq=b2.createLinearGradient(0,250,0,350);[[0,'#7d848c'],[.4,'#fff'],[1,'#8a9199']].forEach(a=>bq.addColorStop(a[0],a[1]));b2.fillStyle=bq;b2.fillText('N',220,330);
const bt=dd(new T.CanvasTexture(bc));bt.colorSpace=T.SRGBColorSpace;const back=new T.Mesh(front.geometry,dd(new T.MeshStandardMaterial({map:bt,metalness:.7,roughness:.3})));back.rotation.y=Math.PI;back.position.z=-.026;card.add(back);
card.add(new T.Mesh(dd(new T.BoxGeometry(CW+.03,CH+.03,.05)),dd(new T.MeshStandardMaterial({color:0xc4cad2,metalness:1,roughness:.22}))));
card.visible=false;sc.add(card);const cl2=new T.PointLight(0xdfe8ff,0,10);cl2.position.set(0,2.5,4);sc.add(cl2);
// particles
const gl=[];const mk=(n,size,blend)=>{const geo=new T.BufferGeometry();const pos=new Float32Array(n*3).fill(-100),col=new Float32Array(n*3);geo.setAttribute('position',new T.BufferAttribute(pos,3));geo.setAttribute('color',new T.BufferAttribute(col,3));const mat=new T.PointsMaterial({size,map:gt,transparent:true,depthWrite:false,blending:T.AdditiveBlending,vertexColors:true});dd(geo);dd(mat);const pt=new T.Points(geo,mat);pt.frustumCulled=false;sc.add(pt);const o={n,pt,pos,col,vel:new Float32Array(n*3),age:new Float32Array(n).fill(99),life:new Float32Array(n),base:new Float32Array(n*3),g:0,bounce:false};gl.push(o);return o};
const sparks=mk(mob?90:150,.09),glow=mk(mob?40:70,.34);sparks.g=-9;sparks.bounce=true;glow.g=.4;
const emit=(o,rgb,smin,smax,lmin,lmax)=>{for(let i=0;i<o.n;i++){const th=Math.random()*6.283,ph=Math.acos(2*Math.random()-1),s=smin+Math.random()*(smax-smin);o.pos[i*3]=(Math.random()-.5)*.3;o.pos[i*3+1]=.55+(Math.random()-.5)*.3;o.pos[i*3+2]=(Math.random()-.5)*.3;o.vel[i*3]=Math.sin(ph)*Math.cos(th)*s;o.vel[i*3+1]=Math.abs(Math.cos(ph))*s*.9+1;o.vel[i*3+2]=Math.sin(ph)*Math.sin(th)*s;o.age[i]=0;o.life[i]=lmin+Math.random()*(lmax-lmin);const k=.6+Math.random()*.4;o.base[i*3]=rgb[0]*k;o.base[i*3+1]=rgb[1]*k;o.base[i*3+2]=rgb[2]*k}};
const upd=(o,dt)=>{for(let i=0;i<o.n;i++){if(o.age[i]>=o.life[i]){o.col[i*3]=o.col[i*3+1]=o.col[i*3+2]=0;continue}o.age[i]+=dt;o.vel[i*3+1]+=o.g*dt;const d=Math.pow(.5,dt*1.2);o.vel[i*3]*=d;o.vel[i*3+2]*=d;o.pos[i*3]+=o.vel[i*3]*dt;o.pos[i*3+1]+=o.vel[i*3+1]*dt;o.pos[i*3+2]+=o.vel[i*3+2]*dt;if(o.bounce&&o.pos[i*3+1]<.03&&o.vel[i*3+1]<0){o.pos[i*3+1]=.03;o.vel[i*3+1]*=-.35;o.vel[i*3]*=.7;o.vel[i*3+2]*=.7}const f=Math.pow(Math.max(0,1-o.age[i]/o.life[i]),1.4);o.col[i*3]=o.base[i*3]*f;o.col[i*3+1]=o.base[i*3+1]*f;o.col[i*3+2]=o.base[i*3+2]*f}o.pt.geometry.attributes.position.needsUpdate=true;o.pt.geometry.attributes.color.needsUpdate=true};
// smoke
const smoke=[];const NS=mob?16:28;for(let i=0;i<NS;i++){const add=i%2==0;const m=dd(new T.SpriteMaterial({map:gt,color:add?0x2ea8ff:0x0a2b4d,transparent:true,opacity:0,depthWrite:false,blending:add?T.AdditiveBlending:T.NormalBlending}));const s=new T.Sprite(m);s.visible=false;sc.add(s);smoke.push({s,m,add,v:new T.Vector3(),age:99,life:2,r0:0,max:1})}
const burstSmoke=()=>{smoke.forEach(o=>{const th=Math.random()*6.283,sp=1.2+Math.random()*3.2;o.v.set(Math.cos(th)*sp,.4+Math.random()*1.8,Math.sin(th)*sp*.8);o.s.position.set(0,.55,0);o.age=0;o.life=1.6+Math.random()*1.4;o.max=(o.add?2.2:3.2)+Math.random()*1.6;o.m.rotation=Math.random()*6;o.s.visible=true})};
// shock rings
const ringM=dd(new T.MeshBasicMaterial({color:0x4fb8ff,transparent:true,opacity:0,blending:T.AdditiveBlending,depthWrite:false,side:T.DoubleSide}));const ringG=dd(new T.RingGeometry(.985,1,128));const r1=new T.Mesh(ringG,ringM),r2=new T.Mesh(ringG,ringM.clone());dd(r2.material);r1.rotation.x=-Math.PI/2;r1.position.y=.05;r2.position.y=.7;r1.visible=r2.visible=false;sc.add(r1,r2);
// timeline
const TL=1.0,TB=1.75,TC=1.8,TE=TC+2.6;let t0=performance.now(),last=t0,burst=false,landed=false;const ptr={x:0,y:0,tx:0,ty:0};ov.addEventListener('pointermove',e=>{ptr.tx=(e.clientX/innerWidth-.5)*2;ptr.ty=(e.clientY/innerHeight-.5)*2});
const frame=now=>{if(done)return;raf=requestAnimationFrame(frame);try{frameBody(now)}catch(e){err=(e&&e.message)||String(e);rp('Animation error: '+err);close()}};
const frameBody=now=>{const t=(now-t0)/1000*(window.__tslow||1),dt=Math.min(.05,(now-last)/1000)*(window.__tslow||1);last=now;
// bomb
if(t<TB){if(t<TL){const u=cl(t/TL,0,1);bomb.position.y=.55+8.45*(1-u*u);bomb.rotation.z=(1-u)*.9;bomb.rotation.y=(1-u)*2}else{const u=(t-TL)/(TB-TL);bomb.position.y=.55+.28*Math.sin(Math.min(1,u*2)*Math.PI)*(1-Math.min(1,u*2))*1.6;bomb.rotation.z=0;const pulse=1+.22*Math.pow(u,2);const sq=t-TL<.18?1-.18*Math.sin((t-TL)/.18*Math.PI):1;bomb.scale.set(pulse/Math.sqrt(sq),pulse*sq,pulse/Math.sqrt(sq));bm.emissive.setRGB(0,.2*u*u,.65*u*u)}sp.material.opacity=.7+.3*Math.sin(t*60);sp.scale.setScalar(.45+.15*Math.sin(t*47))}
if(t>=TL&&!landed){landed=true;thud()}
if(t>=TB&&!burst){burst=true;boom();bomb.visible=false;emit(sparks,[.88,.92,.97],3,9.5,1.6,2.6);emit(glow,[.2,.62,1],1,3.6,2.4,3.6);burstSmoke();r1.visible=r2.visible=true;flash.intensity=90;card.visible=true}
// flash and rings
if(burst){const u=t-TB;flash.intensity=90*Math.exp(-u*5);const k=Math.min(1,u/.9);r1.scale.setScalar(.3+6.5*ease(k));r1.material.opacity=1*(1-k);const k2=Math.min(1,u/.7);r2.scale.setScalar(.3+4.5*ease(k2));r2.material.opacity=.7*(1-k2);if(u>1){r1.visible=r2.visible=false}
smoke.forEach(o=>{if(o.age>=o.life){o.s.visible=false;return}o.age+=dt;const f=o.age/o.life;o.v.multiplyScalar(Math.pow(.5,dt*1.6));o.s.position.addScaledVector(o.v,dt);o.s.scale.setScalar(.6+o.max*ease(Math.min(1,f*1.3)));o.m.opacity=(o.add?.75:.4)*Math.pow(1-f,1.5)*Math.min(1,o.age*8)});upd(sparks,dt);upd(glow,dt)}
// card
if(t>=TC){const u=cl((t-TC)/(TE-TC),0,1),e=ease(u);const sc2=.05+.95*eb(cl(u*1.25,0,1));card.scale.setScalar(Math.max(.01,sc2));const fl=Math.sin(t*1.3)*.05*u;card.position.set(0,.4+(1.8-.4)*e+fl,(1-e)*.5);const sett=u>=1?1:0;ptr.x+=(ptr.tx-ptr.x)*.06;ptr.y+=(ptr.ty-ptr.y)*.06;card.rotation.y=(1-e)*Math.PI*5+ptr.x*.22+Math.sin(t*.8)*.06*u;card.rotation.x=-ptr.y*.12+Math.sin(t*.6)*.03*u;card.rotation.z=(1-e)*Math.sin(u*9)*.18;cl2.intensity=7*e;if(u>=1&&btn.textContent=='Skip'){btn.textContent='Continue'}}
// camera shake
let sh=0;if(t>=TL&&t<TL+.45)sh=.12*Math.pow(1-(t-TL)/.45,2);if(t>=TB&&t<TB+.5)sh+=.22*Math.pow(1-(t-TB)/.5,2);const b=cam.userData.base;cam.position.set(b.x+(Math.random()-.5)*sh,b.y+(Math.random()-.5)*sh,b.z);cam.lookAt(look);
rd.render(sc,cam);if(++frames==1)rp('Animation playing.')};
raf=requestAnimationFrame(frame);setTimeout(()=>{if(!done&&!frames){err='no frames rendered';rp('Animation error: nothing was drawn (graphics problem)');close()}},4000);
}catch(e){console.warn('thanks fx',e);err=(e&&e.message)||String(e);close()}
return{close,error:err}}

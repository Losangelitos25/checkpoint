/* Carrusel 3D de Kiosco Checkpoint. Convierte una foto recortada (PNG sin fondo) en un objeto con volumen:
   la silueta se infla según la distancia al borde, con frente y dorso, y se dibuja con WebGL. Sin librerías. */
(function(){
'use strict';
var VS='attribute vec3 p;attribute vec2 t;attribute vec3 n;uniform mat4 P,M;uniform float g;varying vec2 v;varying vec3 N,E;void main(){vec3 q=vec3(p.xy,p.z*g);vec4 w=M*vec4(q,1.);v=t;N=mat3(M[0].xyz,M[1].xyz,M[2].xyz)*normalize(vec3(n.xy*g,n.z));E=-w.xyz;gl_Position=P*w;}';
var FS='precision mediump float;varying vec2 v;varying vec3 N,E;uniform sampler2D s;uniform vec3 L;uniform float f,K;float l(vec2 u){vec4 c=texture2D(s,u);return dot(c.rgb,vec3(.33));}void main(){vec4 c=texture2D(s,v);if(c.a<.4)discard;vec3 b=c.rgb/c.a;vec2 e=vec2(.003,0.);vec3 n=normalize(N);vec3 k=vec3(l(v-e.xy)-l(v+e.xy),l(v+e.yx)-l(v-e.yx),0.);n=normalize(n+k*.9);vec3 V=normalize(E);float d=max(dot(n,normalize(vec3(-.35,.75,.6))),0.);float r=pow(1.-abs(dot(n,V)),2.6);float z=pow(max(dot(n,normalize(normalize(vec3(-.3,.7,.7))+V)),0.),38.);vec3 o=b*(.62+.62*d)+z*.38+L*r*K;gl_FragColor=vec4(o*f,f);}';
var VF='attribute vec2 a;uniform mat4 P,M;varying vec2 v;void main(){v=a;gl_Position=P*M*vec4(a.x,0.,a.y,1.);}';
var FF='precision mediump float;varying vec2 v;uniform vec3 L;uniform float R;void main(){float d=length(v);float a=exp(-abs(d-R)*26.)*.95+exp(-abs(d-R*.72)*60.)*.4+max(0.,1.-d/R)*.16;a*=smoothstep(1.,.86,d);gl_FragColor=vec4(L*a,a*.9);}';
function pers(fv,as){var f=1/Math.tan(fv/2);return[f/as,0,0,0,0,f,0,0,0,0,-1.0202,-1,0,0,-.20202,0]}
function mul(a,b){var o=[];for(var c=0;c<4;c++)for(var r=0;r<4;r++)o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];return o}
function mod(x,y,z,ry,e,rx,rz){var c=Math.cos(ry),s=Math.sin(ry),a=Math.cos(rx||0),b=Math.sin(rx||0),q=Math.cos(rz||0),w=Math.sin(rz||0),Z=[q*e,w*e,0,0,-w*e,q*e,0,0,0,0,e,0,0,0,0,1];return mul([c,0,-s,0,b*s,a,b*c,0,a*s,-b,a*c,0,x,y,z,1],Z)}
function hex(h){var m=/^#?([0-9a-f]{6})$/i.exec(h||'');var n=parseInt(m?m[1]:'39ff14',16);return[(n>>16)/255,(n>>8&255)/255,(n&255)/255]}
function prog(g,v,f){var p=g.createProgram();[[g.VERTEX_SHADER,v],[g.FRAGMENT_SHADER,f]].forEach(function(x){var s=g.createShader(x[0]);g.shaderSource(s,x[1]);g.compileShader(s);if(!g.getShaderParameter(s,g.COMPILE_STATUS))throw Error(g.getShaderInfoLog(s));g.attachShader(p,s)});g.linkProgram(p);return p}
/* De la foto a la malla */
function malla(im,red){var G=118,k=G/Math.max(im.width,im.height),w=Math.max(8,Math.round(im.width*k)),h=Math.max(8,Math.round(im.height*k)),W=w+5,H=h+5,c=document.createElement('canvas');c.width=w;c.height=h;var x=c.getContext('2d',{willReadFrequently:true});x.drawImage(im,0,0,w,h);
  var A=x.getImageData(0,0,w,h).data,D=new Float32Array(W*H),i,j,q,mx=0;for(j=0;j<h;j++)for(i=0;i<w;i++)if(A[(j*w+i)*4+3]>140)D[(j+2)*W+i+2]=1e3;
  for(j=1;j<H-1;j++)for(i=1;i<W-1;i++){q=j*W+i;if(D[q])D[q]=Math.min(D[q],D[q-1]+1,D[q-W]+1,D[q-W-1]+1.41,D[q-W+1]+1.41)}
  for(j=H-2;j>0;j--)for(i=W-2;i>0;i--){q=j*W+i;if(D[q]){D[q]=Math.min(D[q],D[q+1]+1,D[q+W]+1,D[q+W+1]+1.41,D[q+W-1]+1.41);if(D[q]>mx)mx=D[q]}}
  /* Perfil de plástico moldeado: canto redondeado + cuerpo casi plano + panza donde la pieza es ancha (tanques, pelotas) */
  var R=Math.min(mx,G*.34),r1=Math.min(mx,G*.03),Z=new Float32Array(W*H),T;for(q=0;q<Z.length;q++)if(D[q]){var d=Math.min(D[q],R),c1=1-Math.min(1,D[q]/r1),pz=Math.sqrt(d*(2*R-d))/G;Z[q]=.034*Math.sqrt(1-c1*c1)+pz*(.22+.5*Math.min(1,mx/(G*.34)))}
  for(var v=0;v<2;v++){T=Z.slice();for(j=1;j<H-1;j++)for(i=1;i<W-1;i++){q=j*W+i;if(D[q])Z[q]=(T[q]*4+T[q-1]+T[q+1]+T[q-W]+T[q+W])/8}}
  /* Redondos (vasos, botellas, pelotas): cada renglón es un círculo alrededor del eje; la manija queda aparte, con su propio grosor */
  if(red){var Q=[],a1,b1,s0;for(j=0;j<H;j++){a1=-1;b1=-2;s0=-1;for(i=0;i<W;i++){if(D[j*W+i]){if(s0<0)s0=i}if((!D[j*W+i]||i===W-1)&&s0>=0){if(i-1-s0>b1-a1){a1=s0;b1=i-1}s0=-1}}Q.push(b1>=a1&&a1>=0?[a1,b1]:null)}
    var cs=Q.filter(Boolean).map(function(z){return(z[0]+z[1])/2}).sort(function(p,q){return p-q}),xc=cs[cs.length>>1],hw=Q.map(function(z){return z?Math.max(0,Math.min(xc-z[0],z[1]-xc))+.5:0}),y0=Q.findIndex(Boolean),y1=H-1;while(y1>0&&!Q[y1])y1--;
    var hr=hw.slice();for(var ps=0;ps<3;ps++){var h2=hw.slice();for(j=y0;j<=y1;j++){var su=0,ct=0,ve=Math.min(5,j-y0,y1-j);for(i=-ve;i<=ve;i++){su+=h2[j+i];ct++}hw[j]=su/ct}}
    for(j=y0;j<=y1;j++){var hm=hw[j],te=Math.min(1,(Math.min(j-y0,y1-j)+1)/4),tp=Math.sqrt(1-(1-te)*(1-te));for(i=0;i<W;i++){q=j*W+i;var xx=i-xc;if(D[q]&&Math.abs(xx)<=hr[j]){var tt=Math.abs(xx)/(hr[j]+.35);Z[q]=Math.sqrt(1-tt*tt)*hm/G*tp}}}}
  var V=[],I=[],m=W*H;for(var l=0;l<2;l++){var sg=l?-1:1;for(j=0;j<H;j++)for(i=0;i<W;i++){q=j*W+i;var gx=((Z[q-1]||0)-(Z[q+1]||0))*G/2,gy=((Z[q+W]||0)-(Z[q-W]||0))*G/2,nn=Math.hypot(gx,gy,1);V.push((i-2-w/2+.5)/G,(h/2-(j-2)-.5)/G,sg*Z[q],(i-2+.5)/w,(j-2+.5)/h,gx/nn,gy/nn,sg/nn)}}
  for(j=0;j<H-1;j++)for(i=0;i<W-1;i++){q=j*W+i;if(D[q]||D[q+1]||D[q+W]||D[q+W+1]){I.push(q,q+W,q+1,q+1,q+W,q+W+1,m+q,m+q+1,m+q+W,m+q+1,m+q+W+1,m+q+W)}}
  /* Paredes: cierran el canto entre el frente y el dorso */
  var en=function(a){return D[a]&&D[a+1]&&D[a+W]&&D[a+W+1]},pared=function(a,b){I.push(a,m+a,b,b,m+a,m+b)};for(j=1;j<H-2;j++)for(i=1;i<W-2;i++){q=j*W+i;if(en(q)){if(!en(q-W))pared(q,q+1);if(!en(q+W))pared(q+W,q+W+1);if(!en(q-1))pared(q,q+W);if(!en(q+1))pared(q+1,q+W+1)}}
  return{v:new Float32Array(V),i:new Uint16Array(I),w:w/G,h:h/G}}
var MA={},MN=0;
function mallaDe(im,red,k){if(!MA[k]){if(MN>40){MA={};MN=0}MA[k]=malla(im,red);MN++}return MA[k]}
function inicia(el){
  var C=JSON.parse(el.dataset.c3),L=C.items,n=L.length,cv=el.querySelector('canvas'),g=null;try{g=cv.getContext('webgl',{alpha:true,antialias:true,premultipliedAlpha:true})}catch(e){}
  if(!g){el.classList.add('no3');return}
  var A,F;try{A=prog(g,VS,FS);F=prog(g,VF,FF)}catch(e){el.classList.add('no3');return}
  var U=function(p,k){return g.getUniformLocation(p,k)},u={P:U(A,'P'),M:U(A,'M'),g:U(A,'g'),L:U(A,'L'),f:U(A,'f'),K:U(A,'K')},uf={P:U(F,'P'),M:U(F,'M'),L:U(F,'L'),R:U(F,'R')},LZ=hex(C.luz),qb=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,qb);g.bufferData(g.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),g.STATIC_DRAW);
  ['p','t','n'].forEach(function(k,i){g.bindAttribLocation(A,i,k)});g.linkProgram(A);u={P:U(A,'P'),M:U(A,'M'),g:U(A,'g'),L:U(A,'L'),f:U(A,'f'),K:U(A,'K')};
  var O=L.map(function(){return null}),CO={},pos=el._pos||0,vel=0,meta=null,pausa=0,ab=null,t0=0,T=0,vivo=false,raf=0,frente=-1,scr=[],quieto=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches,espera=0;
  /* Cada objeto se arma una vez por foto; al elegir un color se cambia por el de esa foto */
  function carga(i,url,listo){var it=L[i],k=url+'|'+(it.r?1:0);if(CO[k]){O[i]=CO[k];if(listo)listo();return}var im=new Image();if(/^https?:/.test(url)&&url.indexOf(location.origin)!==0)im.crossOrigin='anonymous';im.onload=function(){try{var m=mallaDe(im,it.r,k),c=document.createElement('canvas');c.width=c.height=innerWidth<700?512:1024;c.getContext('2d').drawImage(im,0,0,c.width,c.height);
      var o={n:m.i.length,b:g.createBuffer(),e:g.createBuffer(),t:g.createTexture(),w:m.w,h:m.h,red:!!it.r};g.bindBuffer(g.ARRAY_BUFFER,o.b);g.bufferData(g.ARRAY_BUFFER,m.v,g.STATIC_DRAW);g.bindBuffer(g.ELEMENT_ARRAY_BUFFER,o.e);g.bufferData(g.ELEMENT_ARRAY_BUFFER,m.i,g.STATIC_DRAW);
      g.bindTexture(g.TEXTURE_2D,o.t);g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);g.texImage2D(g.TEXTURE_2D,0,g.RGBA,g.RGBA,g.UNSIGNED_BYTE,c);g.generateMipmap(g.TEXTURE_2D);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER,g.LINEAR_MIPMAP_LINEAR);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_S,g.CLAMP_TO_EDGE);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_T,g.CLAMP_TO_EDGE);if(!O[i])el.dataset.ok=(+el.dataset.ok||0)+1;O[i]=CO[k]=o;if(listo)listo()}catch(e){el.dataset.err=e.message}};im.onerror=function(){el.dataset.err='foto '+it.id};im.src=url}
  L.forEach(function(it,i){carga(i,it.img)});
  function color(i,n){var c=(L[i].cols||[]).filter(function(x){return x.n===n})[0];if(!c)return;if(window.c3Color)c3Color(L[i].id,n);carga(i,c.i||L[i].img);frente=-1;cartel();if(pausa!==Infinity)pausa=performance.now()+12000;meta=Math.round(pos+env(i-pos))}
  function env(d){d=((d%n)+n)%n;return d>n/2?d-n:d}
  function cartel(){var i=((Math.round(pos)%n)+n)%n;if(i===frente)return;frente=i;var x=el.querySelector('.c3t');if(!x)return;var it=L[i],q=function(z){return x.querySelector(z)},bt=q('.add'),sw=q('.c3s');x.dataset.id=it.id;if(q('b'))q('b').textContent=it.nombre;if(q('i'))q('i').textContent=it.precio;
    if(sw){sw.innerHTML='';var el0=window.sel&&sel[it.id]||'';(it.cols||[]).forEach(function(c){var b=document.createElement('button');b.title=c.n;b.setAttribute('aria-label',c.n);b.style.background=c.b;b.className='sw'+(c.n===el0?' on':'');b.onclick=function(){color(i,c.n)};sw.appendChild(b)})}
    if(bt)bt.textContent=window.c3Boton?c3Boton(it.id,bt.dataset.m):'Ver producto'}
  var caj=el.querySelector('.c3t');if(caj){caj.querySelectorAll('.c3s,.add').forEach(function(z){z.onpointerenter=function(){pausa=Infinity;vel=0;meta=frente<0?Math.round(pos):Math.round(pos+env(frente-pos))};z.onpointerleave=function(e){pausa=performance.now()+(e.pointerType==='mouse'?2500:9000)}})}
  function lugar(i){var d=env(i-pos),a=Math.abs(d),s=C.dis,bob=Math.sin(T*1.3+i*1.7)*.025;
    if(s==='vitrina'){var c=Math.max(0,1-a),sg=d<0?-1:1;return{x:sg*Math.min(a,1)*1.02+sg*Math.max(0,a-1)*.55,y:bob,z:-Math.min(a,1)*.9-Math.max(0,a-1)*.6,ry:c*(quieto?-.35:T*.9)+(1-c)*-sg*.75,e:.94+.06*c,f:Math.max(0,Math.min(1,2.6-a))}}
    if(s==='abanico'){var sa=d<0?-1:1,k1=Math.min(a,1),k2=Math.max(0,a-1);return{x:sa*(k1*.86+k2*.5),y:bob*(1-k1*.6),z:-k1*.62-k2*.3,ry:-sa*k1*.92+(1-k1)*Math.sin(T*.9)*.42,e:1.02,f:Math.max(0,Math.min(1,(n/2-a)*2+.1))*(1-Math.min(.6,k2*.22))}}
    if(s==='cinta')return{x:d*1.12,y:bob*1.8,z:-.15,ry:Math.sin(T*.8+i*1.3)*.55,e:.92,f:Math.max(0,Math.min(1,(n/2-a)*2+.2))};
    var R=Math.max(.95,n*.2),q=d*2*Math.PI/n,cz=Math.cos(q);return{x:Math.sin(q)*R,y:bob,z:(cz-1)*R,ry:s==='mesa'?q-.35:Math.sin(q)*.6+Math.sin(T*.9+i)*.4,e:1+.12*Math.max(0,cz),f:.28+.72*(cz+1)/2,R:R}}
  function dibuja(){var dpr=Math.min(2,window.devicePixelRatio||1),W=el.clientWidth,H=el.clientHeight;if(!W||!H)return;if(cv.width!==Math.round(W*dpr)||cv.height!==Math.round(H*dpr)){cv.width=Math.round(W*dpr);cv.height=Math.round(H*dpr)}
    var as=W/H,mesa=C.dis==='mesa',dist=Math.max(1.6,1.36/as)+(mesa?.35:0),P=pers(.85,as),cam=mod(0,(mesa?.06:.05)+(el.querySelector('.c3t')?.07:0),-dist,0,1,mesa?.42:.1);g.viewport(0,0,cv.width,cv.height);g.clearColor(0,0,0,0);g.clear(g.COLOR_BUFFER_BIT|g.DEPTH_BUFFER_BIT);g.enable(g.BLEND);g.blendFunc(g.ONE,g.ONE_MINUS_SRC_ALPHA);
    if(C.piso){var R=C.dis==='anillo'||mesa?Math.max(.95,n*.2):.42,z=C.dis==='anillo'||mesa?-R:0,e=(R+.55)*1.18;g.useProgram(F);g.disable(g.DEPTH_TEST);g.disableVertexAttribArray(1);g.disableVertexAttribArray(2);g.bindBuffer(g.ARRAY_BUFFER,qb);var la=g.getAttribLocation(F,'a');g.enableVertexAttribArray(la);g.vertexAttribPointer(la,2,g.FLOAT,false,0,0);g.uniformMatrix4fv(uf.P,false,P);g.uniformMatrix4fv(uf.M,false,mul(cam,mod(0,-.5,z,0,e)));g.uniform3fv(uf.L,LZ);g.uniform1f(uf.R,(R+.35)/e*.92);g.drawArrays(g.TRIANGLE_STRIP,0,4)}
    g.enable(g.DEPTH_TEST);g.useProgram(A);g.uniformMatrix4fv(u.P,false,P);g.uniform3fv(u.L,LZ);g.uniform1f(u.g,C.grosor);g.uniform1f(u.K,C.borde===undefined?.45:C.borde);for(var k=0;k<3;k++)g.enableVertexAttribArray(k);scr=[];
    O.map(function(o,i){return o&&{o:o,i:i,l:lugar(i)}}).filter(Boolean).sort(function(a,b){return a.l.z-b.l.z}).forEach(function(q){var l=q.l,o=q.o,M=mul(cam,mod(l.x,l.y,l.z,l.ry,l.e*.98)),cz=-M[14],f=P[5];scr.push({i:q.i,x:(M[12]*P[0]/cz+1)*W/2,y:(1-M[13]*f/cz)*H/2,r:.42*f/cz*H/2,z:l.z});if(l.f<=.01)return;
      g.bindBuffer(g.ARRAY_BUFFER,o.b);g.vertexAttribPointer(0,3,g.FLOAT,false,32,0);g.vertexAttribPointer(1,2,g.FLOAT,false,32,12);g.vertexAttribPointer(2,3,g.FLOAT,false,32,20);g.bindBuffer(g.ELEMENT_ARRAY_BUFFER,o.e);g.bindTexture(g.TEXTURE_2D,o.t);g.uniformMatrix4fv(u.M,false,M);g.uniform1f(u.f,l.f);g.drawElements(g.TRIANGLES,o.n,g.UNSIGNED_SHORT,0)})}
  function paso(ms){raf=0;if(!vivo||!el.isConnected)return;var dt=Math.min(.05,(ms-t0)/1000||0);t0=ms;T+=quieto?0:dt;
    if(ab){}else if(meta!==null){var q=meta-pos;pos+=q*Math.min(1,dt*7);if(Math.abs(q)<.002){pos=meta;meta=null}}
    else if(Math.abs(vel)>.02){pos+=vel*dt;vel*=Math.pow(.04,dt);if(Math.abs(vel)<=.02&&C.dis!=='cinta')meta=Math.round(pos)}
    else if(C.vel&&!quieto&&ms>pausa){if(C.dis==='vitrina'){espera+=dt;if(espera>7/C.vel+1.2){espera=0;meta=Math.round(pos)+C.dir}}else pos+=C.dir*C.vel*.11*dt}
    cartel();dibuja();raf=requestAnimationFrame(paso)}
  function va(d){vel=0;meta=Math.round(meta===null?pos:meta)+d;pausa=performance.now()+4500;espera=0}
  function abre(i){if(!window.ARMAR&&!window.VISTA&&window.verProd)verProd(prod(L[i].id))}
  cv.addEventListener('pointerdown',function(e){if(window.ARMAR)return;ab={x:e.clientX,x0:e.clientX,p:pos,t:e.timeStamp,v:0,m:0};meta=null;vel=0;try{cv.setPointerCapture(e.pointerId)}catch(x){}});
  cv.addEventListener('pointermove',function(e){if(!ab)return;var k=1/(el.clientWidth*(C.dis==='cinta'?.24:.3)),dx=e.clientX-ab.x,dt=Math.max(1,e.timeStamp-ab.t);ab.m=Math.max(ab.m,Math.abs(e.clientX-ab.x0));ab.v=ab.v*.6-dx*k/dt*1000*.4;ab.x=e.clientX;ab.t=e.timeStamp;pos-=dx*k});
  function suelta(e){if(!ab)return;var a=ab;ab=null;pausa=performance.now()+4500;if(e.type==='pointerup'&&a.m<6){var r=cv.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top,b=scr.filter(function(s){return Math.hypot(s.x-x,(s.y-y)*1.2)<s.r*1.15}).sort(function(p,q){return q.z-p.z})[0];meta=Math.round(pos);if(b){var d=env(b.i-pos);if(Math.abs(d)<.5)abre(b.i);else meta=Math.round(pos+d)}return}
    vel=Math.max(-6,Math.min(6,a.v));if(Math.abs(vel)<.3){vel=0;if(C.dis!=='cinta')meta=Math.round(pos)}}
  cv.addEventListener('pointerup',suelta);cv.addEventListener('pointercancel',suelta);
  var fl=el.querySelectorAll('.c3a');if(fl.length){fl[0].onclick=function(){va(-1)};fl[1].onclick=function(){va(1)}}
  var bt=el.querySelector('.c3t .add');if(bt)bt.onclick=function(){if(window.ARMAR||window.VISTA)return;if(bt.dataset.m==='carrito'&&window.c3Toca){c3Toca(L[frente].id,bt,function(){abre(frente)});if(pausa!==Infinity)pausa=performance.now()+9000}else abre(frente)};
  var fin=false;cv.addEventListener('webglcontextlost',function(){vivo=false;if(!fin)el.classList.add('no3')});
  var io=new IntersectionObserver(function(es){vivo=es[es.length-1].isIntersecting;if(vivo&&!raf){t0=performance.now();raf=requestAnimationFrame(paso)}},{threshold:.05});io.observe(el);cartel();
  el._fin=function(){fin=true;vivo=false;el._pos=pos;io.disconnect();var x=g.getExtension('WEBGL_lose_context'),c=cv.cloneNode(false);if(x)x.loseContext();if(cv.parentNode)cv.parentNode.replaceChild(c,cv);el.c3=null;el.dataset.ok=0};
  el.c3={va:va,color:color,refresca:function(){frente=-1;cartel()},estado:function(){return{pos:pos,meta:meta,listos:O.filter(Boolean).length,frente:frente}}}
}
window.C3D=function(el){if(!window.IntersectionObserver)return inicia(el);var act=false,tm=0,ob=new IntersectionObserver(function(es){var v=es[es.length-1].isIntersecting;clearTimeout(tm);if(v){if(!act&&el.isConnected){act=true;inicia(el)}}else if(act)tm=setTimeout(function(){act=false;if(el._fin){el._fin();el._fin=null}if(!el.isConnected)ob.disconnect()},4000)},{rootMargin:'350px 0px'});ob.observe(el)};
})();

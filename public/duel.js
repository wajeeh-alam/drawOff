const calm = matchMedia('(prefers-reduced-motion: reduce)');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function coastScroll({ speed = 7 } = {}) {
  const root = document.documentElement;
  let goal = 0, at = 0, job = 0, last = 0;
  const stop = () => { cancelAnimationFrame(job); job = 0; };
  const free = (e) => {
    if (document.querySelector('dialog:modal') || /hidden|clip/.test(getComputedStyle(root).overflowY + getComputedStyle(document.body).overflowY)) return false;
    for (let el = e.target; el && el !== document.body && el !== root; el = el.parentElement) {
      if (el.scrollHeight <= el.clientHeight || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
      if (e.deltaY < 0 ? el.scrollTop > 0 : el.scrollTop < el.scrollHeight - el.clientHeight - 1) return false;
    }
    return true;
  };
  const step = (now) => {
    if (Math.abs(scrollY - at) > 2) { stop(); return; }
    at += (goal - at) * (1 - Math.exp(-Math.min(.05, Math.max(0, now - last) / 1000) * speed)); last = now;
    if (Math.abs(goal - at) < .5) at = goal;
    scrollTo({ top: at, behavior: 'instant' });
    job = at === goal ? 0 : requestAnimationFrame(step);
  };
  addEventListener('wheel', (e) => {
    if (calm.matches || e.defaultPrevented || !e.cancelable || e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || !free(e)) return;
    e.preventDefault();
    if (!job) { goal = at = scrollY; last = performance.now(); }
    const px = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1);
    goal = Math.max(0, Math.min(root.scrollHeight - innerHeight, goal + px));
    if (!job) job = requestAnimationFrame(step);
  }, { passive: false });
  for (const type of ['pointerdown', 'touchstart', 'keydown', 'popstate']) addEventListener(type, stop, { passive: true });
}

function travelLinks() {
  let job = 0;
  const stop = () => cancelAnimationFrame(job);
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'popstate']) addEventListener(type, stop, { passive: true });
  const spot = (to) => {
    const inside = to.dataset.land ? to.dataset.land * (to.offsetHeight - innerHeight) : -(parseFloat(getComputedStyle(to).scrollMarginTop) || 0);
    return Math.max(0, Math.min(document.documentElement.scrollHeight - innerHeight, to.getBoundingClientRect().top + scrollY + inside));
  };
  addEventListener('click', (e) => {
    const link = e.target.closest?.('a[href^="#"]');
    if (!link || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const to = document.getElementById(decodeURIComponent(link.hash.slice(1))) || (link.hash === '#top' && document.body);
    if (!to) return;
    e.preventDefault(); stop();
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
    const from = scrollY, ms = calm.matches ? 0 : Math.min(1400, 450 + Math.abs(spot(to) - from) * .16), began = performance.now();
    const step = (now) => {
      const t = ms ? Math.min(1, Math.max(0, now - began) / ms) : 1, k = t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
      scrollTo({ top: from + (spot(to) - from) * k, behavior: 'instant' });
      if (t < 1) { job = requestAnimationFrame(step); return; }
      if (to.tabIndex < 0 && !to.hasAttribute('tabindex')) to.tabIndex = -1;
      to.focus({ preventScroll: true });
    };
    job = requestAnimationFrame(step);
  });
}


{
const $=s=>document.querySelector(s), root=document.documentElement, calmQ=matchMedia('(prefers-reduced-motion: reduce)');
const cl=(v,a=0,b=1)=>Math.min(b,Math.max(a,v)), lerp=(a,b,t)=>a+(b-a)*t;
const seg=(p,a,b)=>{const t=cl((p-a)/(b-a));return t*t*(3-2*t)}, lin=(p,a,b)=>cl((p-a)/(b-a));

/* ---------- the two drawings: brush strokes on drawOff's 1000 x 750 canvas ---------- */
const path=document.createElementNS('http://www.w3.org/2000/svg','path');
const S=(c,w,d)=>{path.setAttribute('d',d);const L=path.getTotalLength(),n=Math.max(2,Math.ceil(L/7)),pts=[];for(let i=0;i<=n;i++){const q=path.getPointAtLength(L*i/n);const l=pts.at(-1);pts.push([q.x,q.y,l&&Math.hypot(q.x-l[0],q.y-l[1])>12])}return{c,w,pts,L}};
const O=(c,w,x,y,rx,ry,r=0,wob=0)=>{const pts=[],n=64;for(let i=0;i<=n+3;i++){const a=i/n*6.283-1.7,k=1+wob*Math.sin(a*3+x)+i*.0004,u=Math.cos(a)*rx*k,v=Math.sin(a)*ry*k;pts.push([x+u*Math.cos(r)-v*Math.sin(r),y+u*Math.sin(r)+v*Math.cos(r)])}return{c,w,pts,L:3.2*(rx+ry)}};
/* fill the way people really fill: one fat brush going back and forth */
const F=(c,w,x,y,rx,ry,r=0,gap=.62)=>{const pts=[];let s=1;rx-=w/2;ry-=w/2;for(let v=-ry;v<=ry;v+=w*gap){const h=rx*Math.sqrt(Math.max(0,1-(v/ry)**2));for(const u of[-s*h,s*h])pts.push([x+u*Math.cos(r)-v*Math.sin(r),y+u*Math.sin(r)+v*Math.cos(r)]);s=-s}const o=[];for(let i=1;i<pts.length;i++){const[a,b]=[pts[i-1],pts[i]];for(let k=0;k<6;k++)o.push([lerp(a[0],b[0],k/6),lerp(a[1],b[1],k/6)])}o.push(pts.at(-1));return{c,w,pts:o,L:o.length*14}};
const D=(c,w,x,y)=>({c,w,pts:[[x,y],[x+.5,y]],L:30});
const tan='#d8a06a',dk='#3a2350',pk='#f39ab4',or='#f0762b',gr='#3f9d5a',id='#4338ca',rz='#b5164a';
const nova=[F(tan,34,432,160,46,128,-.12),F(tan,34,560,158,46,128,.14),F(tan,40,497,335,142,116),O(dk,9,432,160,50,132,-.12),O(dk,9,560,158,50,132,.14),F(tan,40,497,335,146,120),S(dk,9,'M392 262C330 330 352 440 497 452C642 440 664 330 602 262'),D(dk,30,444,330),D(dk,30,552,330),S(dk,9,'M482 374L514 374L498 392ZM498 392L498 408M498 408Q478 428 460 412M498 408Q518 428 536 412'),
 F(tan,40,497,578,160,142),S(dk,9,'M408 442C330 500 318 690 400 712L598 712C678 690 668 500 588 442'),F('#f6dfc4',34,497,600,88,92),D('#fff',9,450,323),D('#fff',9,558,323),F(pk,26,432,166,24,86,-.12,.8),F(pk,26,560,164,24,86,.14,.8),S(dk,5,'M400 372L318 360M402 390L322 402M594 372L676 360M592 390L674 402'),F(pk,18,398,382,26,14),F(pk,18,598,382,26,14),
 F(or,24,712,560,40,96,.5),S('#a8430f',7,'M728 512L752 524M704 556L728 568M682 602L700 611'),S(gr,14,'M762 480Q766 430 800 410M762 480Q790 446 832 448M762 480Q742 446 750 412'),S(dk,9,'M606 520Q660 520 690 556'),S(dk,9,'M392 520Q420 570 452 560'),S(gr,16,'M70 716L110 672L132 716L170 664L196 716L240 684L262 716M716 716L756 676L786 716L826 662L852 716L900 676L930 716'),F('#ffc93c',34,160,150,64,64),S('#ffc93c',12,'M160 58L160 34M252 150L280 150M226 86L246 66M94 86L74 66M68 150L42 150M226 214L244 234M94 214L74 234')];
const pip=[S(id,14,'M420 268C330 190 300 60 352 40C420 30 450 160 466 250'),S(id,14,'M548 250C560 130 610 28 668 52C712 82 660 128 742 166'),O(id,14,506,360,150,122,.05,.04),S(rz,17,'M408 306L476 336M606 296L540 334'),D('#141232',34,452,360),D('#141232',26,560,356),S(id,10,'M494 392L522 390L508 406Z'),S('#141232',9,'M440 424Q506 462 578 416'),S('#141232',7,'M494 442L494 476L510 476L511 444M511 476L528 474L528 440'),
 S(id,14,'M508 484C500 540 516 580 506 628'),F(rz,30,420,582,74,86,.35,.75),S(id,14,'M506 628L440 712L410 706M506 628L572 712L604 704'),S(id,14,'M506 530L648 520'),S(id,14,'M506 534L392 470L372 492'),S('#7a7f9c',24,'M676 560L700 452L790 240'),S(rz,15,'M648 440L742 484'),S('#2b2d3f',20,'M676 560L694 484'),S('#d8dcf2',8,'M716 442L786 262'),F(id,28,398,650,28,26),S(or,30,'M790 668L826 656M862 640L900 622'),S(gr,10,'M912 616L946 588M912 616L952 612'),S(or,14,'M752 676L766 672'),S(or,15,'M142 262Q74 236 74 296Q76 350 142 334L142 302L112 302M168 340L168 250Q226 250 220 280Q214 300 170 298L226 340M250 340L250 250Q308 250 302 280Q296 300 252 298L308 340'),S('#141232',6,'M340 392L250 372M344 412L254 424M668 388L756 370')];
for(const a of[nova,pip]){const n=a.reduce((s,k)=>s+Math.sqrt(k.L)+3,0);let t=0;a.forEach(k=>{k.a=t/n;t+=Math.sqrt(k.L)+3;k.b=t/n})}
/* the hero stops at 41 s: make that exactly the finished faces */
const faceEnd=[nova[9].b,pip[8].b], warp=(u,i)=>u<19/60?u/(19/60)*faceEnd[i]:lerp(faceEnd[i],1,(u-19/60)/(41/60));

const P=[{el:$('#pL'),tag:$('#tL'),vote:$('#vL'),score:$('#sL'),name:'Nova',art:nova,ai:88,tint:'#a3123f'},{el:$('#pR'),tag:$('#tR'),vote:$('#vR'),score:$('#sR'),name:'Pip',art:pip,ai:61}];
const crownSvg='<svg class="crown off" viewBox="0 0 300 190" aria-hidden="true"><path pathLength="1" d="M34 158L16 48L92 104L150 18L208 104L284 48L266 158Z" stroke="#ffc93c" stroke-width="34" fill="#ffc93c"/><path pathLength="1" d="M34 158L16 48L92 104L150 18L208 104L284 48L266 158Z" stroke="#3a2350" stroke-width="9"/><path pathLength="1" d="M52 128L248 128" stroke="#3a2350" stroke-width="7"/></svg>';
P.forEach((q,i)=>{q.cv=q.el.querySelector('canvas');q.g=q.cv.getContext('2d');q.replay=1;q.key='';q.el.insertAdjacentHTML('beforeend',crownSvg);q.crown=q.el.querySelector('.crown')});

const line=(g,k,u)=>{const n=u>=1?k.pts.length:Math.max(1,Math.ceil(k.pts.length*u));g.strokeStyle=k.c;g.lineWidth=k.w;g.beginPath();g.moveTo(...k.pts[0]);for(let i=1;i<n;i++){const q=k.pts[i];q[2]===true?g.moveTo(q[0],q[1]):g.lineTo(q[0],q[1])}if(n<2)g.lineTo(k.pts[0][0]+.1,k.pts[0][1]);g.stroke();return k.pts[n-1]};
const scrib=[0,1].map(i=>{const pts=[];for(let k=0;k<=4;k++){const y=310+k*42+(k%2?14:-10);pts.push([k%2?920-i*50:90+i*30,y+(i?18:0)])}const o=[];for(let k=1;k<pts.length;k++)for(let j=0;j<14;j++)o.push([lerp(pts[k-1][0],pts[k][0],j/14),lerp(pts[k-1][1],pts[k][1],j/14)+Math.sin(j/14*3.14)*-9]);return{c:rz,w:26,pts:o}});
function paint(i,u,note,strike,mine){
  const q=P[i],key=mine?'m'+mineV+'-'+fontV:[u.toFixed(4),note.toFixed(3),strike.toFixed(3),fontV].join();if(key===q.key)return;q.key=key;
  const g=q.g;g.setTransform(1,0,0,1,0,0);g.clearRect(0,0,q.cv.width,q.cv.height);g.scale(q.cv.width/1000,q.cv.height/750);g.lineCap=g.lineJoin='round';
  if(mine){if(!strokes.length){g.fillStyle='#6b6f96';g.font="88px 'Gochi Hand',cursive";g.textAlign='center';g.fillText('draw a bunny here',500,390)}for(const k of strokes)line(g,k,1);return}
  let tip=null;for(const k of q.art){if(u<=k.a)break;const v=(u-k.a)/(k.b-k.a);const e=line(g,k,v);if(v<1)tip=[e,k]}
  if(tip){g.lineWidth=5;g.strokeStyle='#141232';g.beginPath();g.arc(...tip[0],tip[1].w/2+13,0,7);g.stroke()}
  if(note>0){g.save();g.beginPath();g.rect(0,0,1000*note,750);g.clip();g.font="270px 'Gochi Hand',cursive";g.textAlign='center';g.textBaseline='middle';const t=i?'lovely!':'They’re both',f=Math.min(1,900/g.measureText(t).width);g.translate(500,390);g.scale(f*(i?.95:1),f*(i?.95:1));g.rotate(-.05);g.strokeStyle='#f7f7ff';g.lineWidth=70/f;g.strokeText(t,0,0);g.fillStyle='#141232';g.fillText(t,0,0);g.restore()}
  if(strike>0)line(g,scrib[i],strike);
}

/* ---------- where the sheets are, per scene ---------- */
let W,H,M,mob,keys,seatPos,padW,vote=null,fontV=0;
const win=()=>vote??0; // no vote: 2-2 after the AI's vote, and its score settles ties
const at=(x,y,w,r=0)=>({x,y,w,r});           // centre, width, degrees
function measure(){
  const st=$('#stage');W=st.clientWidth;H=st.clientHeight;M=cl(W*.03,20,44);mob=W<=760||W/H<.85;root.classList.toggle('mob',mob);
  const capH=$('#yours').offsetHeight,ckB=84+$('#clock').offsetHeight,topY=Math.max(84+capH+(mob?38:26),ckB+(mob?20:34),mob?0:H*.29), px=Math.min(1600,Math.round((mob?W:W*.62)*Math.min(2,devicePixelRatio||1)));
  P.forEach(q=>{if(q.cv.width!==px){q.cv.width=px;q.cv.height=px*.75;q.key=''}});
  const pair=(w,y,gap,r=0)=>[at(W/2-w/2-gap/2,y,w,-r),at(W/2+w/2+gap/2,y,w,r)];
  let hero,duel,zoom,vt,ai,crown,seats,back,end;
  if(mob){
    const hh=$('#hero').offsetHeight+80, a=(H-topY-60)/2, w=Math.min(W-2*M,(a-14)/.75);
    hero=[at(W*.46,hh+64+W*.4*.75,W*.8,-3),at(W*.6,hh+64+W*.4*.75+W*.5,W*.8,4)];
    duel=[at(W/2,topY+w*.375+22,w),at(W/2,topY+w*1.125+66,w)];
    zoom=[at(W*.38,topY+W*.5+10,W*1.24),at(W*.62,topY+W*1.43+48,W*1.24)];
    vt=duel;{const w=Math.min(W*.54,(H-topY-90)/1.5);ai=[at(M+w/2,topY+12+w*.375,w),at(M+w/2,topY+60+w*1.125,w)]}
    crown=i=>i===win()?at(W/2,H*.56,W-2*M,-2):at(W*.7,H*.56+W*.52,W*.42,13);
    const sw=(W-2*M-10)/2,sh=Math.min(sw*.75,(H-topY-60)/4);
    const cx=i=>M+sw/2+(i%2)*(sw+10),cy=i=>topY-14+sh/2+(i>>1)*(sh+10)+(i>1?0:0);
    seatPos=[...Array(8)].map((_,i)=>({x:cx(i),y:cy(i)+(i>1?14:14),w:sw,h:sh}));
    seats=i=>at(seatPos[i].x,seatPos[i].y,Math.min(sw,sh/.75));
    const lb=84+$('#lost').offsetHeight+44,lw=Math.min(W-2*M,(H-lb-110)/.75);back=i=>i===win()?at(W/2,Math.max(H*.54,lb+lw*.375),lw):at(W*1.8,H*.6,W*.6,20);
    padW=Math.min(W-2*M,(H-topY-226)/.75);
    end=i=>i===win()?at(W-M-W*.14,H-46-W*.105-20,W*.28,3):at(M+padW/2,topY+4+padW*.375,padW);
  }else{
    const hh=$('#hero').offsetHeight+80, w=Math.min((W-2*M-28)/2,(H-topY-74)/.75), hw=Math.min(W*.455,H*.95);
    hero=[at(W*.262,hh+54+hw*.375,hw,-1.6),at(W*.738,hh+76+hw*.375,hw,1.8)];
    duel=pair(w,topY+34+w*.375,28);
    const z=Math.max(W*.66,w*1.35);zoom=[at(W/2-z/2-12,topY+44+z*.375,z),at(W/2+z/2+12,topY+44+z*.375,z)];
    vt=pair(w*.97,topY+28+w*.36,Math.min(90,W-2*M-2*w));
    const aw=Math.min((W-2*M-60)/2,(H-topY-60-Math.min(170,H*.19))/.75);ai=pair(aw,topY+20+aw*.375,Math.min(W*.12,W-2*M-2*aw));
    const cw=Math.min(W*.6,H*.7/.75);crown=i=>i===win()?at(W-M-cw/2-W*.03,H*.555,cw,2):at(M+cw*.2,H*.3,cw*.36,-9);
    const g=14,sw=Math.min((W-2*M-3*g)/4,(H-topY-60-g)/2/.75),sh=sw*.75,x0=M;
    seatPos=[...Array(8)].map((_,i)=>({x:x0+sw/2+(i%4)*(sw+g)*((W-2*M-sw)/(3*(sw+g))),y:topY+18+sh/2+(i>>2)*(sh+g),w:sw,h:sh}));
    seats=i=>at(seatPos[i].x,seatPos[i].y,sw);
    const bw=Math.min(W*.54,(H-ckB-76)/.75);back=i=>i===win()?at(W-M-bw/2,ckB+44+bw*.375,bw):at(W*1.5,H*.6,W*.4,20);
    padW=Math.min(W*.56,(H-topY-96)/.75);
    const rw=Math.min(W-3*M-padW-20,W*.31,(H-topY-270)/.75);end=i=>i===win()?at(W-M-rw/2,Math.max(topY+58,$('#clock').offsetHeight+130)+rw*.375,rw,1.5):at(M+padW/2,topY+14+padW*.375,padW);
  }
  const f=x=>typeof x==='function'?x:i=>x[i];
  keys=[[0,hero],[.35,hero],[1.05,duel],[1.65,duel],[2.05,zoom],[2.75,zoom],[3.15,duel],[4.7,duel],[4.95,vt],[6.25,vt],[6.6,ai],[7.6,ai],[8.15,crown],[9,crown],[9.5,seats],[10.55,seats],[11.1,back],[12.3,back],[12.95,end],[99,end]].map(([t,x])=>[t,f(x)]);
  const vh=innerHeight, u=root.clientWidth<=760?.8:1;scr=vh*u;$('#track').style.height=13.2*scr+vh+'px';
  document.querySelectorAll('.land[data-at]').forEach(l=>l.style.top=l.dataset.at*scr+'px');
  $('#stage').style.setProperty('--h',H+'px');
  force=true;
}
let scr=1,force=true;
function pose(p,i){let k=1;while(p>keys[k][0])k++;const[a,A]=keys[k-1],[b,B]=keys[k];const lag=i*.04*(b-a),t=seg(p,a+lag,b-.04*(b-a)+lag),s=A(i),e=B(i);return at(lerp(s.x,e.x,t),lerp(s.y,e.y,t),lerp(s.w,e.w,t),lerp(s.r,e.r,t))}

/* ---------- judges ---------- */
const chips=[['Moss',0,5],['Juno',1,5.14],['Ravi',1,5.28],['AI',0,7.2]].map(([n,s,t])=>{const el=document.createElement('div');el.className='chip off';el.textContent=n;$('#stage').append(el);return{el,s,t,k:0}});
const you={el:Object.assign(document.createElement('div'),{className:'chip you off',textContent:'You'}),s:0,t:4,k:0,you:1};$('#stage').append(you.el);chips.push(you);
P.forEach((q,i)=>q.vote.firstChild.addEventListener('click',()=>{vote=vote===i?null:i;P.forEach((o,j)=>{const b=o.vote.firstChild;b.setAttribute('aria-pressed',vote===j);b.textContent=vote===j?'You picked '+o.name:'Vote for '+o.name});
  if(vote!==null){you.s=vote;you.k=0;you.from=1}
  $('#voteCap').textContent=vote===null?'Pip leads. Your vote?':vote?'Three to one. Ouch.':'Two all. Tense.';$('#aiCap').textContent=vote===1?'The AI gets one vote. Not enough.':'The AI breaks the tie.';wins();force=true}));
function wins(){$('#win').textContent=P[win()].name+' wins!';$('#delta').textContent='+20 rating'}wins();
['Moss','Juno','Ravi','You','Open','Open'].forEach((n,i)=>{const d=document.createElement('div');d.className='seat off'+(i>2?' free':'');d.textContent=n;d.insertAdjacentHTML('afterbegin','<small>Judge</small>');$('#seats').append(d)});
const seatEls=[...$('#seats').children];

/* ---------- replay on press, reconnect button ---------- */
P.forEach((q,i)=>{const go=()=>{if(!padOn(i))q.replay=0};q.el.addEventListener('click',go);q.el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();go()}})});
$('#back button').addEventListener('click',()=>{P[win()].replay=0});

/* ---------- your sheet ---------- */
let strokes=[],redo=[],mineV=0,ink='#4338ca',size=12,t0=0,over=false,cur=null;
const padOn=i=>p>12.85&&i!==win();
const inks=[['#4338ca','Indigo'],['#141232','Black'],['#d8a06a','Tan'],['#f39ab4','Pink'],['#f0762b','Orange'],['#3f9d5a','Green']];
$('#tools').innerHTML=inks.map(([c,n],i)=>`<button class="ink" style="--c:${c}" aria-label="${n}" aria-pressed="${!i}"><i></i></button>`).join('')+'<button class="btn btn-quiet" id="sz" aria-label="Brush size">Thin</button><button class="btn btn-quiet" id="un">Undo</button>';
$('#tools').addEventListener('click',e=>{const b=e.target.closest('.ink');if(!b)return;ink=inks[[...$('#tools').querySelectorAll('.ink')].indexOf(b)][0];$('#tools').querySelectorAll('.ink').forEach(o=>o.setAttribute('aria-pressed',o===b))});
$('#sz').onclick=()=>{size=size===12?38:12;$('#sz').textContent=size===12?'Thin':'Thick'};
$('#un').onclick=()=>{if(over){strokes=[];over=false;t0=0;$('#un').textContent='Undo';$('#say').textContent='Start drawing and the clock starts too.'}else strokes.pop();mineV++;force=true};
P.forEach((q,i)=>{
  const pt=e=>{const r=q.cv.getBoundingClientRect();return[cl((e.clientX-r.left)/r.width)*1000,cl((e.clientY-r.top)/r.height)*750]};
  q.el.addEventListener('pointerdown',e=>{if(!padOn(i)||over||e.button)return;e.preventDefault();q.el.setPointerCapture(e.pointerId);if(!t0){t0=performance.now();$('#say').textContent=P[win()].name+' is drawing too. No pressure.'}cur={c:ink,w:size,pts:[pt(e)]};strokes.push(cur);mineV++});
  q.el.addEventListener('pointermove',e=>{if(!cur||!padOn(i))return;for(const v of(e.getCoalescedEvents?.()??[e]))cur.pts.push(pt(v));mineV++});
  for(const t of['pointerup','pointercancel','lostpointercapture'])q.el.addEventListener(t,()=>cur=null);
});

/* ---------- the frame ---------- */
const mix=(a,b,t)=>'rgb('+[1,3,5].map(k=>Math.round(lerp(parseInt(a.slice(k,k+2),16),parseInt(b.slice(k,k+2),16),t)))+')';
const grounds=[[0,'#b5164a'],[.5,'#b5164a'],[1.1,'#1b1840'],[3.6,'#1b1840'],[4,'#b5164a'],[6.2,'#b5164a'],[6.6,'#1b1840'],[7.7,'#1b1840'],[8.1,'#b5164a'],[9.1,'#b5164a'],[9.5,'#1b1840'],[10.6,'#1b1840'],[11,'#1b1840'],[12.3,'#1b1840'],[12.9,'#b5164a'],[99,'#b5164a']];
const caps=[...document.querySelectorAll('.cap')].map(el=>{const[a,b]=el.dataset.s.split(' ').map(Number);return{el,a,b}});
const cb=$('#clock b'),cs=$('#clock span');let p=0,raw=0,last=0,intro=0,job=0,bg='';
const put=(el,x,y,s='')=>{el.style.transform=`translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)${s}`};
const on=(el,v)=>el.classList.toggle('on',v),off=(el,v)=>el.classList.toggle('off',v),txt=(el,v)=>{if(el.textContent!==v)el.textContent=v};
function frame(now){
  const dt=Math.min(.05,(now-last)/1000);last=now;
  raw=cl(scrollY/scr,0,13.2);
  if(calmQ.matches){const rests=[0,1.4,2.4,3.4,4.6,5.8,7.4,8.6,10.2,12,13.2];p=rests.reduce((a,b)=>Math.abs(b-raw)<Math.abs(a-raw)?b:a);intro=1}
  else{p+=(raw-p)*(1-Math.exp(-dt*12));if(Math.abs(raw-p)<.0004)p=raw;intro=raw>.02?1:Math.min(1,intro+dt/(again?.3:1.7))}
  if(intro>=1&&!again){try{sessionStorage.drawoffSeen=1}catch{}}
  const w=win(),o=1-w;
  let g=1;while(p>grounds[g][0])g++;const c=mix(grounds[g-1][1],grounds[g][1],seg(p,grounds[g-1][0],grounds[g][0]));if(c!==bg){bg=c;$('#stage').style.background=c}
  caps.forEach(k=>on(k.el,p>=k.a&&p<=k.b));
  /* time */
  let clock=lerp(41,0,lin(p,.5,3.2)),u=(60-clock)/60*(calmQ.matches?1:1);
  if(p<.5)u=19/60*(1-(1-intro)**1.6);
  const el=t0?cl((now-t0)/6e4):0;if(el>=1&&!over){over=true;cur=null;$('#say').textContent='Pens down. Now you need a judge.';$('#un').textContent='Again'}
  let show='',lab='';
  if(p>.9&&p<3.65){show=Math.ceil(clock);lab='seconds left to draw'}
  else if(p>4.85&&p<6.25){show=Math.ceil(lerp(15,0,lin(p,5,6.2)));lab='seconds left to vote'}
  else if(p>10.95&&p<12.3&&!mob||mob&&p>10.95&&p<12.3){show=Math.ceil(lerp(60,37,lin(p,11.1,11.7)));lab='seconds your seat waits'}
  else if(p>12.75){show=Math.ceil(60*(1-el));lab=over?'time’s up':'seconds left to draw'}
  $('#clock').classList.toggle('gone',show==='');if(show!==''){txt(cb,''+show);txt(cs,lab)}
  $('#lost').style.setProperty('--x',0);
  /* sheets */
  const note=seg(p,3.7,3.98)*(1-seg(p,4.72,4.92)),strike=lin(p,4.25,4.56)*(1-seg(p,4.68,4.86));
  P.forEach((q,i)=>{
    const s=pose(p,i),k=s.w/800,h=s.w*.75,mine=padOn(i);
    q.s=s;q.el.style.transform=`translate3d(${s.x}px,${s.y}px,0) rotate(${s.r}deg) scale(${k}) translate(-400px,-300px)`;
    q.el.style.zIndex=p>7.7&&i===w&&p<12.6?3:2;off(q.el,s.x-s.w>W*1.05||s.y-h/2>H+40);
    if(q.replay<1)q.replay=calmQ.matches?1:Math.min(1,q.replay+dt/1.8);
    let v=warp(u,i);
    if(i===w&&p>11.1&&p<12.4)v=p<11.25?1-seg(p,11.1,11.2):lin(p,11.3,12);
    if(i===w&&p>12.7&&t0&&!over)v=warp(el,i);
    if(p>12.4&&i===o&&!mine)v=0;
    q.el.classList.toggle('pad',mine);q.el.setAttribute('aria-label',mine?'Your sheet. Draw a bunny here.':q.name+'’s drawing. Press to replay it.');
    paint(i,v*(q.replay<1?1-(1-q.replay)**1.5:1),note,strike,mine);
    /* name */
    const L=s.x-s.w/2,T=s.y-h/2,tv=p>.55&&!(p>7.7&&p<9.3)&&!(p>9.3&&p<10.75)&&!(p>10.75&&p<12.6&&i===o)||p>=0&&p<=.55&&false;
    q.tag.style.opacity=tv?1:0;put(q.tag,Math.max(M,L)+(p>1.7&&p<3.1&&i&&!mob?0:0),T-34);
    txt(q.tag.firstChild,p>12.6&&i===o?'You':q.name);
    const n=chips.filter(c=>c.s===i&&c.k>.5&&(!c.you||vote!==null)).length;txt(q.tag.lastChild,p>4.9&&p<7.7&&s.w>260?n+(n===1?' vote':' votes'):'');
    /* vote button */
    const vb=p>4.95&&p<6.25;on(q.vote,vb);if(vb||force)put(q.vote,s.x-q.vote.offsetWidth/2,T+h-(mob?58:24));
    /* AI */
    const sv=p>6.65&&p<7.65;on(q.score,sv);if(p>6.3&&p<8){if(mob){put(q.score,L+s.w+16,T);q.score.style.width=W-M-L-s.w-16+'px'}else{put(q.score,L,T+h+26);q.score.style.width=s.w+'px'}txt(q.score.firstChild,''+Math.round(q.ai*seg(p,6.65+i*.12,7.15+i*.12)))}
    /* crown */
    const cr=i===w?seg(p,8.2,8.75)*(1-seg(p,9.1,9.3)):0;off(q.crown,cr<=0);if(cr>0){const a=q.crown.children;[...a].forEach((x,j)=>{x.style.strokeDasharray='1 1';x.style.strokeDashoffset=1-lin(cr,j*.25,.55+j*.2);x.style.visibility=lin(cr,j*.25,.55+j*.2)>0?'':'hidden'});a[0].style.fillOpacity=lin(cr,.3,.6)}
  });
  /* judges fly from the bottom edge and stick to the sheet they pick */
  const slot=[0,0];
  chips.forEach(c=>{const want=c.you?(vote!==null&&p>4.95&&p<7.7):(p>c.t&&p<7.7);c.k=calmQ.matches?+want:c.k+((want?1:0)-c.k)*(1-Math.exp(-dt*11));if(Math.abs(c.k-(want?1:0))<.002)c.k=+want;off(c.el,c.k<.02);if(c.k<.02)return;
    const q=P[c.s].s,x=q.x+q.w/2-c.el.offsetWidth-slot[c.s],y=q.y-q.w*.375-28;slot[c.s]+=c.el.offsetWidth+4;put(c.el,lerp(W/2,x,c.k),lerp(H+30,y,c.k)-Math.sin(c.k*3.14)*60,` rotate(${((1-c.k)*-20).toFixed(1)}deg)`)});
  /* seats */
  seatEls.forEach((d,i)=>{const s=seatPos[i+2],k=seg(p,9.4+i*.06,9.75+i*.06)*(1-seg(p,10.6,10.85));off(d,k<=0);if(k>0){d.style.width=s.w+'px';d.style.height=s.h+'px';put(d,s.x-s.w/2,s.y-s.h/2+(1-k)*(H-s.y+s.h))}});
  on($('#back'),p>11.2&&p<12.3);
  const e=p>12.9;for(const id of['#tools','#out','#foot'])on($(id),e&&!(mob&&id==='#foot'&&H<700));$('#go').classList.toggle('gone',p>12.4);
  if(p>12.4||force){const a=pose(99-.001,o),b=pose(99-.001,w),bt=b.y+b.w*.375;put($('#tools'),a.x-a.w/2-(mob?0:4),a.y+a.w*.375+(mob?14:18));if(mob)put($('#out'),M,a.y+a.w*.375+72);else put($('#out'),b.x-b.w/2,bt+26);$('#out').style.maxWidth=(mob?W-3*M-b.w:b.w)+'px'}
  force=false;job=document.hidden?0:requestAnimationFrame(frame);
}
let again=false;try{again=!!sessionStorage.drawoffSeen}catch{}
if(!again&&!calmQ.matches)root.classList.add('first');
measure();coastScroll();travelLinks();
new ResizeObserver(measure).observe($('#stage'));addEventListener('resize',measure);
document.fonts.load("40px 'Gochi Hand'").catch(()=>{});document.fonts.ready.then(()=>{fontV++;measure()});document.fonts.addEventListener?.('loadingdone',()=>{fontV++;measure()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!job)job=requestAnimationFrame(frame)});
p=cl(scrollY/scr,0,13.2);job=requestAnimationFrame(frame);
}

// Simulated human taps: the current app math against the proposed fit.
// Run: node bench/sim/tap.mjs
let s=7; const r=()=>{s=(s*1664525+1013904223)>>>0;return s/2**32}; const g=()=>Math.sqrt(-2*Math.log(r()+1e-12))*Math.cos(2*Math.PI*r());
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
function current(all){const t=all.slice(-8);const iv=t.slice(1).map((x,i)=>x-t[i]);const rec=iv.slice(-6);const m=mean(rec);
 const c=iv.length<3?0:Math.max(0,1-mean(rec.map(x=>Math.abs(x-m)))/m);
 return {bpm:Math.max(30,Math.min(240,Math.round(60000/m))),lock:t.length>=6&&c>=.93}}
function fit(all,N=32){const t=all.slice(-N);const iv=t.slice(1).map((x,i)=>x-t[i]);const med=[...iv].sort((a,b)=>a-b)[iv.length>>1];
 let idx=[0];for(const d of iv)idx.push(idx.at(-1)+Math.max(1,Math.round(d/med)));
 const mi=mean(idx),mt=mean(t);let n=0,d=0;idx.forEach((x,i)=>{n+=(x-mi)*(t[i]-mt);d+=(x-mi)**2});const p=n/d;
 const res=idx.map((x,i)=>t[i]-mt-p*(x-mi));const sd=Math.sqrt(res.reduce((a,b)=>a+b*b,0)/Math.max(1,t.length-2));
 return {bpm:60000/p,err:60000/p/p*sd/Math.sqrt(d)}}
const T=20000;
for(const jit of [12,20,30])for(const bpm of [90,128,174]){const P=60000/bpm;const row={jit,bpm};
 for(const n of [4,8,16]){let a=0,b=0,c1=0,f1=0;for(let k=0;k<T;k++){const t=Array.from({length:n},(_,i)=>i*P+g()*jit);const x=Math.abs(current(t).bpm-bpm),y=Math.abs(fit(t).bpm-bpm);a+=x;b+=y;c1+=x<=1;f1+=y<=1}
  row['now'+n]=(a/T).toFixed(1)+' ('+(100*c1/T).toFixed(0)+'%)';row['fit'+n]=(b/T).toFixed(1)+' ('+(100*f1/T).toFixed(0)+'%)'}
 // first lock error in the current app
 let e=0,w=0,L=0;for(let k=0;k<T;k++){const t=[];for(let i=0;i<16;i++){t.push(i*P+g()*jit);const c=current(t);if(c.lock){L++;const x=Math.abs(c.bpm-bpm);e+=x;w+=x>=2;break}}}
 row.lockErr=(e/L).toFixed(1);row.lockOff2=(100*w/L).toFixed(0)+'%';
 // one missed tap in 12
 let m1=0,m2=0;for(let k=0;k<T;k++){const t=[];for(let i=0;i<12;i++)if(i!==8)t.push(i*P+g()*jit);m1+=Math.abs(current(t).bpm-bpm);m2+=Math.abs(fit(t).bpm-bpm)}
 row.missNow=(m1/T).toFixed(1);row.missFit=(m2/T).toFixed(1);
 console.log(JSON.stringify(row))}

// Proposed lock rule: at least 8 taps and the 95% error under 1 BPM.
for(const jit of [12,20,30])for(const bpm of [90,128,174]){const P=60000/bpm;let L=0,w=0,n=0,never=0;for(let k=0;k<T;k++){const t=[];let done=false;for(let i=0;i<32;i++){t.push(i*P+g()*jit);if(t.length<8)continue;const f=fit(t);if(1.96*f.err<1){L++;n+=t.length;w+=Math.abs(f.bpm-bpm)>=2;done=true;break}}if(!done)never++}
 console.log(`lock rule  jitter ${jit}  ${bpm} BPM  first lock 2+ off ${(100*w/L).toFixed(1)}%  taps ${(n/L).toFixed(1)}  never in 32 taps ${(100*never/T).toFixed(0)}%`)}

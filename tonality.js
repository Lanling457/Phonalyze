(() => {
  // Relative pitch-class weights: tonic, scale degrees, and chromatic tones.
  const profiles=[
    [1,-.65,.24,-.55,.58,.38,-.58,.72,-.64,.22,-.48,.16],
    [1,-.63,.22,.57,-.58,.35,-.62,.69,.32,-.58,.24,-.08]
  ];
  const keys=Array.from({length:24},(_,k)=>{
    const row=profiles[k>=12?1:0], mean=row.reduce((a,b)=>a+b)/12;
    const norm=Math.hypot(...row.map(x=>x-mean));
    return row.map((_,i)=>(row[(i+24-k)%12]-mean)/norm);
  });
  const label=k=>'C D♭ D E♭ E F F♯ G A♭ A B♭ B'.split(' ')[k%12]+(k>=12?' 小调':' 大调');
  const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0);
  function identify(rows) {
    const n=rows.length;
    if(n<4)return [];
    // Prefix evidence lets all possible boundaries be compared in O(24*n).
    const sums=[new Float64Array(12)];
    for(const row of rows){
      const total=row.reduce((a,b)=>a+b,0);
      sums.push(sums.at(-1).map((x,i)=>x+row[i]/Math.max(4,total)));
    }
    const min=Math.min(n,14), penalty=1.65;
    const best=new Float64Array(n+1).fill(-Infinity), back=[], open=new Float64Array(24).fill(-Infinity);
    const starts=new Int32Array(24);
    best[0]=0;
    for(let end=min;end<=n;end++){
      const start=end-min;
      for(let k=0;k<24;k++){
        const cost=best[start]-dot(keys[k],sums[start])-(start?penalty:0);
        if(cost>open[k]) { open[k]=cost; starts[k]=start; }
        const score=open[k]+dot(keys[k],sums[end]);
        if(score>best[end]) {
          best[end]=score;
          back[end]={start:starts[k],key:k};
        }
      }
    }
    const segments=[];
    for(let end=n;end>0;){
      const {start,key}=back[end];
      const evidence=sums[end].map((x,i)=>x-sums[start][i]);
      const total=evidence.reduce((a,b)=>a+b,0);
      const score=dot(keys[key],evidence);
      if(total<3 || evidence.filter(x=>x>total*.045).length<3 || score<.055*total) return [];
      segments.push({start,key,name:label(key)});
      end=start;
    }
    return segments.reverse();
  }

  function at(segments,time) {
    return segments?.findLast(seg=>seg.start<=time);
  }
  globalThis.Tonality={identify,at};
})();

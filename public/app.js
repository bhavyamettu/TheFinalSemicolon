// THE FINAL SEMICOLON frontend. No build step. All game logic lives on the server; this file only renders and calls the API.
const {useState,useEffect,useRef}=React;
const html=htm.bind(React.createElement);
const TIER_OF=[0,0,0,1,1,1,2,2,3,4],TN=['Easy','Medium','Hard','Very Hard','Final Boss'],PTS=[10,20,30,40,50],SYM=['○','△','□','◇','✕'],MAX=240;
const fmt=s=>String(Math.floor(s/60)).padStart(2,'0')+':'+String(Math.floor(s%60)).padStart(2,'0');
const api=async(m,p,b,tok)=>{try{const r=await fetch(p,{method:m,credentials:'same-origin',headers:{'Content-Type':'application/json',...(tok?{Authorization:'Bearer '+tok}:{})},body:b?JSON.stringify(b):undefined});let j=null;try{j=await r.json()}catch(e){}return{s:r.status,j}}catch(e){return{s:0,j:null}}};
function useNow(ms){const[n,setN]=useState(Date.now());useEffect(()=>{const t=setInterval(()=>setN(Date.now()),ms||250);return()=>clearInterval(t)},[]);return n}
const Syms=()=>html`<div class="syms" aria-hidden="true"><span>○</span><span>△</span><span>□</span></div>`;

function Light({game,gRecv,now}){
  if(!game)return null;
  const rem=game.remainingMs!=null?Math.max(0,Math.ceil((game.remainingMs-Math.max(0,now-gRecv))/1000)):null;
  const red=game.status==='running'&&game.light==='red';
  const cls=game.status==='running'?(red?'r':'g'):'p';
  const txt=game.status==='running'?(red?'RED LIGHT':'GREEN LIGHT'):game.status==='paused'?'PAUSED':game.status==='closed'?'CLOSED':'LOBBY';
  // the doll faces the players on green and turns her back on red; both images are always loaded so the swap is instant
  return html`<span class=${'lightbox'+(red?' red':'')}><img class="doll f" src="/doll-front.png" alt="" aria-hidden="true" draggable="false"/><img class="doll b" src="/doll-back.png" alt="" aria-hidden="true" draggable="false"/>
    <span class=${'pill '+cls} role="status">● ${txt}${rem!=null&&game.status==='running'?' · '+rem+'s':''}</span></span>`;
}

function Welcome({onRegister}){
  const[name,setName]=useState(''),[reg,setReg]=useState(''),[err,setErr]=useState(''),[busy,setBusy]=useState(false);
  const go=async()=>{setBusy(true);setErr(await onRegister(name,reg));setBusy(false)};
  return html`<div class="wrap">
    <${Syms}/><h1 class="disp">The Final Semicolon</h1>
    <p class="tagl">Every Line Matters. One Right Order. Perfect Execution.</p>
    <div class="card"><h2 class="disp">Register to play</h2>
      <div class="form">
        <label>Full name<input value=${name} onInput=${e=>setName(e.target.value)} maxlength="60" autocomplete="off" placeholder="Your full name"/></label>
        <label>Registration number<input value=${reg} onInput=${e=>setReg(e.target.value)} maxlength="30" autocomplete="off" placeholder="e.g. 22CS001" onKeyDown=${e=>e.key==='Enter'&&name&&reg&&go()}/></label>
      </div>
      ${err&&html`<div class="fb no2" role="alert">${err}</div>`}
      <button class="primary big disp" disabled=${busy||!name.trim()||!reg.trim()} onClick=${go}>Enter the game</button>
      <p class="note">Already registered? Enter the same name and registration number to continue on any device.</p>
    </div></div>`;
}

function SetScreen({me,game,onStart}){
  const open=game&&game.status==='running';
  return html`<div class="wrap" style=${{textAlign:'center'}}>
    <${Syms}/><h1 class="disp">Get ready</h1>
    <div class="note disp" style=${{marginBottom:14}}>${me.name} · ${me.reg}</div>
    <div class="card" style=${{textAlign:'left'}}><h2 class="disp">Rules of the game</h2>
      <ul class="rules">
        <li>Ten questions, rising from Easy to the Final Boss, in Java or Python. Your questions are assigned to you at random.</li>
        <li>You have <b>30 minutes in total</b>. The clock starts when you press Start and runs for all ten questions together.</li>
        <li>Arrange the shuffled lines of each program into the right order. Drag them, or use the arrows.</li>
        <li><b>Submitting is final.</b> You cannot return to a submitted question. If you submit all ten before time runs out, the game ends at once.</li>
        <li>When the 30 minutes end, your current arrangement is submitted and unanswered questions score nothing.</li>
        <li><b style=${{color:'var(--ok)'}}>Green light:</b> you may move lines and submit. <b style=${{color:'var(--bad)'}}>Red light:</b> do not touch anything. The clock keeps running. If you move or submit during a red light, you are penalised: you stay frozen for ${game&&game.penaltySec!=null?game.penaltySec:5} extra seconds after green returns.</li>
        <li>Points: Easy 10, Medium 20, Hard 30, Very Hard 40, Final Boss 50. Ties go to the faster finish. Play alone.</li>
      </ul>
      <div class="tiers">${TN.map((n,i)=>html`<div key=${n}><b>${SYM[i]}</b>${n}<br/>${PTS[i]} pts</div>`)}</div>
      <div style=${{marginTop:14,textAlign:'center'}}><${Light} game=${game} gRecv=${Date.now()} now=${Date.now()}/></div>
      <button class="primary big disp" disabled=${!open} onClick=${onStart}>${open?'Start challenge':'Waiting for the organisers to start'}</button>
    </div></div>`;
}

function Challenge({me,game,gRecv,recv,now,tok,apply,refresh}){
  const q=me.question,[list,setList]=useState(q.lines),[drag,setDrag]=useState(null),[over,setOver]=useState(null),[busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[toast,setToast]=useState(null),[ask,setAsk]=useState(false);
  useEffect(()=>{setList(q.lines);setMsg('');setAsk(false)},[q.n]);
  useEffect(()=>{const a=me.answers[me.answers.length-1];if(!a)return;setToast(a);const t=setTimeout(()=>setToast(null),3500);return()=>clearTimeout(t)},[me.answers.length]);
  const since=Math.max(0,now-recv); // 'now' can be up to 250 ms older than a response that just arrived; never let that go negative
  const left=Math.max(0,me.secondsLeft-Math.floor(since/1000));
  const red=game.status==='running'&&game.light==='red';
  const lock=me.lockMs>0?Math.max(0,me.lockMs-since):0;
  const dead=game.status!=='running'||lock>0||busy;
  const cls=left<=10?'c':left<=60?'w':'';
  useEffect(()=>{if(red)setAsk(false)},[red]);
  useEffect(()=>{if(!msg)return;const t=setTimeout(()=>setMsg(''),4000);return()=>clearTimeout(t)},[msg]);
  async function poke(body,kind){ // an attempt on red: the server rejects it and applies the penalty
    const r=kind==='move'?await api('POST','/api/move',body,tok):await api('POST','/api/submit',{n:me.qi},tok);
    setMsg(r.j&&r.j.penalty?'You moved during the red light! You stay frozen for '+Math.round(r.j.penaltyMs/1000)+'s after green returns.':'Red light. Do not move.');refresh();
  }
  async function move(f,t){
    if(dead||f===null||t<0||t>=list.length||f===t)return;
    if(red){poke({from:f,to:t},'move');return}
    const a=list.slice();const[x]=a.splice(f,1);a.splice(t,0,x);setList(a);setBusy(true);setMsg('');
    const r=await api('POST','/api/move',{from:f,to:t},tok);setBusy(false);
    if(r.s===200&&r.j.question)setList(r.j.question.lines);
    else{setMsg(r.j&&r.j.error==='PENALTY'?'Penalty freeze. Wait for it to end.':'Move rejected.');const m=await api('GET','/api/me',null,tok);if(m.s===200&&m.j.question)setList(m.j.question.lines)}
  }
  async function submit(){
    if(dead)return;if(red){poke(null,'submit');return}
    setAsk(false);setBusy(true);const r=await api('POST','/api/submit',{n:me.qi},tok);setBusy(false);
    if(r.s===200)apply(r.j);else{setMsg(r.j&&r.j.error==='PENALTY'?'Penalty freeze. Wait for it to end.':'Submit rejected.');refresh()}
  }
  const look=red||dead;
  return html`<div class="wrap">
    ${red&&html`<div class="redov"><b>RED LIGHT · DO NOT MOVE</b></div>`}
    ${!red&&lock>0&&html`<div class="redov penaltyov" style=${{background:'rgba(90,0,90,.3)',boxShadow:'inset 0 0 160px rgba(200,0,200,.55)'}}><b>PENALTY FREEZE · ${Math.ceil(lock/1000)}s</b></div>`}
    ${game.status==='paused'&&html`<div class="redov" style=${{background:'rgba(60,40,0,.4)',boxShadow:'inset 0 0 160px rgba(255,176,32,.5)'}}><b>EVENT PAUSED</b></div>`}
    ${!look&&left<=10&&html`<div class="flash"></div>`}
    <div class="top">
      <div><strong class="disp">The Final Semicolon</strong></div>
      <${Light} game=${game} gRecv=${gRecv} now=${now}/>
      <div class=${'timer mono '+cls} role="timer" title="Time left for the whole game">${fmt(left)}</div>
    </div>
    
  <div class="who">
  <span class="badge disp">${me.name}</span>
  <span class="badge disp">${me.reg}</span>
  <span class="badge disp">${SYM[q.tier]} ${q.tierName}</span>
  <span class="badge disp">${q.lang}</span>
  Question ${q.n} of 10 · ${q.points} pts · Score ${me.score}
  </div>
    ${toast&&html`<div class=${'fb '+(toast.ok?'ok':'no2')} role="status">Question ${me.answers.length}: ${toast.ok?'Correct. +'+toast.points+' points.':'Incorrect. No points.'}</div>`}
    <div class="q"><h2 class="disp">${q.title}</h2><p>${q.statement}</p>
      <p class="mono" style=${{fontSize:13,marginTop:-6}}>Example input: ${q.example.input} → output: ${q.example.output}</p></div>
    <div class="editor">
      <div class="edbar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="mono" style=${{marginLeft:6}}>${q.lang==='Java'?'Main.java (inside main)':'main.py'}</span></div>
      <div class="lines">${list.map((x,i)=>html`<div key=${i+x} class=${'ln'+(look?' frozen':'')+(drag===i?' drag':'')+(over===i&&drag!==i?' over':'')}
        draggable=${!dead} onDragStart=${()=>setDrag(i)} onDragOver=${e=>{e.preventDefault();setOver(i)}}
        onDrop=${e=>{e.preventDefault();move(drag,i);setDrag(null);setOver(null)}} onDragEnd=${()=>{setDrag(null);setOver(null)}}>
        <span class="no mono">${i+1}</span><code class="code mono">${x}</code>
        <span class="mv"><button disabled=${dead||i===0} onClick=${()=>move(i,i-1)} aria-label=${'Move line '+(i+1)+' up'}>▲</button>
        <button disabled=${dead||i===list.length-1} onClick=${()=>move(i,i+1)} aria-label=${'Move line '+(i+1)+' down'}>▼</button></span></div>`)}</div>
    </div>
    ${msg&&html`<div class="fb no2" role="alert">${msg}</div>`}
    <div class="acts">${ask&&!dead&&!red?html`<span class="note">Submit this answer? You cannot come back to this question.</span><button class="primary disp" onClick=${submit}>Yes, submit</button><button onClick=${()=>setAsk(false)}>Cancel</button>`:html`<button class="primary disp" disabled=${dead} onClick=${()=>red?submit():setAsk(true)}>${q.n===10?'Submit final answer':'Submit and continue'}</button>`}</div>
  </div>`;
}



function Final({me,onNext}){
  const closed=me.status==='closed';
  const msg=me.accuracy===100
    ?'Flawless. Every line in its place.'
    :me.accuracy>=70
    ?'Strong run.'
    :me.accuracy>=40
    ?'Decent effort.'
    :'Tough game. Review the basics and come back stronger.';

  return html`<div class="stage">
    <${Syms}/>
    <h2 class="disp unl">${closed?'Event closed':me.timedOut?'Time is up':'Game over'}</h2>
    <div class="done">${me.name} · ${me.reg}</div>

    <div class="stats">
      <div class="stat"><b>${me.score}/${MAX}</b><span>Total score</span></div>
      <div class="stat"><b>${me.correct}/10</b><span>Correct</span></div>
      <div class="stat"><b>${me.accuracy}%</b><span>Accuracy</span></div>
      <div class="stat">
        <b class="mono" style=${{fontSize:24}}>${fmt(me.seconds)}</b>
        <span>Time taken</span>
      </div>
    </div>

    <div class="rounds">
      ${Array.from({length:10},(_,i)=>{
        const a=me.answers[i];
        const c=a?(a.ok?'var(--ok)':'var(--bad)'):'var(--line)';
        return html`<span key=${i} style=${{color:c,borderColor:c}}>${i+1}</span>`;
      })}
    </div>

    <p>${msg}</p>
    <div class="note">
      Your result is saved on the organisers' server.
      Rankings are announced by the organisers.
    </div>

    <button
      class="btn"
      type="button"
      onClick=${onNext}
    >
      NEXT PARTICIPANT
    </button>
  </div>`;
}





function Game(){
  const[tok,setTok]=useState(()=>localStorage.getItem('fs_token')||''),
       [me,setMe]=useState(null),
       [recv,setRecv]=useState(0),
       [game,setGame]=useState(null),
       [gRecv,setGRecv]=useState(0);

  const now=useNow();

  const keep=g=>setGame(prev=>
    !prev||(g.serverTime||0)>=(prev.serverTime||0)?g:prev
  );

  const apply=j=>{
    setMe(j);
    setRecv(Date.now());
    keep(j.game);
    setGRecv(Date.now());
  };

  const clearParticipantSession=()=>{
    localStorage.removeItem('fs_token');
    setTok('');
    setMe(null);
    setGame(null);
    setRecv(0);
    setGRecv(0);
  };

  const refresh=async()=>{
    if(!tok)return;

    const r=await api('GET','/api/me',null,tok);

    if(r.s===401){
      clearParticipantSession();
      return;
    }

    if(r.s===200){
      const participant=r.j.me||r.j;

      if(
        participant.status==='completed' ||
        participant.status==='closed'
      ){
        clearParticipantSession();
        return;
      }

      apply(r.j);
    }
  };

  useEffect(()=>{
    if(!tok)return;

    refresh();

    const t=setInterval(refresh,1500);

    return ()=>clearInterval(t);
  },[tok]);

  useEffect(()=>{
    const es=new EventSource('/api/stream');

    es.onmessage=e=>{
      keep(JSON.parse(e.data));
      setGRecv(Date.now());
    };

    return ()=>es.close();
  },[]);

  useEffect(()=>{
    const t=setInterval(async()=>{
      const r=await api('GET','/api/state');

      if(r.s===200){
        keep(r.j);
        setGRecv(Date.now());
      }
    },1000);

    return ()=>clearInterval(t);
  },[]);

  async function register(name,reg){
    const r=await api('POST','/api/register',{name,reg});

    if(r.s===201||r.s===200){
      localStorage.setItem('fs_token',r.j.token);
      setTok(r.j.token);
      apply(r.j.me);
      return '';
    }
    if(r.j&&r.j.error==='EVENT_CLOSED')
      return 'The event is currently closed. Please wait for the organisers to reopen it.';
    if(r.j&&r.j.error==='ALREADY_PLAYED')
      return 'This registration number has already played. Each participant can play only once.';

    const er=r.j&&r.j.error;

    if(er==='INVALID_NAME')
      return 'Enter your full name (at least 2 characters).';

    if(er==='INVALID_REG')
      return 'Registration number must be 3 to 30 characters: letters and numbers, with - / _ . allowed (for example 22CS001).';

    return r.j&&r.j.error==='REG_ALREADY_REGISTERED'
      ?'This registration number is already playing under a different name. Enter the exact name you registered with, or ask the organiser.'
      :r.s===0
        ?'Cannot reach the server.'
        :'Enter a valid name and registration number.';
  }

  const start=async()=>{
    const r=await api('POST','/api/start',null,tok);
    r.s===200?apply(r.j):refresh();
  };

  if(!tok)
    return html`<${Welcome} onRegister=${register}/>`;

  if(!me||!game)
    return html`<div class="stage"><div class="done disp">Loading…</div></div>`;

  if(me.status==='registered'){
    if(game.status==='closed'){
      return html`<${Final} me=${{...me,status:'closed'}} onNext=${clearParticipantSession}/>`;
    }

    return html`<${SetScreen} me=${me} game=${game} onStart=${start}/>`;
  }

  if(me.status!=='active'){
    return html`<${Final} me=${me} onNext=${clearParticipantSession}/>`;
  }

  if(me.question){
    return html`<${Challenge}
      me=${me}
      game=${game}
      gRecv=${gRecv}
      recv=${recv}
      now=${now}
      tok=${tok}
      apply=${apply}
      refresh=${refresh}
    />`;
  }

  return html`<div class="stage"><div class="done disp">Loading…</div></div>`;
}

function Admin(){
  const[auth,setAuth]=useState(null),[pw,setPw]=useState(''),[err,setErr]=useState(''),[ov,setOv]=useState(null),[rows,setRows]=useState([]),[q,setQ]=useState(''),[set,setSet]=useState(''),[sel,setSel]=useState(null),[del,setDel]=useState(null),[cfg,setCfg]=useState(null),[sort,setSort]=useState('rank');
  const qs=useRef({});qs.current={q,set};const now=useNow(500);
  const load=async()=>{
    const a=await api('GET','/api/admin/overview');if(a.s===401){setAuth(false);return}if(a.s!==200)return;
    setAuth(true);setOv(a.j);setCfg(c=>c||{greenSec:a.j.game.greenSec,redSec:a.j.game.redSec,penaltySec:a.j.game.penaltySec,auto:a.j.game.auto});
    const p=await api('GET','/api/admin/participants?q='+encodeURIComponent(qs.current.q)+'&set='+qs.current.set);if(p.s===200)setRows(p.j.participants);
  };
  useEffect(()=>{load();const t=setInterval(load,2000);return()=>clearInterval(t)},[]);
  async function login(){const r=await api('POST','/api/admin/login',{password:pw});setPw('');if(r.s===200){setErr('');setCfg(null);load()}else setErr(r.s===429?'Too many attempts. Wait a few minutes.':'Incorrect password.')}
  async function logout(){await api('POST','/api/admin/logout');setAuth(false);setOv(null);setRows([]);setCfg(null)}
  const act=async(action,extra)=>{await api('POST','/api/admin/game',{action,...extra});load()};
  const view=async id=>{const r=await api('GET','/api/admin/participants/'+id);if(r.s===200)setSel(r.j.participant)};
  const remove=async()=>{await api('DELETE','/api/admin/participants/'+del.id);setDel(null);load()};
  const SORTS={rank:(a,b)=>a.rank-b.rank,name:(a,b)=>a.name.localeCompare(b.name),reg:(a,b)=>a.reg.localeCompare(b.reg),score:(a,b)=>b.score-a.score,time:(a,b)=>(a.finished?0:1)-(b.finished?0:1)||a.seconds-b.seconds,set:(a,b)=>a.set.localeCompare(b.set)||a.rank-b.rank,started:(a,b)=>(a.startedAt||1e15)-(b.startedAt||1e15)};
  const shown=rows.slice().sort(SORTS[sort]);
  const hm=t=>t?new Date(t).toLocaleTimeString():'–';
  const medal=r=>r.score>0?(['🥇','🥈','🥉'][r.rank-1]||''):'';
  if(auth===null)return html`<div class="stage"><div class="done disp">Loading…</div></div>`;
  if(!auth)return html`<div class="stage"><div class="card" style=${{maxWidth:380,width:'100%',textAlign:'left'}}>
    <h2 class="disp">Organiser access</h2>
    <label style=${{marginTop:12}}>Password<input type="password" value=${pw} onInput=${e=>setPw(e.target.value)} onKeyDown=${e=>e.key==='Enter'&&login()} autocomplete="current-password"/></label>
    ${err&&html`<div class="fb no2" role="alert">${err}</div>`}
    <button class="primary big" disabled=${!pw} onClick=${login}>Open dashboard</button></div></div>`;
  const g=ov?ov.game:null,st=g?g.status:'lobby',rem=g&&g.remainingMs!=null?Math.max(0,Math.ceil(g.remainingMs/1000)):null;
  return html`<div class="wrap" style=${{maxWidth:1100}}>
    <div class="top"><h2 class="disp" style=${{margin:0}}>Organiser dashboard</h2><div class="row"><a class="btn" href="/api/admin/export.csv" download>Export CSV</a><button onClick=${logout}>Log out</button></div></div>
    ${ov&&html`
    <div class="card"><h2 class="disp">Game control · <span class=${'pill '+(st==='running'?(g.light==='red'?'r':'g'):'p')}>${st==='running'?g.light.toUpperCase()+' LIGHT'+(rem!=null?' · '+rem+'s':''):st.toUpperCase()}</span></h2>
      <div class="row">
        <button class="primary" disabled=${st!=='lobby'} onClick=${()=>act('start')}>Start event</button>
        <button disabled=${st!=='running'} onClick=${()=>act('pause')}>Pause</button>
        <button disabled=${st!=='paused'} onClick=${()=>act('resume')}>Resume</button>
        <button disabled=${st!=='running'} onClick=${()=>act('light',{light:'green'})} style=${{borderColor:'var(--ok)',color:'var(--ok)'}}>Green light</button>
        <button disabled=${st!=='running'} onClick=${()=>act('light',{light:'red'})} class="danger">Red light</button>
        <button
  class="primary"
  disabled=${st!=='closed'}
  onClick=${()=>confirm('Open the event again? Participants will be able to register and play.')&&act('open')}
>
  Open Event
</button>
        <button class="danger" disabled=${st==='closed'} onClick=${()=>confirm('Close the event? Active players are finished with their current answer.')&&act('close')}>Close event</button>
      </div>
      ${cfg&&html`<div class="row" style=${{marginTop:12}}>
        <label>Green seconds<input type="number" min="3" max="600" value=${cfg.greenSec} onInput=${e=>setCfg({...cfg,greenSec:e.target.value})}/></label>
        <label>Red seconds<input type="number" min="3" max="600" value=${cfg.redSec} onInput=${e=>setCfg({...cfg,redSec:e.target.value})}/></label>
        <label>Penalty seconds<input type="number" min="0" max="60" value=${cfg.penaltySec} onInput=${e=>setCfg({...cfg,penaltySec:e.target.value})}/></label>
        <label style=${{flexDirection:'row',alignItems:'center'}}><input type="checkbox" checked=${cfg.auto} onChange=${e=>setCfg({...cfg,auto:e.target.checked})}/> Auto-cycle</label>
        <button onClick=${()=>act('config',cfg)}>Apply</button></div>`}
    </div>
    <div class="stats" style=${{maxWidth:'none'}}>
      <div class="stat"><b>${ov.played}</b><span>Played</span></div><div class="stat"><b>${ov.completed}</b><span>Completed</span></div>
      <div class="stat"><b>${ov.active}</b><span>Active now</span></div><div class="stat"><b>${ov.highest}</b><span>Highest · avg ${ov.average}</span></div>
    </div>
    <div class="note">Participants per set: ${Object.entries(ov.bySet).map(([k,v])=>k+' '+v).join(' · ')}. Sorted automatically from best to worst (refreshes every 2 seconds): highest score first, then fastest total time.</div>`}
    <div class="tools"><input placeholder="Search name or registration number" value=${q} onInput=${e=>setQ(e.target.value)} aria-label="Search"/>
      <select value=${set} onChange=${e=>setSet(e.target.value)} aria-label="Filter by set"><option value="">All sets</option><option value="A">Set A</option><option value="B">Set B</option><option value="C">Set C</option></select>
      <select value=${sort} onChange=${e=>setSort(e.target.value)} aria-label="Sort"><option value="rank">Sort: best to worst (automatic)</option><option value="score">Sort: highest score</option><option value="time">Sort: fastest finish</option><option value="name">Sort: name</option><option value="reg">Sort: registration no.</option><option value="set">Sort: set</option><option value="started">Sort: start time</option></select></div>
    <div class="tw"><table><thead><tr><th>Rank</th><th>Name</th><th>Reg. no.</th><th>Set</th><th>Status</th><th>Progress</th><th>Questions</th><th>Score</th><th>Correct</th><th>Acc.</th><th>Time</th><th>Penalty</th><th>Started</th><th>Finished</th><th></th></tr></thead>
      <tbody>${shown.length?shown.map(r=>html`<tr key=${r.id}><td>${medal(r)} ${r.rank}</td><td>${r.name}</td><td>${r.reg}</td><td>${r.set}</td><td><span class=${'tag '+r.status}>${r.status}${r.timedOut?' (time up)':''}</span></td>
        <td>${r.status==='registered'?'–':r.questions.length+'/10'}</td><td class="dots">${Array.from({length:10},(_,i)=>{const a=r.questions[i];return html`<i key=${i} title=${'Q'+(i+1)} style=${{background:a?(a.ok?'var(--ok)':'var(--bad)'):'var(--line)'}}></i>`})}</td><td>${r.score}</td><td>${r.correct}/10</td><td>${r.accuracy}%</td><td class="mono">${fmt(r.seconds)}</td><td>${r.penaltySec}s</td><td>${hm(r.startedAt)}</td><td>${hm(r.completedAt)}</td>
        <td><div class="row"><button onClick=${()=>view(r.id)}>View</button><button class="danger" onClick=${()=>setDel(r)}>Delete</button></div></td></tr>`):html`<tr><td colspan="15" class="note">No participants yet.</td></tr>`}</tbody></table></div>
    ${sel&&html`<div class="modal" onClick=${()=>setSel(null)}><div class="card" style=${{maxWidth:560}} onClick=${e=>e.stopPropagation()}>
      <h2 class="disp">${sel.name}</h2><div class="note">${sel.reg} · Set ${sel.set} · ${sel.status} · rank ${sel.rank}</div>
      <p>Score ${sel.score}/${MAX} · ${sel.correct} correct · ${sel.accuracy}% · ${fmt(sel.seconds)}<br/><span class="note">Started ${sel.startedAt?new Date(sel.startedAt).toLocaleString():'–'} · Finished ${sel.completedAt?new Date(sel.completedAt).toLocaleString():'–'}</span></p>
      <div class="tw"><table><thead><tr><th>#</th><th>Question</th><th>Level</th><th>Result</th><th>Pts</th><th>Time</th></tr></thead><tbody>${sel.questions.map((a,i)=>html`<tr key=${i}><td>${a.id}</td><td>${a.title} (${a.lang})</td><td>${a.tierName}</td><td style=${{color:a.ok?'var(--ok)':'var(--bad)'}}>${a.ok?'Correct':a.auto?'Timed out':'Wrong'}</td><td>${a.points}</td><td class="mono">${fmt(a.seconds)}</td></tr>`)}</tbody></table></div>
      <button class="big" onClick=${()=>setSel(null)}>Close</button></div></div>`}
    ${del&&html`<div class="modal"><div class="card"><h2 class="disp">Delete record?</h2><p>This permanently deletes <b>${del.name}</b> (${del.reg}) and all their answers. It cannot be undone.</p>
      <div class="row"><button class="danger" onClick=${remove}>Delete permanently</button><button onClick=${()=>setDel(null)}>Cancel</button></div></div></div>`}
  </div>`;
}

const isAdmin=location.pathname.replace(/\/+$/,'')==='/admin';
document.body.classList.toggle('arena',!isAdmin); // arena photo behind the register page and the game; admin stays plain
ReactDOM.createRoot(document.getElementById('root')).render(isAdmin?html`<${Admin}/>`:html`<${Game}/>`);

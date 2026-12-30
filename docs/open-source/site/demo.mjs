import { junction } from "./draw.mjs";
const $ = id => document.getElementById(id);
const t = (en,zh) => document.documentElement.lang==="en" ? en : zh;
const scene = junction($("junction"));
const auto = !matchMedia("(prefers-reduced-motion: reduce)").matches;
const initial = ["22","100","35"];
const read = () => ["green","flow","mix"].map(id => $(id).value);
const status = $("status").textContent;
const hint = $("insight").textContent;
const base = $("kind").textContent;
let baseline,current,previous,worker,timer,recording;
let time=45,playing=false,speed=1,last,animation;
function render() {
  if (!current) return;
  const frames=current.frames;
  let i=frames.findIndex(frame=>frame.time>time);
  if(i<0) i=frames.length;
  const a=frames[i-1], b=frames[i]||a;
  scene.draw(a,b,b===a?0:(time-a.time)/(b.time-a.time));
  $("scrub").value=time;
  $("clock").textContent=time.toFixed(1)+" / 90 s";
  $("count").textContent=t("Stopped · ","停等 · ")+a.stopped;
}
function tick(now) {
  if(last) time=(time+speed*Math.min(now-last,150)/1000)%90;
  last=now;
  render();
  animation=requestAnimationFrame(tick);
}
function playback(active) {
  cancelAnimationFrame(animation);
  playing=active;
  last=0;
  if(active) animation=requestAnimationFrame(tick);
  $("play").textContent=active?"Ⅱ":"▶";
  $("play").ariaLabel=active?t("Pause","暫停"):t("Play","播放");
}
function show(run,settings,blob) {
  previous=blob?current:null;
  current={...run,settings};
  recording=blob;
  for(const frame of run.frames) frame.byId=new Map(frame.bodies.map(row=>[row[0],row]));
  $("download").hidden=!blob;
  $("kind").textContent=blob?t("v0.12 · Browser C++","v0.12 · 瀏覽器 C++"):base;
  for(const id of ["play","scrub","speed"]) $(id).disabled=false;
  const values=r=>r?[r.settings[0]+" / "+(40-r.settings[0])+" s",r.settings.slice(1).join("% / ")+"%",r.through,r.peak]:Array(4).fill("—");
  const before=values(previous),after=values(current);
  document.querySelectorAll("tbody tr").forEach((row,i)=>{
    row.cells[1].textContent=before[i];
    row.cells[2].textContent=after[i];
  });
  const delta=n=>n>0?"+"+n:String(n);
  let message=hint;
  if(previous){
    const a=delta(run.through-previous.through),b=delta(run.peak-previous.peak);
    message=t("Change from previous run · crossings "+a+", peak stopped "+b+".","與前次相比 · 通過次數 "+a+"，停等峰值 "+b+"。");
  }
  $("insight").textContent=message;
  $("status").textContent=blob?message:status;
  time=45;
  render();
  playback(auto);
}
function timing(){
  $("seconds").value=$("green").value+" s";
  $("east").textContent=t("East–west ","東西向 ")+(40-$("green").value)+" s";
}
function release(){
  clearTimeout(timer);
  worker?.terminate();
  worker=null;
  for(const id of ["green","flow","mix","run"]) $(id).disabled=false;
}
function fail(){
  release();
  $("status").textContent=t("C++ unavailable. Retry or explore the recording.","無法執行 C++，請重試或瀏覽重播。");
}
$("settings").onsubmit=event=>{
  event.preventDefault();
  if(worker || !baseline) return;
  const settings=read();
  for(const id of ["green","flow","mix","run"]) $(id).disabled=true;
  $("status").textContent=t("Running 90 seconds of traffic…","正在模擬 90 秒的交通…");
  try {
    worker=new Worker(new URL("./worker.mjs",import.meta.url),{type:"module"});
    timer=setTimeout(fail,45000);
    worker.onerror=fail;
    worker.onmessage=({data})=>{
      if(data.error){ console.error(data.error); return fail(); }
      release();
      show(data.run,settings,data.recording);
    };
    worker.postMessage(settings.join("-"));
  } catch { fail(); }
};
$("settings").onreset=()=>{
  if(baseline){ release(); show(baseline,initial); }
  queueMicrotask(timing);
};
$("green").oninput=timing;
$("play").onclick=()=>playback(!playing);
$("speed").onclick=()=>{
  speed=speed===4?1:speed*2;
  $("speed").textContent=speed+"×";
};
$("scrub").oninput=()=>{ playback(false); time=Number($("scrub").value); render(); };
$("download").onclick=()=>{
  const link=document.createElement("a");
  link.href=URL.createObjectURL(recording);
  link.download="junction-v0.12-"+current.settings.join("-")+".jsonl";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
};
$("copy").onclick=async()=>{
  try{
    await navigator.clipboard.writeText($("commands").textContent);
    $("copy").textContent=t("Copied","已複製");
  }catch{
    getSelection().selectAllChildren($("commands"));
    $("copy").textContent=t("Press Ctrl+C to copy","按 Ctrl+C 複製");
  }
};
timing();
new ResizeObserver(()=>{scene.resize(); render();}).observe($("junction"));
try{
  if (document.body.hasAttribute("data-studio-only")) throw Error("Studio only");
  baseline=await fetch("./core/baseline.json").then(r=>r.json());
  show(baseline,initial);
  $("run").disabled=false;
}catch{
  for(const id of ["green","flow","mix","reset"]) $(id).disabled=true;
  $("kind").textContent=t("Recording unavailable","無法載入重播");
  $("status").textContent=t("Open a 3D recording in Studio below.","請從下方 Studio 開啟 3D 重播。");
}

// Orthographic view in metres. The v0.12 junction has one 4.5 m lane per direction.
export function junction(canvas) {
  const ctx = canvas.getContext("2d");
  const map = document.createElement("canvas");
  let scale;
  function box(c,x,y,w,h,color,r=0) {
    c.fillStyle=color;
    if (!r) return c.fillRect(x,y,w,h);
    c.beginPath(); c.roundRect(x,y,w,h,r); c.fill();
  }
  function disc(c,x,y,r,color) {
    c.fillStyle=color; c.beginPath(); c.arc(x,y,r,0,2*Math.PI); c.fill();
  }
  function resize() {
    const dpr=Math.min(devicePixelRatio,2);
    const w=canvas.width=map.width=Math.round(canvas.clientWidth*dpr);
    const h=canvas.height=map.height=Math.round(canvas.clientHeight*dpr);
    scale=Math.min(w,h)/52;
    document.querySelector(".scale").style.width=10*scale/dpr+"px";
    const c=map.getContext("2d");
    c.setTransform(scale,0,0,scale,w/2,h/2);
    box(c,-100,-100,200,200,"#454f55");
    for(let i=0;i<4;i++) {
      c.rotate(Math.PI/2);
      box(c,4.5,4.5,96,96,"#e6e4d8",3.5);
      box(c,4.8,4.8,96,96,"#d0cfc3",3.3);
      box(c,7,7,96,96,"#a7bc94",1.8);
      for(let j=0;j<5;j++) {
        const x=11+j*17,y=11+i%2*3;
        box(c,x+1,y+1,15,15,"#33423345");
        box(c,x,y,15,15,"#eeeade");
        box(c,x+.5,y+.5,14,14,["#cebfac","#bcbfb6","#c4b7ae","#cbc6b6"][i]);
        box(c,x+2,y+2,6,4,"#0002");
        box(c,x+1.6,y+1.6,6,4,"#e1dfd3");
        for(let k=0;k<3;k++){
          const u=x+5*k-1,v=8.6+.5*Math.sin(k+i),r=1.65+.35*Math.sin(u+i);
          for(const [a,b] of [[u,v],[v,u]]){
            disc(c,a+.6,b+.7,r+.2,"#263b343d");
            disc(c,a,b,r,"#547b5a");
            disc(c,a-.2,b-.35,r*.85,"#759961");
            disc(c,a-.6,b-.63,r*.55,"#8bab69");
          }
        }
      }
      box(c,4.24,9,.1,90,"#dce1d9");
      box(c,.09,12,.13,90,"#efc568");
      box(c,-.22,12,.13,90,"#efc568");
      box(c,.25,13,4,.4,"#fff");
      for(let x=-4.25;x<4.4;x+=1) box(c,x,8,.54,3,"#f3f3ef");
      box(c,2.13,18,.25,3,"#ddd");
      c.fillStyle="#ddd";c.beginPath();c.moveTo(1.5,18.5);c.lineTo(2.25,17);c.lineTo(3,18.5);c.fill();
    }
  }
  function draw(a,b,f) {
    const c=ctx;
    c.resetTransform(); c.drawImage(map,0,0);
    c.setTransform(scale,0,0,scale,canvas.width/2,canvas.height/2);
    for(const [id,type,x,y,yaw,l,w] of a.bodies) {
      const n=b.byId.get(id);
      c.save();
      c.translate(x+(n?n[2]-x:0)*f,-y-(n?n[3]-y:0)*f);
      const delta=n?n[4]-yaw:0;
      c.rotate(-yaw-f*Math.atan2(Math.sin(delta),Math.cos(delta)));
      if(type==="pedestrian" || type==="motorcycle" || type==="bicycle"){
        if(type!=="pedestrian") box(c,-l/2,-.36,l,.72,"#101f29",.32);
        disc(c,0,0,.49,"#12232e");
        disc(c,0,0,.36,type==="pedestrian"?"#ffb275":"#eeffe2");
      } else {
        const paint=["#fbfbf3","#70b9ed","#e99069","#b2bcc4","#efcf63","#ebeee9"][Number(id.slice(-2))%6||0];
        box(c,-l/2-.1,-w/2-.1,l+.25,w+.25,"#162630",.43);
        box(c,-l/2,-w/2,l,w,paint,.38);
        box(c,-l*.34,-w*.44,l*.64,w*.88,"#29404b",.28);
        box(c,-l*.22,-w*.4,l*.36,w*.8,paint,.18);
        for(const side of [-1,1]){
          box(c,l/2-.36,side*w*.3-.14,.31,.28,"#fff");
          box(c,-l/2,side*w*.3-.14,.27,.28,"#fa4537");
        }
      }
      c.restore();
    }
    for(let i=0;i<4;i++){
      const color={red:"#ff514d",green:"#69fb96",yellow:"#ffe357"}[i%2?a.ew:a.ns];
      disc(c,5.8,12.8,1.12,"#13292c");
      disc(c,5.8,12.8,.77,color);
      c.rotate(Math.PI/2);
    }
  }
  return {resize,draw};
}

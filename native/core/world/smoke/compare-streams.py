import json,math,statistics,sys
def summ(p,ticks):
    ev={}; maxn=0; ids=set(); frames=0; nan=0; last=None; tl={}; sig={}
    for l in open(p):
        if not l.startswith('{'): continue
        o=json.loads(l)
        if o['type']!='frame': continue
        frames+=1; last=o; ob=o['observation']; ag=ob['agents']; maxn=max(maxn,len(ag))
        if ob['tick'] in ticks: tl[ob['tick']]=({a['id']:a for a in ag}, ob.get('signals'))
        for a in ag:
            ids.add(a['id'])
            for v in a.values():
                if isinstance(v,float) and not math.isfinite(v): nan+=1
        for e in o['events']:
            t=e.get('type') or e.get('kind'); ev[t]=ev.get(t,0)+1
    ob=last['observation']
    return dict(frames=frames,max_agents=maxn,unique=len(ids),events=dict(sorted(ev.items())),nonfinite=nan,end=(last['done'],last['end_reason']),final_agents=len(ob['agents']),pending=ob['pending']),tl
a,b=sys.argv[1],sys.argv[2]; ticks=[int(x) for x in sys.argv[3].split(',')]
sj,tj=summ(a,ticks); sc,tc=summ(b,ticks)
print('JS ',sj); print('CPP',sc)
for t in ticks:
    if t not in tj: continue
    (aj,gj),(ac,gc)=tj[t],tc.get(t,({},None)); common=set(aj)&set(ac)
    print(f'tick {t}: js {len(aj)} cpp {len(ac)} common {len(common)} signals_equal {gj==gc}')
    for fld in ['s_m','yaw_rad']:
        d=[abs(aj[i][fld]-ac[i][fld]) for i in common if isinstance(aj[i].get(fld),(int,float)) and isinstance(ac[i].get(fld),(int,float))]
        if d: print(f'  {fld}: max {max(d):.3g} mean {statistics.mean(d):.3g}')
    w=sum(1 for i in common if aj[i].get('wait_reason')!=ac[i].get('wait_reason')); print('  wait_reason differs', w)

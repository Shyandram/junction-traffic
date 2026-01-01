import numpy as np
rng=np.random.default_rng(1)
def ks(a,b):
    x=np.sort(np.concatenate([a,b]))
    fa=np.searchsorted(np.sort(a),x,side='right')/len(a)
    fb=np.searchsorted(np.sort(b),x,side='right')/len(b)
    return np.abs(fa-fb).max()
for n in (800,1000,1200):
    passes=0; T=200; obs=[]
    for t in range(T):
        a=rng.random(n); b=rng.random(n)   # identical distributions
        d=ks(a,b); obs.append(d)
        bs=[ks(rng.choice(a,n),rng.choice(b,n)) for _ in range(200)]
        ub=np.quantile(bs,0.95)
        passes+= ub<=0.1
    print(n,'mean KS',np.mean(obs),'pass rate (identical dists)',passes/T)

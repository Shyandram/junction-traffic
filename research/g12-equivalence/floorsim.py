# Q1-like WAPE: J vs S seed-averaged per-cell counts; T = max(c, N), N = P95 of SUMO A/A U over M splits.
import numpy as np
rng=np.random.default_rng(1)
K=int(__import__('sys').argv[1]); cells=12; lam=125; c=0.05; B=300; M=100; trials=150
def U(J,S):
    k1,k2=len(J),len(S); vals=np.empty(B)
    for b in range(B):
        j=J[rng.integers(0,k1,k1)].mean(0); s=S[rng.integers(0,k2,k2)].mean(0)
        vals[b]=np.abs(j-s).sum()/s.sum()
    return np.quantile(vals,0.95)
def floor(S2):
    us=[]
    for m in range(M):
        p=rng.permutation(len(S2)); us.append(U(S2[p[:K]],S2[p[K:]]))
    return np.quantile(us,0.95)
import sys
DELTAS=[float(x) for x in sys.argv[2].split(",")] if len(sys.argv)>2 else [0.0,0.05,0.10,0.15]
TR=int(sys.argv[3]) if len(sys.argv)>3 else trials
for delta in DELTAS:
    passes=0; Ns=[]
    for t in range(TR):
        S2=rng.poisson(lam,(2*K,cells)).astype(float)
        J=rng.poisson(lam*(1+delta),(K,cells)).astype(float)
        N=floor(S2)
        Ns.append(N); T=max(c,N)
        passes+= U(J,S2[:K])<=T
    print(f"K={K} delta={delta:.2f} meanN={np.mean(Ns):.3f} pass={passes/TR:.2f} (trials={TR})")

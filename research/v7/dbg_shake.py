import sys, os, zlib; sys.path.insert(0,"."); sys.path.insert(0,"scripts")
import numpy as np, cv2
from tally_ref import core, deploy
from tally_ref.core import Params
from tally_ref.data import CACHE
import exp_robust
key="AIR_400_S01_2"
import pandas as pd
c=pd.read_csv("../results/engine_eval_v5n_all.csv"); c=c[c.scale==1]; r=c.iloc[5]; key=r.key
m=deploy.load_models(f"../results/fold_models_v5n/models_fold{int(r.fold)}.json")
base={k:(tuple(v) if k=="band" else v) for k,v in m["params"].items() if k!="fs"}
x0=np.load(os.path.join(CACHE,"g320",key+".npy")).astype(np.float32)/257
rng=np.random.default_rng(zlib.crc32(f"{key}:6".encode()))
for interp in (cv2.INTER_LINEAR, cv2.INTER_CUBIC):
    orig=cv2.warpAffine
    def wa(src,M,dsize,flags=None,borderMode=None,_o=orig,_i=interp): return _o(src,M,dsize,flags=_i,borderMode=borderMode)
    exp_robust.cv2.warpAffine=wa
    x=exp_robust.degrade(x0,"shake",1.5,np.random.default_rng(zlib.crc32(f"{key}:6".encode())))
    exp_robust.cv2.warpAffine=orig
    st,sh=core.stabilise(x)
    print("interp",interp,"shift sd",sh.std(0).round(2))
    for ch in (("u","v","i"),("u","v"),("i",)):
        for g,s_ in ((0,0),(0,1),(1,1)):
            p=Params(**{**base,"channels":ch},gmc=g,stab=s_)
            try:
                rr=deploy.predict(x,m,p)["rr"]
            except Exception as e:
                rr=str(e)[:40]
            print("  ",ch,g,s_,"ref",round(r.ref,1),"rr",rr if isinstance(rr,str) else round(rr,1))

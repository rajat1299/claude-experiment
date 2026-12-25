# Turns the archives' corrected recordings into the small file Nightstand ships.
import sys,re,json,glob,base64,numpy as np
from v2a import load
from scipy.signal import resample_poly
OUT=sys.argv[1]
Q=[('20110221_235142','PRPC','Pages Road, Christchurch'),('20110221_235142','REHS','Resthaven, Christchurch'),('20110221_235142','CCCC','Cathedral College, Christchurch'),('20110221_235142','CBGS','Botanic Gardens, Christchurch'),('20110221_235142','HVSC','Heathcote Valley Primary School'),
('20100903_163541','GDLC','Greendale'),('20100903_163541','HORC','Hororata School'),('20100903_163541','ROLC','Rolleston School'),('20100903_163541','CCCC','Cathedral College, Christchurch'),
('20161113_110256','WTMC','Te Mara Farm, Waiau'),('20161113_110256','KEKS','Kekerengu Valley Road'),('20161113_110256','WDFS','Ward Fire Station')]
E={'20110221_235142':('christchurch','Christchurch',2011,6.2),'20100903_163541':('darfield','Darfield',2010,7.1),'20161113_110256':('kaikoura','Kaikōura',2016,7.8)}
def finish(a,dt):
    # a: 3 x n in m/s2 (two level, one up). keep the strong part, ramp both ends, leave no drift behind
    e=np.cumsum((a[:2]**2).sum(0)); e/=e[-1]; i0=max(0,np.searchsorted(e,.002)-int(1/dt)); i1=min(a.shape[1],np.searchsorted(e,.975)+int(2/dt)); i1=min(i1,i0+int(45/dt)); a=a[:,i0:i1].copy()
    r=int(.6/dt); w=.5-.5*np.cos(np.pi*np.arange(r)/r); a[:,:r]*=w; a[:,-r:]*=w[::-1]
    return a
recs=[]; blobs=[]
def add(meta,a):
    v=np.cumsum(a[:2],1)*.02; t=np.linspace(0,1,v.shape[1]); v-= v[:,-1:]*t
    q=np.clip(np.round(a*1000/ .5),-32767,32767).astype('<i2')
    meta.update(n=a.shape[1],pga=round(float(np.hypot(*a[:2]).max()/9.80665),2),pgv=round(float(np.hypot(*v).max()),2)); recs.append(meta); blobs.append(q.tobytes()); print(meta)
for ev,st,place in Q:
    f=glob.glob(f'v2/{ev[:8]}_*_{st}*.V2A' if ev[:4]=='2016' else f'v2/{ev}_{st}*.V2A')
    if not f: print('missing',ev,st); continue
    C=load(f[0]); H=[c for c in C if c[0].upper()!='UP'][:2]; Z=[c for c in C if c[0].upper()=='UP'][0]; n=min(c[1] for c in C); dt=C[0][2]; assert dt==.02,dt
    a=np.array([c[3][:n]/1000 for c in (H[0],H[1],Z)]); k=E[ev]; add(dict(quake=k[0],name=k[1],year=k[2],mag=k[3],site=st,place=place),finish(a,.02))
import obspy; from obspy import UTCDateTime as U
t0=U('2019-07-06T03:19:53'); inv=obspy.read_inventory('raw/CLC.xml'); A=[]
for c in ('HNN','HNE','HNZ'):
    s=obspy.read(f'raw/CLC_{c}.ms',starttime=t0-20,endtime=t0+100); s.merge(fill_value='interpolate'); tr=s[0]; tr.remove_sensitivity(inv); tr.detrend('demean'); tr.filter('highpass',freq=.1,corners=4,zerophase=True); A.append(resample_poly(tr.data,1,2))
m=min(map(len,A)); add(dict(quake='ridgecrest',name='Ridgecrest',year=2019,mag=7.1,site='CLC',place='China Lake, California'),finish(np.array([x[:m] for x in A]),.02))
json.dump(dict(rate=50,unit=.0005,records=recs,data=base64.b64encode(b''.join(blobs)).decode()),open(OUT+'/quakes.json','w'),ensure_ascii=False,indent=1)

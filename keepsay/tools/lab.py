"""Photo labs, simulated: python lab.py folder. Expects lab0.jpg to lab4.jpg there, saved with the page's photo lab button."""
import os,sys,cv2,numpy as np; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from camera import shoot
from concurrent.futures import ProcessPoolExecutor
P={0:(4,6), 1:(6,4),2:(5,7),3:(5,5),4:(8,10)}
def one(a):
    i,kind,s=a; r=np.random.default_rng(s*10+i); im=cv2.imread(f'{sys.argv[1]}/lab{i}.jpg',0).astype('f4')/255; h,w=im.shape; pxc=(6 if i==4 else 8)
    t=dict(good=.01,cheap=.035,worst=.05)[kind]; im=im[int(h*t):int(h*(1-t)),int(w*t):int(w*(1-t))]        # printed a little too big, edges lost
    W=P[i][0]*300; k=W/im.shape[1]; q=cv2.resize(im,None,fx=k,fy=k,interpolation=cv2.INTER_AREA)
    if kind!='good': q=np.clip((q-.5)*1.3+.5,0,1); q+= .6*(q-cv2.GaussianBlur(q,(0,0),1.5)); q=np.clip(q,0,1)  # auto-enhance
    q=cv2.GaussianBlur(q,(0,0),dict(good=.4,cheap=.6,worst=.9)[kind]); q=cv2.resize(q,None,fx=2,fy=2,interpolation=cv2.INTER_CUBIC)
    cv2.setNumThreads(1); out=shoot((np.clip(q,0,1)*255).astype('u1'),seed=s*10+i,pxcell=pxc*k*2,cell=[8,6,5][s%3],spread=.02,tilt=15,roll=180,phone=1,blur=.9,bend=.03,glare=.4*(s%2))
    cv2.imwrite(f'{sys.argv[1]}/{kind}-{s}_s0_g{i}.pgm',out)
if __name__=='__main__':
    with ProcessPoolExecutor(4) as ex: list(ex.map(one,[(i,k,s) for i in range(5) for k in ('good','cheap','worst') for s in range(3)]))

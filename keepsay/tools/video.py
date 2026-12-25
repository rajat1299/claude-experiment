import cv2,numpy as np,sys
# A shaky hand holding a phone over a print: python video.py print.jpg out.mjpeg width height cell sweep(0 or 1). Feed it to Chromium with --use-file-for-fake-video-capture.
src,out,W,H,cell,sweep=*sys.argv[1:3],*map(float,sys.argv[3:]); W=int(W);H=int(H)
a=cv2.imread(src); ph,pw=a.shape[:2]; a=cv2.copyMakeBorder(a,300,300,300,300,cv2.BORDER_CONSTANT,value=(70,90,110)); cx,cy=a.shape[1]/2,a.shape[0]/2
r=np.random.default_rng(3); n=260
walk=lambda s,k:np.convolve(r.normal(0,1,n+60),np.hanning(2*k+1)/np.linalg.norm(np.hanning(2*k+1)),'same')[:n]*s
X=walk(10,4);Y=walk(10,4);R=walk(2,8);T=walk(.00004,8);U=walk(.00004,8);Z=walk(.03,10);F=np.abs(walk(1.0,6))
f=open(out,'wb'); prev=None
def M(t):
    i=int(t); g=t-i; j=min(i+1,n-1); L=lambda v:v[i]*(1-g)+v[j]*g
    s=cell/6*(1+L(Z)); b=np.radians(L(R)+4); c,q=np.cos(b)*s,np.sin(b)*s; u=t/n
    ox=oy=0
    if sweep: ph_=min(1,max(0,(u-.05)/.9)); ox=np.sin(ph_*np.pi*3)*(pw*.5-W/2/s*.85); oy=(ph_-.5)*2*(ph/2-H/2/s*.9)
    elif u<.12: ox=(.12-u)*8*pw
    A=np.array([[c,-q,W/2+L(X)-c*(cx+ox)+q*(cy+oy)],[q,c,H/2+L(Y)-q*(cx+ox)-c*(cy+oy)],[0,0,1]]); P=np.array([[1,0,0],[0,1,0],[L(T),L(U),1-L(T)*W/2-L(U)*H/2]]); return P@A
for k in range(n):
    im=sum(cv2.warpPerspective(a,M(max(0,k-d)),(W,H),flags=cv2.INTER_AREA,borderValue=(70,90,110)).astype('f4') for d in (0,.07,.14,.21))/4   # shutter open for a fifth of a frame
    im=cv2.GaussianBlur(im,(0,0),.5+F[k]*.8); im=np.clip(im*.85+r.normal(0,5,im.shape),0,255).astype('u1'); f.write(cv2.imencode('.jpg',im,[1,80])[1].tobytes())

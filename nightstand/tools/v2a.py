import sys,glob,re,os,json,numpy as np
def load(f):
    L=open(f,errors='replace').read().split('\n'); out=[];i=0
    while i+26<len(L):
        if not L[i].startswith('Corrected'): i+=1; continue
        n=int(re.search(r'points\s+(\d+)',"\n".join(L[i:i+12])).group(1)); dt=float(re.search(r'at\s+([\d.]+) sec',"\n".join(L[i:i+13])).group(1))
        j=i+26; v=[]
        while j<len(L) and not L[j].startswith('Corrected'): v+= [L[j][k:k+8] for k in range(0,len(L[j].rstrip()),8)]; j+=1
        pk=re.search(r'Acceleration:\s+peak\s+(-?[\d.]+)','\n'.join(L[i:i+16])); out.append((re.search(r'Component\s+(\S+)','\n'.join(L[i:i+16])).group(1),n,dt,np.array([float(x) for x in v]),float(pk.group(1)))); i=j
    return out
if __name__=='__main__':
    for f in ['v2/20110221_235142_CBGS.V2A']:
        for c in load(f):
            n=c[1];x=c[3]; print(c[0],n,c[2],len(x),len(x)/n,'peak hdr',c[4])
            for nm,(a,v,d) in {'blocks':(x[:n],x[-2*n:-n],x[-n:])}.items(): print(nm,abs(a).max(),abs(v).max(),abs(d).max(), 'corr a~dv',np.corrcoef(np.gradient(v,c[2]),a)[0,1])

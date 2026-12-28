import subprocess as S, struct, math, time, sys, os, shutil
D=os.path.dirname(os.path.abspath(__file__)); N=os.path.join(D,'..','..','native','fxaudio.exe'); O=os.path.join(D,'fxaudio-old.exe'); VT=os.path.join(D,'vt.exe')
VT2=os.path.join(D,'chat.exe'); shutil.copy(VT,VT2)
def cap(exe,args,secs,mid=None):
    e=open('err.txt','wb'); p=S.Popen([exe,'capture']+args,stdout=S.PIPE,stderr=e); buf=b''; t=time.time(); done=False
    import threading
    out=[]
    th=threading.Thread(target=lambda:[out.append(x) for x in iter(lambda:p.stdout.read(38400),b'')],daemon=True); th.start()
    while time.time()-t<secs:
        time.sleep(.05)
        if mid and not done and time.time()-t>secs/2: mid(); done=True
    p.kill(); th.join(2); b=b''.join(out); n=len(b)//4; x=struct.unpack('<%df'%n,b[:n*4])
    ev=[l for l in open('err.txt',encoding='utf8',errors='replace') if 'lvl' not in l]
    def rms(a,z): s=x[int(a*96000):int(z*96000)]; r=math.sqrt(sum(i*i for i in s)/max(1,len(s))); return round(20*math.log10(r+1e-9),1)
    return rms,ev,n/96000
def play(a,secs=30,exe=VT,two=False): return S.Popen([exe,'play',str(secs),str(a)]+(['x'] if two else []))
def setv(n,v): S.run([VT,'set',n,str(v)],stdout=S.DEVNULL)
def case(name,exe,args,vol=None,two=False,chat=None,own=None,mid=None,secs=6):
    p=play(.2,60,two=two); c=None; time.sleep(.8)
    if chat is not None: c=play(.2,60,VT2); time.sleep(.8); setv('chat.exe',chat)
    setv('vt.exe',vol if vol is not None else 1)
    if two=='mix': pass
    ownf=(lambda: setv('fxaudio.exe',own)) if own else mid
    rms,ev,l=cap(exe,args,secs,ownf); 
    print(f"{name:58s} 1.pol {rms(1.5,secs/2-.3):7} dB  2.pol {rms(secs/2+.8,secs-.3):7} dB  ", [e.strip() for e in ev if 'appvol' in e][-4:], flush=True)
    if own or name.startswith('0'): print(S.run([VT,'list'],capture_output=True,text=True).stdout)
    p.kill(); c and c.kill(); setv('fxaudio.exe',1); time.sleep(.5)
    return rms
P=['--process','vt.exe']; F=['--full-volume']
P=['--process','vt.exe']; F=['--full-volume']
S1=['--flow','render','--default','--without','chat.exe']
S2=['--flow','render','--default','--without','nic.exe']
def after(): setv('fxaudio.exe',.15); setv('vt.exe',.15)
def back(): setv('vt.exe',1); setv('fxaudio.exe',1)
case('1 hra 15 %, STARA verzia',O,P+F,.15)
case('2 hra 15 %',N,P+F,.15)
case('3 hra 4 %',N,P+F,.04)
case('4 15 -> 50 % za behu',N,P+F,.15,mid=lambda:setv('vt.exe',.5))
others=[S.Popen([N,'capture']+a+F,stdout=S.DEVNULL,stderr=S.DEVNULL) for a in (P,['--process','chat.exe'])]
case('5 ako MixItUp, 3 stopy naraz: Hra',N,P+F,1,mid=after)
case('6 ako MixItUp, 3 stopy naraz: System',N,S1+F,1,mid=after,chat=1)
for o in others: o.kill()
r=case('7 MixItUp sa vypne naraz',N,P+F,.15,mid=back)
print('1.pol najhlasnejsich 100 ms pri prepnuti:',max(r(2.5+i*.05,2.6+i*.05) for i in range(30)))
c=[None]
def ding(): c[0]=S.Popen([VT2,'play','2','.02'])
S.Popen([VT2,'play','1','0']).wait(); 
r=case('8 System: hra 15 %, v polovici kratky zvuk inej appky na 100 %',N,S2+F,.15,mid=ding,secs=30)
print('1.pol po sekundach:',[r(i,i+1) for i in range(2,30)])
case('9 vyrovnanie vypnute (len hra stisena)',N,P,.5)

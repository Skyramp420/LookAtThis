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
print(S.run([VT,'list'],capture_output=True,text=True).stdout, flush=True)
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
case('0 hra 100 %, bez vyrovnania',N,P,1)
case('1 hra 15 %, bez vyrovnania',N,P,.15)
case('2 hra 15 %, STARA verzia s vyrovnanim',O,P+F,.15)
case('3 hra 15 %, nova verzia',N,P+F,.15)
case('4 hra 15 % -> 50 % za behu',N,P+F,.15,mid=lambda:setv('vt.exe',.5))
case('5 hra 4 %',N,P+F,.04)
S1=['--flow','render','--default','--without','chat.exe']
case('6 system bez chatu, hra 15 %, STARA',O,S1,.15,chat=1)
case('7 system bez chatu, hra 15 %, chat 100 %',N,S1+F,.15,chat=1)
S2=['--flow','render','--default','--without','nic.exe']
case('8 system: hra 15 %, ina appka 100 % (pomery ostanu)',N,S2+F,.15,chat=1)
case('9 hra 15 %, mixer stisi aj fxaudio na 20 % (2. polovica)',N,P+F,.15,own=.2)
case('10 system, mixer stisi aj fxaudio na 20 % (2. polovica)',N,S1+F,.15,own=.2)
case('11 cely vystup cez zariadenie, hra 15 %',N,['--flow','render','--default']+F,.15)
case('12 hra 15 % s druhou TICHOU relaciou na 100 %',N,P+F,.15,two=True,mid=lambda:S.run([VT,'one','vt.exe','1'],stdout=S.DEVNULL))
def after(): setv('fxaudio.exe',.15); setv('vt.exe',.15)
case('13 ako MixItUp: vsetko na 15 % (2. polovica), stopa Hra',N,P+F,1,mid=after)
case('14 ako MixItUp: vsetko na 15 % (2. polovica), System',N,S1+F,1,mid=after)
case('15 mixer stlmi nahravanie na 0 %',N,P+F,.15,own=.0001)
def back(): setv('vt.exe',1); setv('fxaudio.exe',1)
def lo(): setv('fxaudio.exe',.15)
r=case('16 MixItUp sa vypne: 15 % -> 100 % naraz',N,P+F,.15,mid=back)
print('   najhlasnejsich 100 ms okolo prepnutia:',max(r(2.5+i*.05,2.6+i*.05) for i in range(30)))
case('17 vyrovnanie VYPNUTE, mixer stisi len fxaudio',N,P,.5,own=.2)

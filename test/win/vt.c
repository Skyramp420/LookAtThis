/* skúšobný prehrávač a mixér: vt play <sek> <amp> [druha]  |  vt set <exe> <0..1>  |  vt list */
#define COBJMACROS
#define INITGUID
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audiopolicy.h>
#include <endpointvolume.h>
#include <stdio.h>
#include <math.h>
DEFINE_GUID(CE_,0xBCDE0395,0xE52F,0x467C,0x8E,0x3D,0xC4,0x57,0x92,0x91,0x69,0x2E);
DEFINE_GUID(IE_,0xA95664D2,0x9614,0x4F35,0xA7,0x46,0xDE,0x8D,0xB6,0x36,0x17,0xE6);
DEFINE_GUID(IAC_,0x1CB9AD4C,0xDBFA,0x4c32,0xB1,0x78,0xC2,0xF5,0x68,0xA7,0x03,0xB2);
DEFINE_GUID(IRC_,0xF294ACFC,0x3146,0x4483,0xA7,0xBF,0xAD,0xDC,0xA7,0xC2,0x60,0xE2);
DEFINE_GUID(ISM_,0x77AA99A0,0x1BD6,0x484F,0x8B,0xC7,0x2C,0x65,0x4C,0x9A,0x9B,0x6F);
DEFINE_GUID(IC2_,0xbfb7ff88,0x7239,0x4fc9,0x8f,0xa2,0x07,0xc9,0x50,0xbe,0x9c,0x6d);
DEFINE_GUID(ISV_,0x87CE5498,0x68D6,0x44E5,0x92,0x15,0x6D,0xA4,0x7E,0xF8,0x83,0xD8);
DEFINE_GUID(IEV_,0x5CDF2C82,0x841E,0x4546,0x97,0x22,0x0C,0xF7,0x40,0x78,0x22,0x9A);
DEFINE_GUID(S2_,0x11111111,0x2222,0x3333,0x44,0x44,0x55,0x55,0x66,0x66,0x77,0x77);
static IMMDeviceEnumerator *en;
static int only;
static void sess(int set, const wchar_t *exe, float v){
  IMMDeviceCollection *c; UINT n=0; IMMDeviceEnumerator_EnumAudioEndpoints(en,eRender,DEVICE_STATE_ACTIVE,&c); IMMDeviceCollection_GetCount(c,&n);
  for(UINT i=0;i<n;i++){ IMMDevice*d; IAudioSessionManager2*m; IAudioSessionEnumerator*e; int k=0; IMMDeviceCollection_Item(c,i,&d);
    if(FAILED(IMMDevice_Activate(d,&ISM_,CLSCTX_ALL,NULL,(void**)&m)))continue; IAudioSessionManager2_GetSessionEnumerator(m,&e); IAudioSessionEnumerator_GetCount(e,&k);
    for(int j=0;j<k;j++){ IAudioSessionControl*s; IAudioSessionControl2*s2; ISimpleAudioVolume*sv; DWORD pid=0; float cur=0; AudioSessionState st; wchar_t p[MAX_PATH]=L"?"; DWORD l=MAX_PATH;
      IAudioSessionEnumerator_GetSession(e,j,&s); IAudioSessionControl_QueryInterface(s,&IC2_,(void**)&s2); IAudioSessionControl2_GetProcessId(s2,&pid);
      IAudioSessionControl_QueryInterface(s,&ISV_,(void**)&sv); IAudioSessionControl_GetState(s,&st);
      HANDLE h=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,0,pid); if(h){QueryFullProcessImageNameW(h,0,p,&l);CloseHandle(h);} wchar_t*b=wcsrchr(p,L'\\'); b=b?b+1:p;
      LPWSTR id=NULL; IAudioSessionControl2_GetSessionInstanceIdentifier(s2,&id);
      if(set&&!_wcsicmp(b,exe)&&(!only||(id&&wcsstr(id,L"11111111"))))ISimpleAudioVolume_SetMasterVolume(sv,v,NULL);
      ISimpleAudioVolume_GetMasterVolume(sv,&cur); IUnknown*mt=0;float pk=-1;static const GUID IM={0xC02216F6,0x8C67,0x4B5B,{0x9D,0,0xD0,8,0xE7,0x3E,0,0x64}};if(SUCCEEDED(IAudioSessionControl_QueryInterface(s,&IM,(void**)&mt)))((HRESULT(__stdcall*)(void*,float*))((void**)mt->lpVtbl)[3])(mt,&pk);
      printf("  vystup %u  %-20ls pid %lu stav %d hlasitost %.2f spicka %.4f\n",i,b,pid,st,cur,pk);
    } } fflush(stdout); }
typedef struct{IAudioClient*c;IAudioRenderClient*r;UINT32 n;WAVEFORMATEX*f;double ph;}P;
static int open_(P*p,const GUID*g){ IMMDevice*d; if(FAILED(IMMDeviceEnumerator_GetDefaultAudioEndpoint(en,eRender,eConsole,&d))){printf("ziadny vystup\n");return 0;}
  IMMDevice_Activate(d,&IAC_,CLSCTX_ALL,NULL,(void**)&p->c); IAudioClient_GetMixFormat(p->c,&p->f); HRESULT h=IAudioClient_Initialize(p->c,AUDCLNT_SHAREMODE_SHARED,0,2000000,0,p->f,g);
  if(FAILED(h)){printf("init %lx\n",h);return 0;} IAudioClient_GetBufferSize(p->c,&p->n); IAudioClient_GetService(p->c,&IRC_,(void**)&p->r); IAudioClient_Start(p->c); return 1; }
static void fill(P*p,float a){ UINT32 pad; BYTE*b; IAudioClient_GetCurrentPadding(p->c,&pad); UINT32 k=p->n-pad; if(!k||FAILED(IAudioRenderClient_GetBuffer(p->r,k,&b)))return; float*o=(float*)b;
  for(UINT32 i=0;i<k;i++){float s=a*(float)sin(p->ph);p->ph+=6.283185307*440/p->f->nSamplesPerSec;for(int c=0;c<p->f->nChannels;c++)*o++=s;} IAudioRenderClient_ReleaseBuffer(p->r,k,0); }
int wmain(int c,wchar_t**v){ CoInitializeEx(NULL,COINIT_MULTITHREADED); CoCreateInstance(&CE_,NULL,CLSCTX_ALL,&IE_,(void**)&en);
  if(!wcscmp(v[1],L"list")){sess(0,L"",0);return 0;} if(!wcscmp(v[1],L"one")){only=1;sess(1,v[2],(float)_wtof(v[3]));return 0;}if(!wcscmp(v[1],L"set")){sess(1,v[2],(float)_wtof(v[3]));return 0;}
  if(!wcscmp(v[1],L"master")){IMMDevice*d;IAudioEndpointVolume*e;IMMDeviceEnumerator_GetDefaultAudioEndpoint(en,eRender,eConsole,&d);IMMDevice_Activate(d,&IEV_,CLSCTX_ALL,NULL,(void**)&e);IAudioEndpointVolume_SetMasterVolumeLevelScalar(e,(float)_wtof(v[2]),NULL);return 0;}
  P a={0},b={0}; int two=c>4; if(!open_(&a,NULL))return 1; if(two&&!open_(&b,&S2_))return 1; ULONGLONG t=GetTickCount64()+(ULONGLONG)(_wtof(v[2])*1000); float am=(float)_wtof(v[3]);
  while(GetTickCount64()<t){fill(&a,am);if(two)fill(&b,0);Sleep(20);} return 0; }

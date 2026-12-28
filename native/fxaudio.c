/*
 * fxaudio.exe — malý pomocník pre LookAtThis, ktorý zachytáva zvuk cez WASAPI.
 *
 *   fxaudio list                        -> JSON so zariadeniami (výstupy aj vstupy)
 *   fxaudio sessions                    -> JSON s appkami, ktoré práve majú zvuk
 *   fxaudio capture [voľby]             -> nekonečný prúd f32le 48 kHz stereo
 *
 * Voľby pre capture:
 *   --pipe \\.\pipe\meno     zapisuj do pomenovanej rúry (inak stdout)
 *   --device ID              zariadenie podľa stabilného ID (nie podľa poradia!)
 *   --name "Meno"            záloha: keď ID zmizne, nájdi zariadenie podľa mena
 *   --flow render|capture    render = loopback toho, čo počuješ; capture = mikrofón
 *   --default                keď nenájdeš ani ID, ani meno, zober predvolené
 *   --process app.exe        zvuk len z tejto appky (a jej podprocesov)
 *   --foreground             zvuk z hry v popredí (fullscreen / borderless okno)
 *   --games a.exe,b.exe      tieto appky ber ako hry, aj keď nie sú na celú obrazovku
 *   --exclude a.exe,b.exe    tieto appky v režime --foreground nikdy neber
 *   --full-volume            zvuk sa nahrá naplno, aj keď appku stíšiš v mixéri hlasitosti Windowsu
 *                            (hlasitosť jej relácie sa vyrovná naspäť; stlmenú appku sa obnoviť nedá)
 *   --without app.exe        systémový zvuk BEZ tejto appky (napr. Discord, ktorý má vlastnú stopu);
 *                            zachytáva všetky appky okrem nej (process loopback, režim exclude). Keď to
 *                            Windows nevie, použije sa obyčajný loopback zariadenia z --device/--name.
 *
 * Výstup je vždy súvislý: keď nič nehrá alebo zariadenie zmizne, píše ticho,
 * takže sa zvuk v klipe nikdy nerozíde s obrazom. Na stderr idú JSON riadky
 * so stavom ({"ev":"bound",...}) a úrovňou hlasitosti ({"ev":"lvl","v":0.4}).
 */
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>
#include <initguid.h>
#include <objbase.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audiopolicy.h>
#include <functiondiscoverykeys_devpkey.h>
#include <mmreg.h>
#include <ks.h>
#include <ksmedia.h>
#include <tlhelp32.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define RATE 48000
#define CH 2
#define LAT_FRAMES (RATE / 10)          /* výstup zaostáva 100 ms za hodinami, aby stihli doraziť oneskorené pakety */
#define MAX_EXTRA (RATE / 5)            /* viac ako 200 ms navyše = zahodíme najstaršie */
#define RING_FRAMES (RATE * 4)

DEFINE_GUID(CLSID_MMDeviceEnumerator_, 0xBCDE0395, 0xE52F, 0x467C, 0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E);
DEFINE_GUID(IID_IMMDeviceEnumerator_, 0xA95664D2, 0x9614, 0x4F35, 0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6);
DEFINE_GUID(IID_IAudioClient_, 0x1CB9AD4C, 0xDBFA, 0x4c32, 0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2);
DEFINE_GUID(IID_IAudioCaptureClient_, 0xC8ADBD64, 0xE71E, 0x48a0, 0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17);
DEFINE_GUID(IID_IAudioSessionManager2_, 0x77AA99A0, 0x1BD6, 0x484F, 0x8B, 0xC7, 0x2C, 0x65, 0x4C, 0x9A, 0x9B, 0x6F);
DEFINE_GUID(IID_IAudioMeterInformation_, 0xC02216F6, 0x8C67, 0x4B5B, 0x9D, 0x00, 0xD0, 0x08, 0xE7, 0x3E, 0x00, 0x64);
DEFINE_GUID(IID_ISimpleAudioVolume_, 0x87CE5498, 0x68D6, 0x44E5, 0x92, 0x15, 0x6D, 0xA4, 0x7E, 0xF8, 0x83, 0xD8);
DEFINE_GUID(IID_IAudioSessionControl2_, 0xbfb7ff88, 0x7239, 0x4fc9, 0x8f, 0xa2, 0x07, 0xc9, 0x50, 0xbe, 0x9c, 0x6d);
DEFINE_GUID(IID_IAgileObject_, 0x94ea2b94, 0xe9cc, 0x49e0, 0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90);
DEFINE_GUID(IID_IUnknown_, 0x00000000, 0x0000, 0x0000, 0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46);
DEFINE_GUID(IID_IActivateAudioInterfaceCompletionHandler_, 0x41d949ab, 0x9862, 0x444a, 0x80, 0xf6, 0xc2, 0x61, 0x33, 0x4d, 0xa5, 0xeb);
DEFINE_GUID(KSDATAFORMAT_SUBTYPE_IEEE_FLOAT_, 0x00000003, 0x0000, 0x0010, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71);
DEFINE_GUID(KSDATAFORMAT_SUBTYPE_PCM_, 0x00000001, 0x0000, 0x0010, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71);

/* hlavička audioclientactivationparams.h v mingw chýba, tak si ju nadefinujeme */
typedef struct { DWORD TargetProcessId; DWORD ProcessLoopbackMode; } PROC_LOOPBACK_PARAMS;
typedef struct { DWORD ActivationType; PROC_LOOPBACK_PARAMS p; } ACTIVATION_PARAMS;
#define ACTIVATION_TYPE_PROCESS_LOOPBACK 1
#define LOOPBACK_MODE_INCLUDE_TREE 0
#define LOOPBACK_MODE_EXCLUDE_TREE 1
typedef HRESULT (WINAPI *PFN_ActivateAudioInterfaceAsync)(LPCWSTR, REFIID, PROPVARIANT *, IActivateAudioInterfaceCompletionHandler *, IActivateAudioInterfaceAsyncOperation **);

/* ---------------------------------------------------------------- pomôcky */
static void jsonw(FILE *f, const wchar_t *w) {
  char buf[2048];
  int n = WideCharToMultiByte(CP_UTF8, 0, w ? w : L"", -1, buf, sizeof buf, NULL, NULL);
  if (n <= 0) buf[0] = 0;
  fputc('"', f);
  for (const unsigned char *p = (const unsigned char *)buf; *p; p++) {
    if (*p == '"' || *p == '\\') { fputc('\\', f); fputc(*p, f); }
    else if (*p < 0x20) fprintf(f, "\\u%04x", *p);
    else fputc(*p, f);
  }
  fputc('"', f);
}
static void ev(const char *type, const wchar_t *name, const char *how) {
  fprintf(stderr, "{\"ev\":\"%s\",\"name\":", type);
  jsonw(stderr, name);
  fprintf(stderr, ",\"how\":\"%s\"}\n", how ? how : "");
  fflush(stderr);
}
static void ev_dev(const wchar_t *name, const char *how, IMMDevice *d) {
  LPWSTR id = NULL; IMMDevice_GetId(d, &id);
  fprintf(stderr, "{\"ev\":\"bound\",\"name\":"); jsonw(stderr, name);
  fprintf(stderr, ",\"how\":\"%s\",\"id\":", how); jsonw(stderr, id ? id : L"");
  fprintf(stderr, "}\n"); fflush(stderr);
  if (id) CoTaskMemFree(id);
}
static int wieq(const wchar_t *a, const wchar_t *b) { return a && b && _wcsicmp(a, b) == 0; }
static int inlist(const wchar_t *csv, const wchar_t *exe) {
  if (!csv || !exe || !*exe) return 0;
  wchar_t *tmp = _wcsdup(csv); /* zoznam môže byť dlhý (všetky nainštalované hry) */
  if (!tmp) return 0;
  int hit = 0;
  wchar_t *ctx = NULL;
  for (wchar_t *t = wcstok(tmp, L",", &ctx); t && !hit; t = wcstok(NULL, L",", &ctx)) {
    while (*t == L' ') t++;
    if (_wcsicmp(t, exe) == 0) hit = 1;
  }
  free(tmp);
  return hit;
}

/* ---------------------------------------------------------------- zariadenia */
static IMMDeviceEnumerator *g_enum;

static void device_name(IMMDevice *d, wchar_t *out, int cap) {
  out[0] = 0;
  IPropertyStore *ps = NULL;
  if (FAILED(IMMDevice_OpenPropertyStore(d, STGM_READ, &ps))) return;
  PROPVARIANT v; PropVariantInit(&v);
  if (SUCCEEDED(IPropertyStore_GetValue(ps, &PKEY_Device_FriendlyName, &v)) && v.vt == VT_LPWSTR) { wcsncpy(out, v.pwszVal, cap - 1); out[cap - 1] = 0; }
  PropVariantClear(&v);
  IPropertyStore_Release(ps);
}

static void list_flow(EDataFlow flow) {
  wchar_t defId[512] = L"";
  IMMDevice *def = NULL;
  if (SUCCEEDED(IMMDeviceEnumerator_GetDefaultAudioEndpoint(g_enum, flow, eConsole, &def))) {
    LPWSTR id = NULL; if (SUCCEEDED(IMMDevice_GetId(def, &id))) { wcsncpy(defId, id, 511); CoTaskMemFree(id); }
    IMMDevice_Release(def);
  }
  IMMDeviceCollection *col = NULL; UINT n = 0;
  printf("[");
  if (SUCCEEDED(IMMDeviceEnumerator_EnumAudioEndpoints(g_enum, flow, DEVICE_STATE_ACTIVE, &col))) {
    IMMDeviceCollection_GetCount(col, &n);
    for (UINT i = 0; i < n; i++) {
      IMMDevice *d = NULL; LPWSTR id = NULL; wchar_t name[512];
      if (FAILED(IMMDeviceCollection_Item(col, i, &d))) continue;
      IMMDevice_GetId(d, &id); device_name(d, name, 512);
      printf(i ? ",{\"id\":" : "{\"id\":"); jsonw(stdout, id);
      printf(",\"name\":"); jsonw(stdout, name);
      printf(",\"default\":%s}", wieq(id, defId) ? "true" : "false");
      CoTaskMemFree(id); IMMDevice_Release(d);
    }
    IMMDeviceCollection_Release(col);
  }
  printf("]");
}

static void exe_of_pid(DWORD pid, wchar_t *out, int cap) {
  out[0] = 0;
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return;
  wchar_t path[MAX_PATH]; DWORD len = MAX_PATH;
  if (QueryFullProcessImageNameW(h, 0, path, &len)) { const wchar_t *b = wcsrchr(path, L'\\'); wcsncpy(out, b ? b + 1 : path, cap - 1); out[cap - 1] = 0; }
  CloseHandle(h);
}

static void list_sessions(void) {
  wchar_t seen[64][MAX_PATH]; int nseen = 0;
  IMMDeviceCollection *col = NULL; UINT n = 0;
  printf("[");
  if (SUCCEEDED(IMMDeviceEnumerator_EnumAudioEndpoints(g_enum, eRender, DEVICE_STATE_ACTIVE, &col))) {
    IMMDeviceCollection_GetCount(col, &n);
    for (UINT i = 0; i < n; i++) {
      IMMDevice *d = NULL; IAudioSessionManager2 *m = NULL; IAudioSessionEnumerator *se = NULL;
      if (FAILED(IMMDeviceCollection_Item(col, i, &d))) continue;
      if (SUCCEEDED(IMMDevice_Activate(d, &IID_IAudioSessionManager2_, CLSCTX_ALL, NULL, (void **)&m)) &&
          SUCCEEDED(IAudioSessionManager2_GetSessionEnumerator(m, &se))) {
        int cnt = 0; IAudioSessionEnumerator_GetCount(se, &cnt);
        for (int k = 0; k < cnt; k++) {
          IAudioSessionControl *c = NULL; IAudioSessionControl2 *c2 = NULL; DWORD pid = 0; AudioSessionState st;
          if (FAILED(IAudioSessionEnumerator_GetSession(se, k, &c))) continue;
          if (SUCCEEDED(IAudioSessionControl_QueryInterface(c, &IID_IAudioSessionControl2_, (void **)&c2))) {
            IAudioSessionControl2_GetProcessId(c2, &pid);
            IAudioSessionControl_GetState(c, &st);
            wchar_t exe[MAX_PATH]; exe_of_pid(pid, exe, MAX_PATH);
            int dup = !pid || !exe[0];
            for (int s = 0; s < nseen && !dup; s++) if (wieq(seen[s], exe)) dup = 1;
            if (!dup && nseen < 64) {
              wcscpy(seen[nseen], exe);
              printf(nseen ? ",{\"exe\":" : "{\"exe\":"); jsonw(stdout, exe);
              printf(",\"pid\":%lu,\"active\":%s}", (unsigned long)pid, st == AudioSessionStateActive ? "true" : "false");
              nseen++;
            }
            IAudioSessionControl2_Release(c2);
          }
          IAudioSessionControl_Release(c);
        }
      }
      if (se) IAudioSessionEnumerator_Release(se);
      if (m) IAudioSessionManager2_Release(m);
      IMMDevice_Release(d);
    }
    IMMDeviceCollection_Release(col);
  }
  printf("]\n");
}

/* nájdi zariadenie: 1) podľa ID, 2) podľa presného mena, 3) podľa časti mena, 4) predvolené */
static IMMDevice *resolve_device(const wchar_t *id, const wchar_t *name, EDataFlow flow, int allowDefault, const char **how, wchar_t *gotName) {
  IMMDevice *d = NULL; DWORD state = 0;
  if (id && *id && SUCCEEDED(IMMDeviceEnumerator_GetDevice(g_enum, id, &d))) {
    if (SUCCEEDED(IMMDevice_GetState(d, &state)) && state == DEVICE_STATE_ACTIVE) { *how = "id"; device_name(d, gotName, 512); return d; }
    IMMDevice_Release(d); d = NULL;
  }
  if (name && *name) {
    IMMDeviceCollection *col = NULL; UINT n = 0; IMMDevice *partial = NULL;
    if (SUCCEEDED(IMMDeviceEnumerator_EnumAudioEndpoints(g_enum, flow, DEVICE_STATE_ACTIVE, &col))) {
      IMMDeviceCollection_GetCount(col, &n);
      for (UINT i = 0; i < n && !d; i++) {
        IMMDevice *x = NULL; wchar_t nm[512];
        if (FAILED(IMMDeviceCollection_Item(col, i, &x))) continue;
        device_name(x, nm, 512);
        if (wieq(nm, name)) { d = x; continue; }
        if (!partial && (wcsstr(nm, name) || wcsstr(name, nm))) { partial = x; continue; }
        IMMDevice_Release(x);
      }
      IMMDeviceCollection_Release(col);
    }
    if (d) { if (partial) IMMDevice_Release(partial); *how = "name"; device_name(d, gotName, 512); return d; }
    if (partial) { *how = "name"; device_name(partial, gotName, 512); return partial; }
  }
  if (allowDefault && SUCCEEDED(IMMDeviceEnumerator_GetDefaultAudioEndpoint(g_enum, flow, eConsole, &d))) { *how = "default"; device_name(d, gotName, 512); return d; }
  return NULL;
}

/* ---------------------------------------------------------------- procesy */
static DWORD parent_of(DWORD pid, HANDLE snap) {
  PROCESSENTRY32W pe = { sizeof pe };
  if (Process32FirstW(snap, &pe)) do { if (pe.th32ProcessID == pid) return pe.th32ParentProcessID; } while (Process32NextW(snap, &pe));
  return 0;
}
/* koreňový proces appky podľa mena exe (Discord má veľa procesov, chceme toho hlavného) */
static DWORD find_root_pid(const wchar_t *exe) {
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return 0;
  DWORD found = 0;
  PROCESSENTRY32W pe = { sizeof pe };
  if (Process32FirstW(snap, &pe)) do {
    if (_wcsicmp(pe.szExeFile, exe) == 0) {
      DWORD pid = pe.th32ProcessID, par = pe.th32ParentProcessID;
      wchar_t pexe[MAX_PATH]; exe_of_pid(par, pexe, MAX_PATH);
      if (!wieq(pexe, exe)) { found = pid; break; }
      if (!found) found = pid;
    }
  } while (Process32NextW(snap, &pe));
  CloseHandle(snap);
  return found;
}
static DWORD root_of(DWORD pid) {
  wchar_t exe[MAX_PATH]; exe_of_pid(pid, exe, MAX_PATH);
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return pid;
  for (int guard = 0; guard < 16; guard++) {
    DWORD par = parent_of(pid, snap); wchar_t pexe[MAX_PATH];
    if (!par) break;
    exe_of_pid(par, pexe, MAX_PATH);
    if (!wieq(pexe, exe)) break;
    pid = par;
  }
  CloseHandle(snap);
  return pid;
}
/* Hlasitosť appiek v mixéri Windowsu. Loopback berie zvuk až PO nej, preto ju vyrovnávame naspäť. Drahé hľadanie
   relácií (zoznam procesov + všetky výstupy) beží len raz za pár sekúnd; časté čítanie ide z uložených rozhraní.
   Stopa appky: relácie jej stromu procesov. Stopa Systém: všetky ostatné okrem vylúčeného chatu; zosilní sa podľa
   NAJHLASNEJŠEJ počuteľnej appky, takže pomery medzi appkami ostanú a nič neprekročí svojich 100 %. */
enum { VOLMAX = 64, VOLPIDS = 8192 };
#define HEARD_MS 10000                  /* appka sa ráta za počuteľnú ešte 10 s po tom, čo stíchla */
/* v mingw hlavičke je len názov rozhrania, bez metód */
typedef struct Meter { const struct { HRESULT (STDMETHODCALLTYPE *QueryInterface)(struct Meter *, REFIID, void **); ULONG (STDMETHODCALLTYPE *AddRef)(struct Meter *); ULONG (STDMETHODCALLTYPE *Release)(struct Meter *);
  HRESULT (STDMETHODCALLTYPE *GetPeakValue)(struct Meter *, float *); } *lpVtbl; } Meter;
typedef struct { ISimpleAudioVolume *vol; IAudioSessionControl *ctl; Meter *meter; LPWSTR id; ULONGLONG heard; UINT dev; int self; } VolSess;
static VolSess g_vol[VOLMAX];
static int g_nvol;
static ULONGLONG g_bestSwap; /* kedy naposledy začala rozhodovať iná appka */
static void sess_free(VolSess *s) {
  if (s->vol) ISimpleAudioVolume_Release(s->vol);
  if (s->ctl) IAudioSessionControl_Release(s->ctl);
  if (s->meter) s->meter->lpVtbl->Release(s->meter);
  if (s->id) CoTaskMemFree(s->id);
  memset(s, 0, sizeof *s);
}
/* root = appka; inverse = všetko okrem nej (root 0 = úplne všetko) */
static void vol_scan(DWORD root, int inverse) {
  static DWORD pids[VOLPIDS], pars[VOLPIDS]; static BYTE mine[VOLPIDS]; /* mine = ďalší fxaudio (iná stopa), ten nič nehrá */
  wchar_t me[MAX_PATH] = L""; exe_of_pid(GetCurrentProcessId(), me, MAX_PATH);
  static VolSess old[VOLMAX];
  int np = 0, nold = g_nvol;
  memcpy(old, g_vol, sizeof old); memset(g_vol, 0, sizeof g_vol); g_nvol = 0;
  HANDLE snap = (root || inverse) ? CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) : INVALID_HANDLE_VALUE;
  if (snap != INVALID_HANDLE_VALUE) {
    PROCESSENTRY32W pe = { sizeof pe };
    if (Process32FirstW(snap, &pe)) do { if (np < VOLPIDS) { pids[np] = pe.th32ProcessID; pars[np] = pe.th32ParentProcessID; mine[np] = wieq(pe.szExeFile, me); np++; } } while (Process32NextW(snap, &pe));
    CloseHandle(snap);
    IMMDeviceCollection *col = NULL; UINT n = 0;
    if (SUCCEEDED(IMMDeviceEnumerator_EnumAudioEndpoints(g_enum, eRender, DEVICE_STATE_ACTIVE, &col))) {
      IMMDeviceCollection_GetCount(col, &n);
      for (UINT i = 0; i < n; i++) {
        IMMDevice *d = NULL; IAudioSessionManager2 *m = NULL; IAudioSessionEnumerator *se = NULL;
        if (FAILED(IMMDeviceCollection_Item(col, i, &d))) continue;
        if (SUCCEEDED(IMMDevice_Activate(d, &IID_IAudioSessionManager2_, CLSCTX_ALL, NULL, (void **)&m)) &&
            SUCCEEDED(IAudioSessionManager2_GetSessionEnumerator(m, &se))) {
          int cnt = 0; IAudioSessionEnumerator_GetCount(se, &cnt);
          for (int k = 0; k < cnt && g_nvol < VOLMAX; k++) {
            IAudioSessionControl2 *c2 = NULL; VolSess s = { 0 }; DWORD pid = 0; int in = 0; s.dev = i;
            if (FAILED(IAudioSessionEnumerator_GetSession(se, k, &s.ctl))) continue;
            if (SUCCEEDED(IAudioSessionControl_QueryInterface(s.ctl, &IID_IAudioSessionControl2_, (void **)&c2))) {
              IAudioSessionControl2_GetProcessId(c2, &pid);
              /* patrí relácia do stromu appky? (max. 16 úrovní rodičov) */
              DWORD x = pid;
              for (int g = 0; g < 16 && x && root; g++) {
                if (x == root) { in = 1; break; }
                DWORD par = 0; for (int j = 0; j < np; j++) if (pids[j] == x) { par = pars[j]; break; }
                if (par == x) break;
                x = par;
              }
              if (inverse) in = !in && pid;
              for (int j = 0; j < np && in; j++) if (pids[j] == pid) { if (mine[j]) in = 0; break; }
              s.self = pid == GetCurrentProcessId(); if (s.self) in = 1;
              if (in) IAudioSessionControl2_GetSessionInstanceIdentifier(c2, &s.id);
              IAudioSessionControl2_Release(c2);
            }
            if (in && SUCCEEDED(IAudioSessionControl_QueryInterface(s.ctl, &IID_ISimpleAudioVolume_, (void **)&s.vol))) {
              IAudioSessionControl_QueryInterface(s.ctl, &IID_IAudioMeterInformation_, (void **)&s.meter);
              for (int j = 0; j < nold; j++) if (s.id && old[j].id && wcscmp(s.id, old[j].id) == 0) { s.heard = old[j].heard; break; }
              g_vol[g_nvol++] = s;
            } else sess_free(&s);
          }
        }
        if (se) IAudioSessionEnumerator_Release(se);
        if (m) IAudioSessionManager2_Release(m);
        IMMDevice_Release(d);
      }
      IMMDeviceCollection_Release(col);
    }
  }
  for (int j = 0; j < nold; j++) sess_free(&old[j]);
}
/* Hlasitosť z relácií, ktoré naozaj počuť (tichá relácia na 100 %, napr. hlasový kanál hry, nerozhoduje); platí
   najhlasnejšia, stlmená = 0. *own = hlasitosť samotného nahrávania na tom istom výstupe: mixér ako MixItUp stíši
   aj fxaudio.exe a zvuk by zoslabol druhýkrát. meters = zisti aj, čo práve hrá.
   Vráti 0 = nič nepočuť, ostávajú posledné hodnoty. */
static int vol_read(float *outVol, float *own, int meters) {
  static wchar_t lastId[512]; LPCWSTR id = NULL;
  int heard = 0; float best = -1.f; ULONGLONG t = GetTickCount64();
  for (int i = 0; i < g_nvol; i++) {
    VolSess *s = &g_vol[i]; float v = 1.f, pk = 0.f, o = 1.f; BOOL mute = FALSE; AudioSessionState st = AudioSessionStateInactive;
    if (s->self) continue;
    if (meters && SUCCEEDED(IAudioSessionControl_GetState(s->ctl, &st)) && st == AudioSessionStateActive &&
        (!s->meter || FAILED(s->meter->lpVtbl->GetPeakValue(s->meter, &pk)) || pk > 0.0001f)) s->heard = t;
    if (!s->heard || t - s->heard > HEARD_MS || FAILED(ISimpleAudioVolume_GetMasterVolume(s->vol, &v))) continue;
    ISimpleAudioVolume_GetMute(s->vol, &mute);
    if (mute) v = 0.f;
    for (int j = 0; j < g_nvol; j++) if (g_vol[j].self && g_vol[j].dev == s->dev) {
      float x = 1.f; BOOL mu = FALSE;
      if (FAILED(ISimpleAudioVolume_GetMasterVolume(g_vol[j].vol, &x))) continue;
      ISimpleAudioVolume_GetMute(g_vol[j].vol, &mu);
      if (mu) ISimpleAudioVolume_SetMute(g_vol[j].vol, FALSE, NULL);
      if (x < 0.005f) { ISimpleAudioVolume_SetMasterVolume(g_vol[j].vol, 1.f, NULL); x = 1.f; } /* z ticha sa zosilniť nedá */
      if (x < o) o = x;
    }
    heard = 1; if (v * o > best) { best = v * o; *outVol = v; *own = o; id = s->id; }
  }
  if (id && wcsncmp(id, lastId, 511)) { if (lastId[0]) g_bestSwap = t; wcsncpy(lastId, id, 511); }
  return heard;
}
static int alive(DWORD pid) {
  HANDLE h = OpenProcess(SYNCHRONIZE, FALSE, pid);
  if (!h) return 0;
  DWORD r = WaitForSingleObject(h, 0);
  CloseHandle(h);
  return r == WAIT_TIMEOUT;
}
/* okno pokrýva celý monitor = fullscreen alebo borderless = asi hra */
static int covers_monitor(HWND w) {
  RECT r; MONITORINFO mi = { sizeof mi };
  if (!GetWindowRect(w, &r)) return 0;
  if (!GetMonitorInfoW(MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST), &mi)) return 0;
  return r.left <= mi.rcMonitor.left && r.top <= mi.rcMonitor.top && r.right >= mi.rcMonitor.right && r.bottom >= mi.rcMonitor.bottom;
}

/* ---------------------------------------------------------------- aktivácia process loopbacku (async COM) */
typedef struct {
  IActivateAudioInterfaceCompletionHandler iface;
  LONG ref; HANDLE done; HRESULT hr; IAudioClient *client;
} Handler;
static HRESULT STDMETHODCALLTYPE h_qi(IActivateAudioInterfaceCompletionHandler *This, REFIID riid, void **pp) {
  if (IsEqualGUID(riid, &IID_IUnknown_) || IsEqualGUID(riid, &IID_IAgileObject_) || IsEqualGUID(riid, &IID_IActivateAudioInterfaceCompletionHandler_)) {
    *pp = This; InterlockedIncrement(&((Handler *)This)->ref); return S_OK;
  }
  *pp = NULL; return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE h_addref(IActivateAudioInterfaceCompletionHandler *This) { return InterlockedIncrement(&((Handler *)This)->ref); }
static ULONG STDMETHODCALLTYPE h_release(IActivateAudioInterfaceCompletionHandler *This) {
  Handler *h = (Handler *)This; LONG r = InterlockedDecrement(&h->ref);
  if (r == 0) { CloseHandle(h->done); free(h); }
  return r;
}
static HRESULT STDMETHODCALLTYPE h_done(IActivateAudioInterfaceCompletionHandler *This, IActivateAudioInterfaceAsyncOperation *op) {
  Handler *h = (Handler *)This; HRESULT hr = E_FAIL; IUnknown *unk = NULL;
  if (SUCCEEDED(IActivateAudioInterfaceAsyncOperation_GetActivateResult(op, &hr, &unk)) && SUCCEEDED(hr) && unk) {
    hr = IUnknown_QueryInterface(unk, &IID_IAudioClient_, (void **)&h->client);
  }
  if (unk) IUnknown_Release(unk);
  h->hr = hr; SetEvent(h->done);
  return S_OK;
}
static IActivateAudioInterfaceCompletionHandlerVtbl g_hvt = { h_qi, h_addref, h_release, h_done };

static IAudioClient *activate_process_loopback(DWORD pid, DWORD loopMode) {
  static PFN_ActivateAudioInterfaceAsync fn;
  if (!fn) { HMODULE m = LoadLibraryW(L"Mmdevapi.dll"); if (m) fn = (PFN_ActivateAudioInterfaceAsync)GetProcAddress(m, "ActivateAudioInterfaceAsync"); }
  if (!fn) { ev("error", L"ActivateAudioInterfaceAsync chýba (treba Windows 10 2004+ / 11)", "noapi"); return NULL; }
  ACTIVATION_PARAMS ap = { ACTIVATION_TYPE_PROCESS_LOOPBACK, { pid, loopMode } };
  PROPVARIANT pv; PropVariantInit(&pv);
  pv.vt = VT_BLOB; pv.blob.cbSize = sizeof ap; pv.blob.pBlobData = (BYTE *)&ap;
  Handler *h = calloc(1, sizeof *h);
  h->iface.lpVtbl = &g_hvt; h->ref = 1; h->done = CreateEventW(NULL, FALSE, FALSE, NULL); h->hr = E_FAIL;
  IActivateAudioInterfaceAsyncOperation *op = NULL;
  IAudioClient *client = NULL;
  HRESULT hr = fn(L"VAD\\Process_Loopback", &IID_IAudioClient_, &pv, &h->iface, &op);
  if (SUCCEEDED(hr) && WaitForSingleObject(h->done, 5000) == WAIT_OBJECT_0 && SUCCEEDED(h->hr)) { client = h->client; h->client = NULL; }
  if (op) IActivateAudioInterfaceAsyncOperation_Release(op);
  if (h->client) IAudioClient_Release(h->client);
  h_release(&h->iface);
  return client;
}

/* ---------------------------------------------------------------- zachytávanie */
typedef struct {
  IAudioClient *client; IAudioCaptureClient *cap; HANDLE evt;
  int is16;              /* záloha: zdroj nám dáva 16-bit PCM */
  int srcCh;
  /* vlastný formát zariadenia: prevod (kanály, vzorkovanie) robíme tu, nie v audiodg.
     Prevod vo Windows beží v tom istom vlákne, ktoré hrá zvuk do reproduktorov, a pri plne
     vyťaženom procesore sa potom sekal aj samotný systémový zvuk. */
  int native, nCh, bits, isFloat, rate, block;
  DWORD mask;
  double pos; float last[2]; int haveLast; float lp[2][2];
} Source;

static void src_close(Source *s) {
  if (s->client) IAudioClient_Stop(s->client);
  if (s->cap) IAudioCaptureClient_Release(s->cap);
  if (s->client) IAudioClient_Release(s->client);
  s->cap = NULL; s->client = NULL;
}

static void make_fmt(WAVEFORMATEXTENSIBLE *f, int is16) {
  memset(f, 0, sizeof *f);
  f->Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
  f->Format.nChannels = CH; f->Format.nSamplesPerSec = RATE;
  f->Format.wBitsPerSample = is16 ? 16 : 32;
  f->Format.nBlockAlign = CH * f->Format.wBitsPerSample / 8;
  f->Format.nAvgBytesPerSec = RATE * f->Format.nBlockAlign;
  f->Format.cbSize = sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX);
  f->Samples.wValidBitsPerSample = f->Format.wBitsPerSample;
  f->dwChannelMask = SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT;
  f->SubFormat = is16 ? KSDATAFORMAT_SUBTYPE_PCM_ : KSDATAFORMAT_SUBTYPE_IEEE_FLOAT_;
}

/* zariadenie v jeho vlastnom formáte (bez prevodu vo Windows); 0 = formát nepoznáme, skús prevod vo Windows */
static int native_init(Source *s, IAudioClient *client, int loopback) {
  WAVEFORMATEX *mf = NULL;
  if (FAILED(IAudioClient_GetMixFormat(client, &mf)) || !mf) return 0;
  int isFloat = 0, isPcm = 0, bits = mf->wBitsPerSample; DWORD mask = 0;
  if (mf->wFormatTag == WAVE_FORMAT_EXTENSIBLE && mf->cbSize >= 22) {
    WAVEFORMATEXTENSIBLE *x = (WAVEFORMATEXTENSIBLE *)mf;
    isFloat = IsEqualGUID(&x->SubFormat, &KSDATAFORMAT_SUBTYPE_IEEE_FLOAT_);
    isPcm = IsEqualGUID(&x->SubFormat, &KSDATAFORMAT_SUBTYPE_PCM_);
    mask = x->dwChannelMask;
  } else if (mf->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) isFloat = 1;
  else if (mf->wFormatTag == WAVE_FORMAT_PCM) isPcm = 1;
  int ok = mf->nChannels >= 1 && mf->nChannels <= 16 && mf->nSamplesPerSec >= 8000 && mf->nSamplesPerSec <= 384000 &&
           ((isFloat && bits == 32) || (isPcm && (bits == 16 || bits == 24 || bits == 32)));
  HRESULT hr = E_FAIL;
  if (ok) {
    DWORD flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK | (loopback ? AUDCLNT_STREAMFLAGS_LOOPBACK : 0);
    hr = IAudioClient_Initialize(client, AUDCLNT_SHAREMODE_SHARED, flags, 10000000 /* 1 s */, 0, mf, NULL);
  }
  if (SUCCEEDED(hr)) {
    s->native = 1; s->nCh = mf->nChannels; s->bits = bits; s->isFloat = isFloat; s->rate = (int)mf->nSamplesPerSec;
    s->block = mf->nBlockAlign; s->mask = mask; s->pos = 0; s->haveLast = 0; memset(s->lp, 0, sizeof s->lp);
    fprintf(stderr, "{\"ev\":\"fmt\",\"rate\":%d,\"ch\":%d,\"bits\":%d,\"float\":%d,\"native\":1}\n", s->rate, s->nCh, bits, isFloat); fflush(stderr);
  }
  CoTaskMemFree(mf);
  return SUCCEEDED(hr);
}

/* inicializuj klienta: zariadenie najprv v jeho vlastnom formáte, inak (a pri zvuku jednej appky)
   vo formáte 48k float stereo a prevod spraví Windows (AUTOCONVERTPCM) */
static int src_start(Source *s, IAudioClient *client, int loopback, int device) {
  s->client = client; s->is16 = 0; s->srcCh = CH; s->native = 0;
  if (device && native_init(s, client, loopback)) {
    IAudioClient_SetEventHandle(client, s->evt);
    if (FAILED(IAudioClient_GetService(client, &IID_IAudioCaptureClient_, (void **)&s->cap))) { src_close(s); return 0; }
    if (FAILED(IAudioClient_Start(client))) { src_close(s); return 0; }
    return 1;
  }
  DWORD flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
  if (loopback) flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
  WAVEFORMATEXTENSIBLE f; HRESULT hr = E_FAIL;
  for (int attempt = 0; attempt < 2; attempt++) {
    make_fmt(&f, attempt);
    hr = IAudioClient_Initialize(client, AUDCLNT_SHAREMODE_SHARED, flags, 10000000 /* 1 s */, 0, (WAVEFORMATEX *)&f, NULL);
    if (SUCCEEDED(hr)) { s->is16 = attempt; break; }
  }
  if (FAILED(hr)) { char m[64]; sprintf(m, "init 0x%08lx", (unsigned long)hr); ev("error", L"Initialize zlyhal", m); src_close(s); return 0; }
  IAudioClient_SetEventHandle(client, s->evt);
  if (FAILED(IAudioClient_GetService(client, &IID_IAudioCaptureClient_, (void **)&s->cap))) { src_close(s); return 0; }
  if (FAILED(IAudioClient_Start(client))) { src_close(s); return 0; }
  return 1;
}

/* kruhový buffer s float vzorkami (interleaved stereo) */
static float g_ring[RING_FRAMES * CH];
static size_t g_head, g_count; /* head = index najstaršieho rámca */
/* vyrovnanie hlasitosti appky z mixéra Windowsu: g_gainT = cieľ, g_gain sa k nemu plynulo blíži (bez lupnutia) */
static float g_gain = 1.f, g_gainT = 1.f, g_up = 0.0015f; /* g_up = ako rýchlo sa smie pridávať (uberá sa vždy rýchlo) */

static void ring_push(const float *src, size_t frames) {
  if (frames > RING_FRAMES) { src += (frames - RING_FRAMES) * CH; frames = RING_FRAMES; }
  for (size_t i = 0; i < frames; i++) {
    size_t pos = (g_head + g_count) % RING_FRAMES;
    if (g_count == RING_FRAMES) { g_head = (g_head + 1) % RING_FRAMES; g_count--; }
    pos = (g_head + g_count) % RING_FRAMES;
    g_gain += (g_gainT - g_gain) * (g_gainT > g_gain ? g_up : 0.0015f); /* 0.0015 = ~15 ms pri 48 kHz */
    float l = src ? src[i * CH] : 0.f, r = src ? src[i * CH + 1] : 0.f;
    if (g_gain > 1.0001f) { /* zosilnené: nikdy nie nad plnú úroveň (radšej na chvíľu uber, ako skresliť) */
      float al = l < 0 ? -l : l, ar = r < 0 ? -r : r, top = al > ar ? al : ar;
      if (top * g_gain > 1.f) g_gain = top < 1.f ? 1.f / top : 1.f;
    }
    l *= g_gain; r *= g_gain;
    g_ring[pos * CH] = l;
    g_ring[pos * CH + 1] = r;
    g_count++;
  }
}
static size_t ring_pop(float *dst, size_t frames) {
  size_t n = frames < g_count ? frames : g_count;
  for (size_t i = 0; i < n; i++) {
    size_t pos = (g_head + i) % RING_FRAMES;
    dst[i * CH] = g_ring[pos * CH]; dst[i * CH + 1] = g_ring[pos * CH + 1];
  }
  g_head = (g_head + n) % RING_FRAMES; g_count -= n;
  return n;
}
static void ring_drop(size_t frames) { if (frames > g_count) frames = g_count; g_head = (g_head + frames) % RING_FRAMES; g_count -= frames; }

/* jedna vzorka kanála c z rámca p ako float */
static float smp(const Source *s, const BYTE *p, int c) {
  if (s->isFloat) return ((const float *)p)[c];
  if (s->bits == 16) return ((const short *)p)[c] / 32768.f;
  if (s->bits == 24) { const BYTE *b = p + c * 3; int v = (int)((unsigned)b[0] << 8 | (unsigned)b[1] << 16 | (unsigned)b[2] << 24) >> 8; return v / 8388608.f; }
  return (float)(((const int *)p)[c] / 2147483648.0);
}
/* rámec zariadenia → stereo (viackanálový zvuk sa zmieša: stred a zadné do oboch strán, LFE vynecháme) */
static void to_stereo(const Source *s, const BYTE *p, float *L, float *R) {
  if (s->nCh == 1) { *L = *R = smp(s, p, 0); return; }
  if (s->nCh == 2) { *L = smp(s, p, 0); *R = smp(s, p, 1); return; }
  static const DWORD order[8] = { SPEAKER_FRONT_LEFT, SPEAKER_FRONT_RIGHT, SPEAKER_FRONT_CENTER, SPEAKER_LOW_FREQUENCY, SPEAKER_BACK_LEFT, SPEAKER_BACK_RIGHT, SPEAKER_SIDE_LEFT, SPEAKER_SIDE_RIGHT };
  float l = 0, r = 0; DWORD m = s->mask; int bit = 0;
  for (int c = 0; c < s->nCh; c++) {
    DWORD sp = 0;
    if (m) { while (bit < 32 && !(m & (1u << bit))) bit++; sp = bit < 32 ? (1u << bit) : 0; bit++; }
    else sp = c < 8 ? order[c] : 0;
    float v = smp(s, p, c);
    switch (sp) {
      case SPEAKER_FRONT_LEFT: case SPEAKER_FRONT_LEFT_OF_CENTER: l += v; break;
      case SPEAKER_FRONT_RIGHT: case SPEAKER_FRONT_RIGHT_OF_CENTER: r += v; break;
      case SPEAKER_FRONT_CENTER: l += 0.7071f * v; r += 0.7071f * v; break;
      case SPEAKER_BACK_LEFT: case SPEAKER_SIDE_LEFT: l += 0.7071f * v; break;
      case SPEAKER_BACK_RIGHT: case SPEAKER_SIDE_RIGHT: r += 0.7071f * v; break;
      case SPEAKER_BACK_CENTER: l += 0.5f * v; r += 0.5f * v; break;
      default: break; /* LFE a ostatné */
    }
  }
  *L = l; *R = r;
}
/* paket zariadenia → 48 kHz stereo do kruhového buffra (lineárne prevzorkovanie, pri zmenšovaní s jemným filtrom) */
#define NMAX 384000
static void native_push(Source *s, const BYTE *data, UINT32 frames) {
  static float in[(NMAX + 1) * CH], outb[(RATE + 64) * CH];
  if (frames > (UINT32)s->rate) frames = (UINT32)s->rate; /* max 1 s naraz */
  if (!frames) return;
  float *x = in + CH; /* x[-1] = posledná vzorka predošlého paketu */
  for (UINT32 i = 0; i < frames; i++) {
    float L = 0, R = 0;
    if (data) to_stereo(s, data + (size_t)i * s->block, &L, &R);
    x[i * CH] = L; x[i * CH + 1] = R;
  }
  if (s->rate == RATE) { ring_push(x, frames); return; }
  double step = (double)s->rate / RATE;
  if (step >= 1.5) { /* zmenšovanie (napr. 96 kHz): [1 2 1]/4, aby neprenikali vysoké tóny */
    for (UINT32 i = 0; i < frames; i++) for (int c = 0; c < CH; c++) {
      float v = x[i * CH + c], y = 0.25f * s->lp[c][0] + 0.5f * s->lp[c][1] + 0.25f * v;
      s->lp[c][0] = s->lp[c][1]; s->lp[c][1] = v; x[i * CH + c] = y;
    }
  }
  if (!s->haveLast) { s->last[0] = x[0]; s->last[1] = x[1]; s->haveLast = 1; s->pos = 1; }
  in[0] = s->last[0]; in[1] = s->last[1];
  /* y[0] = posledná vzorka, y[k] = x[k-1]; pos v rozsahu [0, frames) */
  size_t n = 0; double pos = s->pos;
  while (pos < frames && n < RATE + 32) {
    size_t i = (size_t)pos; float f = (float)(pos - i);
    for (int c = 0; c < CH; c++) outb[n * CH + c] = in[i * CH + c] * (1 - f) + in[(i + 1) * CH + c] * f;
    n++; pos += step;
  }
  s->pos = pos - frames;
  s->last[0] = x[(frames - 1) * CH]; s->last[1] = x[(frames - 1) * CH + 1];
  ring_push(outb, n);
}

/* vyber všetky čakajúce pakety zo zdroja; vráti 0, ak zariadenie zmizlo */
static int src_drain(Source *s) {
  static float conv[RATE * CH];
  UINT32 next = 0;
  for (;;) {
    HRESULT hr = IAudioCaptureClient_GetNextPacketSize(s->cap, &next);
    if (FAILED(hr)) return 0;
    if (!next) return 1;
    BYTE *data = NULL; UINT32 frames = 0; DWORD fl = 0;
    hr = IAudioCaptureClient_GetBuffer(s->cap, &data, &frames, &fl, NULL, NULL);
    if (FAILED(hr)) return 0;
    if (s->native) { native_push(s, (fl & AUDCLNT_BUFFERFLAGS_SILENT) ? NULL : data, frames); IAudioCaptureClient_ReleaseBuffer(s->cap, frames); continue; }
    if (frames > RATE) frames = RATE;
    if ((fl & AUDCLNT_BUFFERFLAGS_SILENT) || !data) ring_push(NULL, frames);
    else if (s->is16) {
      const short *p = (const short *)data;
      for (UINT32 i = 0; i < frames * CH; i++) conv[i] = p[i] / 32768.f;
      ring_push(conv, frames);
    } else ring_push((const float *)data, frames);
    IAudioCaptureClient_ReleaseBuffer(s->cap, frames);
  }
}

/* ---------------------------------------------------------------- main */
static const wchar_t *arg(int argc, wchar_t **argv, const wchar_t *key) {
  for (int i = 1; i < argc - 1; i++) if (wcscmp(argv[i], key) == 0) return argv[i + 1];
  return NULL;
}
static int flag(int argc, wchar_t **argv, const wchar_t *key) {
  for (int i = 1; i < argc; i++) if (wcscmp(argv[i], key) == 0) return 1;
  return 0;
}

int main(void) {
  int argc = 0;
  wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  SetConsoleOutputCP(CP_UTF8);
  if (FAILED(CoInitializeEx(NULL, COINIT_MULTITHREADED))) return 2;
  if (FAILED(CoCreateInstance(&CLSID_MMDeviceEnumerator_, NULL, CLSCTX_ALL, &IID_IMMDeviceEnumerator_, (void **)&g_enum))) { fprintf(stderr, "no enumerator\n"); return 2; }

  const wchar_t *cmd = argc > 1 ? argv[1] : L"";
  if (wcscmp(cmd, L"list") == 0) {
    printf("{\"render\":"); list_flow(eRender);
    printf(",\"capture\":"); list_flow(eCapture);
    printf("}\n"); fflush(stdout); return 0;
  }
  if (wcscmp(cmd, L"sessions") == 0) { list_sessions(); fflush(stdout); return 0; }
  if (wcscmp(cmd, L"capture") != 0) { fprintf(stderr, "pouzitie: fxaudio list | sessions | capture [volby]\n"); return 1; }

  const wchar_t *pipeName = arg(argc, argv, L"--pipe");
  const wchar_t *devId = arg(argc, argv, L"--device");
  const wchar_t *devName = arg(argc, argv, L"--name");
  const wchar_t *flowS = arg(argc, argv, L"--flow");
  const wchar_t *procExe = arg(argc, argv, L"--process");
  const wchar_t *games = arg(argc, argv, L"--games");
  const wchar_t *exclude = arg(argc, argv, L"--exclude");
  const wchar_t *epochFile = arg(argc, argv, L"--epoch-file");
  const wchar_t *without = arg(argc, argv, L"--without");
  int useDefault = flag(argc, argv, L"--default");
  int foreground = flag(argc, argv, L"--foreground");
  int fullVolume = flag(argc, argv, L"--full-volume");
  EDataFlow flow = (flowS && wcscmp(flowS, L"capture") == 0) ? eCapture : eRender;
  /* 0 zariadenie, 1 proces, 2 popredie, 3 všetko okrem appky (systém bez Discordu) */
  int mode = foreground ? 2 : procExe ? 1 : (without && *without && flow == eRender) ? 3 : 0;
  DWORD selfPid = GetCurrentProcessId();

  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (pipeName) {
    out = CreateNamedPipeW(pipeName, PIPE_ACCESS_OUTBOUND, PIPE_TYPE_BYTE | PIPE_WAIT, 1, 1 << 20, 0, 0, NULL);
    if (out == INVALID_HANDLE_VALUE) { ev("error", pipeName, "pipe"); return 3; }
    ev("waiting", pipeName, "pipe");
    if (!ConnectNamedPipe(out, NULL) && GetLastError() != ERROR_PIPE_CONNECTED) { ev("error", pipeName, "connect"); return 3; }
  }
  SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);

  Source src = { 0 };
  src.evt = CreateEventW(NULL, FALSE, FALSE, NULL);
  DWORD boundPid = 0;
  ULONGLONG lastTry = 0, lastFg = 0, lastVol = 0, lastScan = 0;
  DWORD scannedPid = 0;
  int lastPct = -1; float appVol = 1.f, ownVol = 1.f; ULONGLONG lastMeter = 0;

  LARGE_INTEGER freq, t0, now;
  QueryPerformanceFrequency(&freq); QueryPerformanceCounter(&t0);
  /* spoločný začiatok všetkých stôp: ffmpeg otvára rúry jednu po druhej, takže každý pomocník sa pripojí
     o kúsok neskôr. Prvý zapíše svoj čas do súboru, ostatní začnú počítať od neho (chýbajúci kúsok = ticho),
     takže vzorka 0 je vo všetkých stopách v rovnakom okamihu. */
  if (epochFile) {
    HANDLE ef = CreateFileW(epochFile, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    if (ef != INVALID_HANDLE_VALUE) {
      DWORD wr = 0; WriteFile(ef, &t0.QuadPart, sizeof(t0.QuadPart), &wr, NULL); CloseHandle(ef);
    } else {
      for (int tries = 0; tries < 50; tries++) {
        HANDLE rf = CreateFileW(epochFile, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
        if (rf != INVALID_HANDLE_VALUE) {
          LONGLONG e = 0; DWORD rd = 0;
          BOOL ok = ReadFile(rf, &e, sizeof(e), &rd, NULL); CloseHandle(rf);
          if (ok && rd == sizeof(e)) {
            /* len rozumný rozdiel (max 5 s dozadu), inak radšej vlastný čas */
            if (e <= t0.QuadPart && t0.QuadPart - e < freq.QuadPart * 5) {
              fprintf(stderr, "{\"ev\":\"epoch\",\"shift\":%.1f}\n", (double)(t0.QuadPart - e) * 1000.0 / (double)freq.QuadPart); fflush(stderr);
              t0.QuadPart = e;
            }
            break;
          }
        }
        Sleep(2);
      }
    }
  }
  unsigned long long written = 0;
  static float outbuf[RATE * CH];
  float peak = 0; ULONGLONG lastLvl = 0;

  for (;;) {
    ULONGLONG tick = GetTickCount64();

    /* ---- napoj zdroj, keď nie je */
    if (!src.client && tick - lastTry > 1000) {
      lastTry = tick;
      if (mode == 0) {
        const char *how = ""; wchar_t got[512] = L"";
        IMMDevice *d = resolve_device(devId, devName, flow, useDefault, &how, got);
        if (d) {
          IAudioClient *c = NULL;
          if (SUCCEEDED(IMMDevice_Activate(d, &IID_IAudioClient_, CLSCTX_ALL, NULL, (void **)&c)) && src_start(&src, c, flow == eRender, 1)) ev_dev(got, how, d);
          IMMDevice_Release(d);
        } else ev("missing", devName ? devName : L"", "device");
      } else if (mode == 3) {
        /* appka nebeží → vylúčime samých seba (nič nehráme), takže prídu všetky appky */
        DWORD pid = find_root_pid(without);
        IAudioClient *c = activate_process_loopback(pid ? pid : selfPid, LOOPBACK_MODE_EXCLUDE_TREE);
        if (c && src_start(&src, c, 1, 0)) { boundPid = pid; ev("bound", without, pid ? "exclude" : "exclude-wait"); }
        else {
          /* starší Windows: obyčajný loopback zariadenia (appka v ňom potom bude) */
          if (c) src_close(&src);
          ev("fallback", without, "exclude");
          mode = 0; lastTry = 0;
        }
      } else if (mode == 1) {
        DWORD pid = find_root_pid(procExe);
        if (pid) { IAudioClient *c = activate_process_loopback(pid, LOOPBACK_MODE_INCLUDE_TREE); if (c && src_start(&src, c, 1, 0)) { boundPid = pid; ev("bound", procExe, "process"); } }
        else ev("missing", procExe, "process");
      }
    }

    /* ---- režim hry v popredí: každú 1,5 s pozri, či sa nezmenila */
    if (mode == 2 && tick - lastFg > 1500) {
      lastFg = tick;
      HWND w = GetForegroundWindow(); DWORD pid = 0;
      if (w) GetWindowThreadProcessId(w, &pid);
      if (pid && pid != selfPid) {
        wchar_t exe[MAX_PATH]; exe_of_pid(pid, exe, MAX_PATH);
        int isGame = exe[0] && !inlist(exclude, exe) && (inlist(games, exe) || covers_monitor(w));
        DWORD root = isGame ? root_of(pid) : 0;
        if (isGame && root != boundPid) {
          src_close(&src);
          IAudioClient *c = activate_process_loopback(root, LOOPBACK_MODE_INCLUDE_TREE);
          if (c && src_start(&src, c, 1, 0)) { boundPid = root; ev("bound", exe, "foreground"); }
          else boundPid = 0;
        }
      }
      if (boundPid && !alive(boundPid)) { src_close(&src); boundPid = 0; ev("missing", L"", "foreground"); }
    }
    /* systém bez appky: appka sa zapla alebo vypla → napoj nanovo, nech je vylúčená presne ona */
    if (mode == 3 && src.client && tick - lastTry > 2000) {
      lastTry = tick;
      int rebind = boundPid ? !alive(boundPid) : find_root_pid(without) != 0;
      if (rebind) { src_close(&src); boundPid = 0; lastTry = 0; }
    }
    if (mode == 1 && boundPid && tick - lastTry > 2000) {
      lastTry = tick;
      if (!alive(boundPid)) { src_close(&src); boundPid = 0; ev("missing", procExe, "process"); }
    }

    /* ---- hlasitosť z mixéra Windowsu vyrovnaj naspäť: appky len pri --full-volume, stíšené samotné nahrávanie vždy */
    if (flow == eRender && tick - lastVol >= 30) {
      int sys = mode == 0 || mode == 3; /* stopa Systém: všetko, čo je v nej počuť */
      lastVol = tick;
      /* relácie hľadaj nanovo len pri zmene appky, raz za 3 s, alebo kým appka ešte nijakú nemá (raz za 1 s) */
      if (boundPid != scannedPid || !lastScan || tick - lastScan > 3000 || (!g_nvol && tick - lastScan > 1000)) {
        if (boundPid != scannedPid) appVol = ownVol = 1.f;
        vol_scan(boundPid, sys); scannedPid = boundPid; lastScan = tick; lastMeter = 0;
      }
      int meters = tick - lastMeter >= 200; if (meters) lastMeter = tick;
      if (sys || boundPid) vol_read(&appVol, &ownVol, meters); /* ticho = platia posledné hodnoty */
      int pct = sys || boundPid ? (int)(appVol * 100.f + .5f) : -1;
      /* pod 2 % (alebo stlmené) už v zvuku nič nie je, zosilnenie by vytiahlo len šum */
      g_gainT = (fullVolume && pct >= 2 ? 1.f / appVol : 1.f) / ownVol;
      /* Systém: hlasná appka stíchla a rozhoduje tichšia (hra) → pridávaj pomaly (~1,5 s), nech to neskočí */
      g_up = sys && g_bestSwap && tick - g_bestSwap < 5000 ? 0.000014f : 0.0015f;
      if (fullVolume && pct != lastPct) {
        lastPct = pct;
        if (pct >= 0) { fprintf(stderr, "{\"ev\":\"appvol\",\"v\":%d}\n", pct); fflush(stderr); }
      }
    }

    /* ---- čakaj na dáta (max 10 ms) a vyber ich */
    if (src.client) {
      WaitForSingleObject(src.evt, 10);
      if (!src_drain(&src)) { src_close(&src); boundPid = 0; ev("lost", L"", "invalidated"); }
    } else Sleep(10);

    /* ---- zapisuj presne podľa hodín: chýbajúce dáta = ticho, prebytok = zahodiť */
    QueryPerformanceCounter(&now);
    unsigned long long target = (unsigned long long)((double)(now.QuadPart - t0.QuadPart) * RATE / freq.QuadPart);
    if (target <= LAT_FRAMES) continue;
    target -= LAT_FRAMES;
    if (target <= written) continue;
    size_t need = (size_t)(target - written);
    if (g_count > need + MAX_EXTRA) ring_drop(g_count - need - MAX_EXTRA / 2);
    while (need) {
      size_t chunk = need > RATE ? RATE : need;
      size_t got = ring_pop(outbuf, chunk);
      if (got < chunk) memset(outbuf + got * CH, 0, (chunk - got) * CH * sizeof(float));
      for (size_t i = 0; i < chunk * CH; i++) { float a = outbuf[i] < 0 ? -outbuf[i] : outbuf[i]; if (a > peak) peak = a; }
      DWORD wr = 0;
      if (!WriteFile(out, outbuf, (DWORD)(chunk * CH * sizeof(float)), &wr, NULL)) return 0; /* ffmpeg skončil */
      written += chunk; need -= chunk;
    }
    if (tick - lastLvl >= 100) { lastLvl = tick; fprintf(stderr, "{\"ev\":\"lvl\",\"v\":%.3f}\n", peak > 1 ? 1.0 : peak); fflush(stderr); peak = 0; }
  }
}

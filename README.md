# LookAtThis

*„Pozri sa na to.“* Ľahký replay buffer a nahrávanie obrazovky pre Windows. Beží potichu na pozadí, jednou skratkou uloží posledné sekundy hry a každý zvuk (hra, hlasový chat, mikrofón, systém) dá do vlastnej stopy. K tomu jednoduchý editor a prehrávač hocijakých videí so všetkými zvukovými stopami.

## Inštalácia

Stiahni `LookAtThis-Setup-….exe` z [Releases](https://github.com/Skyramp420/LookAtThis/releases/latest) a nainštaluj. Appka sa potom aktualizuje sama. Kým inštalačka nie je podpísaná, Windows ukáže modré okno: *Ďalšie informácie → Spustiť aj tak*.

Ako vydať novú verziu, je v [VYDANIE.md](VYDANIE.md).

## Spustenie zo zdrojákov

1. Dvojklik na **`Spustit.bat`**. Pri prvom spustení sa asi minútu inštaluje, potom sa appka otvorí.
2. Prejdi **sprievodcu** (skratky, zvuk so živými meračmi, výkon podľa tvojho PC, priečinok a overlay). Znova ho spustíš v Nastavenia → O appke.
3. Ak máš iný nahrávací program (OBS, ShadowPlay, Xbox Game Bar), vypni v ňom replay buffer, nech sa dve appky nebijú o grafiku a disk.

Normálnu inštalačku s ikonkou v Štarte urobí `Vytvorit-instalacku.bat` (výsledok je v priečinku `dist`).

## Ako sa ovláda

| Čo | Ako |
|---|---|
| **Uložiť klip** | `Alt+F10` uloží posledných 60 s. Dĺžku rýchlo zmeníš kliknutím na ňu v karte bufferu vľavo dole (15 s až 10 min) |
| **Nahrávanie** | `Alt+F9` spustí, druhé `Alt+F9` zastaví a uloží |
| **Klipy** | Klik otvorí editor. `Ctrl` + klik (alebo krúžok v rohu) vyberie viac klipov, `Shift` + klik celý rozsah, `Ctrl+A` všetko. Vybrané klipy spojíš v editore alebo vymažeš (`Delete`) |
| **Triedenie** | Pásik hier hore filtruje podľa hry (pravý klik na hru = premenovať). Hviezdička na klipe = obľúbené. Zoradíš podľa dátumu, dĺžky, veľkosti alebo názvu a zoskupíš podľa dní alebo hier. Hru klipu zmeníš cez pravý klik → *Zmeniť hru* |
| **Priečinky** | Vľavo pod menu: *+* vytvorí skutočný podpriečinok v priečinku s klipmi. Klipy doň pretiahneš myšou, alebo pravý klik → *Presunúť do priečinka* (funguje aj pre viac vybraných). *Klipy* ukazujú len klipy mimo priečinkov, hľadanie ide cez všetky. Pravý klik na priečinok = premenovať, otvoriť v Prieskumníkovi, zrušiť (klipy sa vrátia späť, nič sa nemaže) |
| **Krátky klip** | Druhá skratka (nastavíš v Nastavenia → Skratky) uloží len posledných 10 až 30 s |
| **Náhľad** | Prejdi myšou po karte klipu a video sa pretáča podľa polohy myši |
| **Import** | Pretiahni videá z Prieskumníka do appky (alebo na priečinok vľavo) a skopírujú sa do knižnice |
| **Prehrávač** | Záložka *Prehrávač*: pretiahni do nej hocijaké video (MP4, MOV, MKV, WebM) alebo celý priečinok, prípadne *Otvoriť video…* / *Pridať priečinok…*. Nič sa nekopíruje ani nepresúva, appka si pamätá len odkaz. Video sa prehrá so všetkými zvukovými stopami a dá sa aj strihať (výsledok ide do knižnice, originál ostane). Jedno video stačí pustiť aj na tlačidlo *Prehrávač* vľavo |
| **Upratovanie** | Nastavenia → Klipy: keď klipy zaberú viac ako 20 až 200 GB, najstaršie idú do Koša. Obľúbené a klipy v priečinkoch sa nikdy nemažú |
| **Hľadanie** | `Ctrl+F`. Hľadá v názve, hre, type aj dátume a nevadí mu diakritika. Výrazy sa dajú kombinovať: `dnes`, `včera`, `pondelok`, `16.10.`, `>30s`, `<2m`, `hra:valorant`, `typ:nahrávka`, `typ:strih`, `obľúbené` |
| **Zdieľanie** | Pravý klik → *Zmenšiť* (20 MB, 10 MB, Nitro Basic 50 MB alebo vlastná veľkosť). Rozlíšenie a fps sa vyberú samy podľa dĺžky klipu a výsledok sa skopíruje do schránky, v Discorde stačí `Ctrl+V`. Klip môžeš z knižnice aj rovno pretiahnuť myšou do Discordu |
| **Plná kvalita náhľadu** | Predvolene editor hrá pôvodný súbor, takže sa otvorí hneď. Advanced editor si na pozadí vyrobí malú 720p kópiu, ktorú ukazuje len počas ťahania po osi, po zastavení je hneď späť plná kvalita. Keď pod náhľadom vypneš *Plná kvalita*, prepne sa na kópiu aj prehrávanie (šetrí slabší PC). Jednoduchý editor robí kópiu len vtedy |
| **Editor** | Vľavo náhľad, vpravo panel s kartami *Text*, *Úsek* a *Zvuk*, dole časová os s filmovým pásom a priebehom zvuku. Najrýchlejší strih: posuň prehrávanie a stlač `Q` (odstrihne začiatok) alebo `W` (odstrihne koniec). `S` rozdelí úsek, okraje úseku orežeš ťahaním, úseky preusporiadaš ťahaním, *Pridať klip* pridá ďalší klip na koniec. Okraje sa prichytávajú (magnet, `N`). Všetky skratky ukáže ikonka klávesnice alebo `?` |
| **Úsek** | Klik na úsek otvorí kartu *Úsek*: rýchlosť (0,25× až 2×), roztmievanie a stmievanie, orezanie po miesto prehrávania, duplikovanie a návrat k celému klipu |
| **Na výšku** | Hore v editore prepni formát na *9:16* (TikTok, Shorts, Reels), *1:1* alebo *4:5*. Video v náhľade ťaháš do strán a vyberáš, čo bude vidieť. Každý úsek môže mať výrez inde: rozdeľ klip (`S`) a posuň výrez za akciou. V karte *Úsek* je aj mapka výrezu a tlačidlá Vľavo / Stred / Vpravo |
| **Text a šípky** | Klik na *Text* alebo na rýchly štýl (Klasický, Meme, Titulok, Neón, Žltý) pridá text na 4 sekundy. Šípku ťaháš vo videu. Text sa pri ťahaní prichytí na stred, poloha Hore / Stred / Dole jedným klikom, animácie objavenia (Fade, Pop, Zdola) aj zmiznutia |
| **Uloženie** | Hore vpravo vyberieš veľkosť (pôvodná, 20 / 10 / 50 MB) a *Uložiť* (`Ctrl+S`). Po uložení môžeš klip rovno skopírovať do Discordu. Keď editor zavrieš s neuloženými úpravami, spýta sa, či ich chceš zahodiť |
| **Hry** | LookAtThis sám nájde nainštalované hry (Steam, Epic, GOG, Ubisoft, Xbox, Riot, Minecraft) aj s ikonkami. Stopa Hra ich potom spozná aj v okne. Hra, ktorú launcher nepozná, dostane ikonku zo svojho .exe, keď ju appka prvýkrát uvidí spustenú |
| **Viac hier v zázname** | Keď sa počas klipu alebo nahrávky vystriedajú hry, pri hre na karte je *+1*, *+2*… Klik ukáže zoznam hier s časom a klik na hru pustí záznam od miesta, kde sa začala |
| **Keyframy (advanced editor)** | Tlačidlo *Keyframe* pri prehrávaní (`A`): prvý klik zapne animáciu, potom stačí posunúť hlavu a zmeniť obraz, keyframe pribudne sám. `[` a `]` skáču medzi keyframami |
| **Overlay** | Po uložení klipu sa v rohu otvorí oko, ktoré sa pozrie na tvoj klip, alebo vybehne klapka (nad hrou v okne alebo v borderless režime, nie v exkluzívnom fullscreene). Animáciu, roh a zvuk vyberieš v Nastaveniach. Kým je overlay zapnutý, notifikácia Windowsu o uložení nechodí (len pri chybe). |
| **Slabší PC** | *Úsporný režim* (Nastavenia → Video) zníži fps na 30, rozlíšenie na max. 1080p (bez HW enkodéra 720p) a odľahčí enkodér. Na *Automaticky* sa zapne sám, keď má PC 4 jadrá a menej, menej ako 8 GB RAM alebo žiadny HW enkodér |
| **Na pozadí** | Krížik okno len skryje. Appka beží v lište vedľa hodín a s Windowsom sa spúšťa skrytá |

Klip má názov podľa hry, napríklad `VALORANT 2026-10-16 20-15-01.mp4`. Ukladá sa do `Videá\LookAtThis` (zmeníš v Nastaveniach).

## Zvukové stopy v klipe

1. **Mix (všetko)**: všetky zapnuté zvuky dokopy (systém, hlasový chat, mikrofón), aby si v bežnom prehrávači a na Discorde počul všetko. Dá sa vypnúť.
2. **Systém**: všetko, čo počuješ, **okrem hlasového chatu** (ten má vlastnú stopu, takže v strihu nie je dvakrát). Vypneš to v *Zvuk → Systém → Bez Discordu*, potom je to obyčajný loopback zariadenia, na ktorom počúvaš.
3. **Hra**: len zvuk hry. Automaticky sa chytí appka v popredí na celú obrazovku alebo borderless.
4. **Discord**: len hlasový chat (appku vieš zmeniť, napr. na TeamSpeak)

5. **Mikrofón**

Hra, chat aj Systém sa nahrávajú **naplno**, aj keď ich pri hraní stíšiš v mixéri hlasitosti Windowsu alebo cez ChatMix (*Zvuk → Nahrávať naplno*). V stope Systém sa zosilní všetko naraz podľa najhlasnejšej appky, ktorú práve počuť, takže pomery medzi appkami ostanú. Keď mixér stíši aj samotný `fxaudio.exe`, vyrovná sa aj to. Úplne stlmenú appku nahrať nejde.

V DaVinci Resolve aj Premiere sa každá stopa naimportuje zvlášť a s názvom.

**Keď mikrofón mešká za obrazom** (napríklad cez VST pluginy): v *Zvuk → Mikrofón → Zistiť tlieskaním* appka zahrá 8 úderov, pri posledných 4 tleskneš. Tiky sa nahrajú do stopy Systém, tlesknutia do mikrofónu a z rozdielu sa nastaví oneskorenie (dá sa doladiť tlačidlami − / + pri každej stope). V editore má každá stopa v karte *Zvuk* tlačidlo ⇆ na posun konkrétneho klipu.

## Prečo sa zvuk nerozbije

- **Zariadenia sa hľadajú podľa ID, nie podľa poradia.** Keď ID zmizne (napríklad po aktualizácii ovládača alebo virtuálneho mixéra), LookAtThis nájde zariadenie podľa mena, nové ID si uloží a ukáže ti o tom upozornenie. Keď nenájde ani meno, použije predvolené zariadenie a dá ti vedieť.
- **Hra a hlasový chat sa chytajú priamo z procesu** (Windows process loopback). Je im jedno, na ktorý výstup ich pošleš. Stopa Systém bez chatu funguje rovnako, len naopak: berie všetky appky okrem chatu.
- **Virtuálne mixéry** (SteelSeries Sonar, Voicemeeter a pod.) posielajú zvuk appiek ďalej vlastným procesom. Ak je pri nich zvuk v stope Systém dvakrát, vypni *Bez Discordu* a vyber v stope Systém skutočné slúchadlá.
- Keď zariadenie alebo appka zmizne, do stopy sa píše ticho. Zvuk sa tak nikdy nerozíde s obrazom a nahrávanie nespadne.

## Ako to funguje vo vnútri

- `native/fxaudio.exe`: malý pomocník v C (zdroják je `native/fxaudio.c`) zachytáva zvuk cez WASAPI. Každá stopa je jeden proces a zvuk posiela cez pomenovanú rúru do ffmpeg.
- Obraz snímaš cez **ddagrab** (Desktop Duplication priamo na GPU) a kóduje sa cez **NVENC**. Keď NVENC nie je, appka skúsi AMD AMF, potom Intel QuickSync a nakoniec procesor (x264). Na NVIDII v natívnom rozlíšení obraz vôbec neopustí grafiku.
- ffmpeg píše 2-sekundové segmenty do `%TEMP%\LookAtThis-buffer`. Staré segmenty sa mažú, klip vznikne spojením posledných segmentov bez prekódovania, takže sa uloží za zlomok sekundy.
- AV1 sa do MPEG-TS zapísať nedá, jeho segmenty sú preto MP4 po malých kúskoch (fragmenty) a skladajú sa rovnako bez prekódovania. Uložený klip v AV1 sa potom na pozadí prevedie na H.264 alebo HEVC (*Nastavenia → Video → Po uložení previesť*). Originál sa nahradí, až keď je nové video celé a sedí mu dĺžka aj počet stôp.
- Exporty a klipy sa píšu do súboru `….lat-part.mp4` a na konečné meno sa premenujú, až keď sú celé. Nedokončené zvyšky po páde appka uprace sama.
- Počas nahrávania appka stráži voľné miesto. Keď by sa nahrávka na disk už nezmestila, zastaví ju a uloží.
- Nastavenia a zoznam klipov majú zálohu (`.bak`), ktorá sa použije, keď sa súbor poškodí.
- Ak sa ffmpeg nerozbehne, appka sama skúsi ľahší režim (cez systémovú pamäť, potom x264).
- Editory čítajú zvukové stopy zvlášť (krátke kopírovanie bez prekódovania, cudzie kodeky ako Opus či AC-3 sa prevedú na AAC). Priebeh zvuku na osi sa dopočíta na pozadí.
- Na pozadí sa šetrí: zoznam enkodérov sa zisťuje raz za 30 dní, skryté okno sa po minúte úplne zavrie (pri spustení s Windowsom sa ani neotvorí) a overlay okno existuje len pár sekúnd po uložení.

Pomocníka skompiluješ znova takto (stačí raz, `fxaudio.exe` už je v priečinku):
```
pip install ziglang
python -m ziglang cc -target x86_64-windows-gnu -O2 -s -o native/fxaudio.exe native/fxaudio.c -lole32 -lshell32 -luser32
```

Testy: `npm test` (skladanie klipov a exporty skúša naozajstným ffmpeg, OBS ani hru nepotrebuje).

## Keď niečo nejde

**Nastavenia → O appke → Otvoriť log.** V logu je celý príkaz pre ffmpeg aj dôvod, prečo spadol.

Požiadavky: Windows 10 2004 a novší alebo Windows 11 (kvôli zvuku z jednotlivých appiek) a Node.js LTS.

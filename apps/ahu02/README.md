# AHU-02 Erkek Soyunma Odası BMS

Systemair FL NG 20x30 klima santralini (AHU_2 Soyunma Odası, plakalı ısı geri kazanımlı) Modbus TCP ile izleyen ve kontrol eden web arayüzü.
Altyapı AHU-01 Kafeterya ve radyant BMS ile aynıdır (`src/plc.js` ortak, aynı ayar dosyası yapısı ve tasarım); ileride tek SCADA altında birleştirilebilir.

## Çalıştırma
- `baslat.bat` çift tıklayın, tarayıcıda **http://localhost:8082** açın.
- Port 8082'dir; AHU-01 (8081) ile aynı bilgisayarda birlikte çalışabilir. Değiştirmek için `config/settings.json` → `web.port`.
- Kurulum gerekmez: `runtime\node.exe` ve `node_modules` klasörde hazırdır. 3D kütüphanesi (Three.js) `public/vendor` içindedir, internet gerekmez.
- Ağdaki başka bilgisayarlardan açmak için `config/settings.json` → `web.host` değerini `"0.0.0.0"` yapın.

## Sayfalar
- **Ana sayfa:** 3D santral (fareyle döndür / tekerlekle yakınlaştır / sağ tuşla kaydır), canlı hava akışı, değerler, kontrol, olaylar.
  - Plakalı eşanjör iki katı birden kaplar; taze hava plakalardan veya arka taraftaki 200 mm bypass kanalından geçer.
    Bypass damperi kanatları ve hava paylaşımı IR10 (Exchanger) sinyalinden çizilir.
  - Taze hava (OA) ve egzoz damperlerinin PLC'de geri bildirimi yok; 3D'de santral çalışırken açık, dururken kapalı gösterilir.
- **Geçmiş** (`gecmis.html`): son 6 / 24 / 72 saat; dakikada bir kayıt, 72 saat saklanır (`data/history.json`). CSV indirme.

## Ayar dosyaları (`config/`) — kaydedince yeniden başlatmaya gerek yok
- `settings.json` — PLC IP **10.90.38.107**, port 502, **unit ID 1** (listede Device Address 1, TCP/IP Enabled: Yes). `control: false` yapılırsa sadece izleme.
- `registers.json` — Modbus adresleri (Regin EXOL cross reference listesi AHU_02_1, 2026-12-03 15:33, 0 tabanlı).
  - EXOL'deki "Scale 10" burada `"scale": 0.1` olarak yazılır (sıcaklıklar, set, fan basıncı, fan hız %).
  - Fan motor sıcaklıkları (IR14, IR18) listede scale 1 olsa da AHU-01'deki gibi `0.1` ile okunur.
  - Start/Stop: **coil 0** (CmdSelBMS_Input1). Coil 2 (RemoteForceStart) sadece okunur, "Durum" grubunda görünür.
  - Alarm Reset (üst bar): coil 1'e 1 yazar, `reset.pulseMs` (1000 ms) sonra 0 yazar.
  - Filtre alarmları: **Fil1 = taze G4, Fil2 = taze F7, Fil3 = dönüş G4, Fil4 = dönüş F7**
    (DI0 Fil1_Alm_State ve DI18 Fil1_Alm ikisi de taze G4; DI13 Fil2, DI19 Fil3, DI20 Fil4). 3D'de sadece kirli olan filtre kahverengileşir.
  - `heatValve` (IR11 HeatingValve) **ön ısıtıcıyı** sürer. Son ısıtıcı vanası listede yok:
    register eklendiğinde `reheatValve` satırına `{ "type": "input", "address": NN, "dataType": "int16" }` yazmanız yeterli; değerler, geçmiş ve 3D son ısıtıcı otomatik çalışır.
  - Adresler kayıksa `settings.json` → `addressOffset: -1` deneyin.
- `ahu.json` — ekran isimleri, birimler, set sınırları, santral bilgileri (seçim çıktısından).
  - `exchanger.meaning`: `"recovery"` (varsayılan) = IR10 % ısı geri kazanım, bypass damperi = 100 − IR10.
    Sahada IR10'un bypass açıklığı olduğu görülürse `"bypass"` yapın ve `derived.bypassPos` satırını silin.

## Alarmlar (DI0–59)
- **Arıza** (kırmızı, santral ALARM): genel / A sınıfı, donma, acil stop, faz, yangın, harici, damper konum alarmları,
  fan motor koruma, fan arızası, hava akışı, faz hatası, güç modülü / motor aşırı sıcak, fan haberleşme hatası.
- **Uyarı** (sarı, santrali ALARM'a almaz): filtre kirli, manuel modlar (fanlar, eşanjör, ısıtma/soğutma vanaları), zorla çalıştırma, EC fan uyarıları (War…).
- Aynı alarmın iki değişkeni (EmrSw/EmrAlm, PhsAlm/Phs, Fire/Fire_Alarm, Frost_Alm/FrostAlm, Fil1_Alm/Fil1_Alm_State) ayrı satır ve ayrı olay olarak gösterilir.
- "Damper ve manuel mod", "Üfleme fanı alarmları", "Dönüş fanı alarmları" grupları kapalı başlar; kapalıyken sadece aktif olanlar görünür, başlığa tıklayınca açılır.
- 3D etiketleri parçadaki durumu başlıkta yazar (ör. "Üfleme fanı · MOTOR KORUMA", "Ön ısıtıcı · MANUEL", "Dış hava · DAMPER ALARMI");
  arızalı fanın motoru ve alarmlı damper kanatları kırmızı yanıp söner.
- Bir alarmın sınıfını değiştirmek için `ahu.json` içinde ilgili satıra `"warn": true` ekleyin / kaldırın; `tag` 3D başlığındaki kısa yazıdır.
- Geçmiş sayfasında temel alarmlar her zaman, diğerleri seçili aralıkta en az bir kez aktif olduysa satır olarak görünür.

## Haberleşme notları (`src/plc.js`)
- Yakın adresler tek istekte okunur. Listede olmayan ara adresler (holding 7–8, input 20) PLC tarafından reddedilirse
  blok otomatik olarak bölünür; sadece gerçekten okunamayan nokta boş kalır ve üstte uyarı olarak gösterilir.
- Bu dosya AHU-01 ve radyant BMS'teki `src/plc.js` ile geriye uyumludur; aynı iyileştirme için oralara da kopyalanabilir.

## PLC olmadan test
`node tools/sim-plc.js` (veya VS Code → "PLC simülatörü") sahte bir AHU-02 PLC'si açar (127.0.0.1:5020, unit 1).
`settings.json` içinde `plc.host` → `"127.0.0.1"`, `plc.port` → `5020` yapıp deneyin; testten sonra geri alın.
- `--alarms` arada bir donma / filtre alarmı ve fan uyarısı üretir. `--alarm-now` hemen 60 sn donma alarmı, dönüş F7 filtre alarmı, taze hava damper alarmı,
  üfleme fanı motor sıcak uyarısı ve manuel modlar verir (hepsi reset ile temizlenir).
- `--oa 18` dış havayı sabitler (set 18 °C ile bypass damperi açılır), `--strict` listede olmayan adresleri reddeder.

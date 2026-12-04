# AHU-01 Kafeterya BMS

Systemair FL NG 30x30 klima santralini (AHU_1 Kafeterya) Modbus TCP ile izleyen ve kontrol eden web arayüzü.
Altyapı radyant BMS ile aynıdır (`src/plc.js` ortak, aynı ayar dosyası yapısı ve tasarım); ileride tek SCADA altında birleştirilebilir.

## Çalıştırma
- `baslat.bat` çift tıklayın, tarayıcıda **http://localhost:8081** açın.
- Kurulum gerekmez: `runtime\node.exe` ve `node_modules` klasörde hazırdır. 3D kütüphanesi (Three.js) `public/vendor` içindedir, internet gerekmez.
- Ağdaki başka bilgisayarlardan açmak için `config/settings.json` → `web.host` değerini `"0.0.0.0"` yapın.

## Sayfalar
- **Ana sayfa:** 3D santral (fareyle döndür / tekerlekle yakınlaştır / sağ tuşla kaydır), canlı hava akışı, değerler, kontrol, olaylar.
- **Geçmiş** (`gecmis.html`): son 6 / 24 / 72 saat; dakikada bir kayıt, 72 saat saklanır (`data/history.json`). CSV indirme.

## Ayar dosyaları (`config/`) — kaydedince yeniden başlatmaya gerek yok
- `settings.json` — PLC IP (10.90.38.104), port 502, unit ID 5, `control: false` yapılırsa sadece izleme.
- `registers.json` — Modbus adresleri (Regin EXOL cross reference listesi, 0 tabanlı).
  - EXOL'deki "Scale 10" burada `"scale": 0.1` olarak yazılır. Sıcaklıklar listede scale 1 olduğu için tam derece gelir; PLC'de 10 yapılırsa ilgili satıra `"scale": 0.1` ekleyin.
  - Adresler kayıksa `settings.json` → `addressOffset: -1` deneyin.
- `ahu.json` — ekran isimleri, birimler, set sınırları, santral bilgileri.
  - `mixDamper.meaning`: `"recirc"` = IR20 (MixDmpInv) % karışım (dönüş) damperi açıklığı (varsayılan), `"fresh"` = taze hava damperi açıklığı. 3D'deki damper kanatları ve taze/dönüş hava oranı buna göre çizilir.
  - Alarm Reset (üst bar, radyant BMS ile aynı yerde): coil 1'e 1 yazar, `reset.pulseMs` (1000 ms) sonra 0 yazar.

## PLC olmadan test
`node tools/sim-plc.js` (veya VS Code → "PLC simülatörü") sahte bir AHU PLC'si açar (127.0.0.1:5020, unit 5).
`settings.json` içinde `plc.host` → `"127.0.0.1"`, `plc.port` → `5020` yapıp deneyin; testten sonra geri alın.
`--alarms` arada bir alarm / filtre alarmı üretir, `--alarm-now` hemen 60 sn donma alarmı + F7 filtre alarmı verir (reset ile temizlenir).

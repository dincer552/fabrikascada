# Fabrika SCADA - Tek EXE, Tek Giris

Bu repoda 3 SCADA uygulamasi tek bir baslik altinda toplanmistir:
- AHU-01 Kafeterya klima santrali
- AHU-02 Erkek Soyunma Odasi klima santrali
- Radyant Isatici

## Calistirma (tek exe)

Node.js kurulumuna ihtiyac yok. `runtime\node.exe` paketlenmis tek calistiricidir.

Cift tikla:
```
FabrikaSCADA.bat
```

Veya komut icinden:
```
runtime\node.exe launcher\server.js
```

Ana ekran: http://localhost:8080/
Uygulamalar:
- AHU-01 : http://localhost:8081/
- AHU-02 : http://localhost:8082/
- Radyant: http://localhost:8083/

## Klasor yapisi

```
fabrikasacada/
├── FabrikaSCADA.bat        # tek tiklatilabilir baslatici
├── runtime/
│   └── node.exe            # tek calistirici (butun SCADA'yi calistirir)
├── launcher/
│   ├── server.js           # merkezi baslatici + guncelleme endpoint'i
│   ├── public/             # ana ekran (index.html, style.css, app.js)
│   ├── VERSION             # yerel surum
│   └── package.json
├── apps/
│   ├── ahu01/              # AHU-01 SCADA (server.js, config/, public/, data/)
│   ├── ahu02/              # AHU-02 SCADA
│   └── radyant/            # Radyant SCADA
```

## Otomatik guncelleme

Ana ekrandaki **GUNCELLE** butonu `https://github.com/dincer552/fabrikascada` deposundaki en son GitHub Release'i kontrol eder.

1. Yeni bir surum varsa, release'deki `.zip` asseti indirilir.
2. Mevcut dosyalar uzerine yazilir ve uygulama yeniden baslatilir.
3. Guncelleme calismasi icin deposunda en az bir **Release** olusturulmamis olmalı ve o release'de bir `.zip` dosyasi asseti olmalıdır.

Not: PLC'ye asla yazilmaz, sadece okunur (readonly izleme).

## GitHub'a yuklemek / guncelle almak

```bash
git init
git add .
git commit -m "ilk fabrika scada tek exe surumu"
git remote add origin https://github.com/dincer552/fabrikascada.git
git branch -M main
git push -u origin main
```

Sonra GitHub uzerinden bir **Release** olusturun ve derlenen klasoru `.zip` olarak ekleyin. Uygulama icindeki "GUNCELLE" butonu o release'i otomatik olarak alacaktir.

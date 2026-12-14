# Accessly

Telegram kanal və qruplarına **pullu abunəlik** satmaq üçün bot (Telegraf + SQLite).

## Nə edir

- **Qoşulma istəkləri:** istifadəçi kanala qoşulma istəyi göndərən kimi bot ona media, mətn və düymələr olan bir təklif göndərir:
  - 🎁 **Pulsuz:** N dost dəvət et və qoşul (say və müddət ayarlanır; dəvət sayı tamamlananda admin də xəbər alır)
  - ⭐ **Telegram Stars** (XTR) ilə ödəniş
  - 💎 **Crypto Bot** (Crypto Pay: USDT, TON, BTC və s.) ilə ödəniş
- **«Kanala baxın» düyməsi:** təklifin altında, ödəniş düymələrinin üstündə görünür. İstifadəçi onu basanda kanalın içindən şəkil və ya video (və istəsəniz mətn) görür. "⬅️ Geri" düyməsi ilə təklifə qayıdıb ödəniş edə bilir. Admin hər kanal üçün bu düyməni açıb-bağlayır, media qoyur və düymənin rəngini seçir: yaşıl (default), mavi, qırmızı və ya standart. Rəngli düymələr Telegram-ın yeni versiyalarında görünür.
- **«Əsas kanal» düyməsi:** təklifin ən sonunda, ödəniş düymələrinin altında görünür və adminin yazdığı linki açır (məsələn, pulsuz əsas kanalı). Admin onu açıb-bağlayır, linki (`https://t.me/...` və ya `@username`) yazır və rəngini seçir.
- Kanal qoşulan kimi adminə kanalın **«qoşulma sorğusu» tipli linki** və "Paylaş" düyməsi göndərilir.
- Ödənişdən və ya dəvət sayı tamamlandıqdan sonra istək **avtomatik təsdiqlənir**. İstək yoxdursa, istifadəçiyə **yalnız onun üçün birdəfəlik link** verilir (24 saat etibarlı). Link başqası tərəfindən istifadə olunsa, həmin şəxs kanaldan çıxarılır və əsl istifadəçiyə yeni link göndərilir.
- **Müddətli abunəlik:**
  - Bitməsinə 1 gün qalmış "Yenilə" düyməsi ilə xatırlatma göndərilir. Neçə gün qalmış xatırladılacağı owner ayarlarında dəyişdirilir.
  - Müddət bitəndə istifadəçi dərhal çıxarılmır. Ona "X tarixinə qədər yeniləyin, yoxsa kanaldan çıxarılacaqsınız" mesajı gedir. Bu möhlət default 24 saatdır və owner onu dəyişə bilər; 0 dəyəri dərhal çıxarmaq deməkdir.
  - Möhlət müddətində yeniləyən kanalda qalır. Yeni müddət köhnə bitmə tarixindən sayılır, yəni möhlət pulsuz verilmir.
  - Yeniləməyən istifadəçi möhlət bitəndə kanaldan çıxarılır və ona yenidən "Yenilə" düyməsi göndərilir.
- **Çox adminli sistem:**
  - Owner (super admin) bot almış adamları admin edir.
  - Adminlər öz kanallarını qoşur və planlarını, qiymətlərini, mətnlərini özləri idarə edir.
  - Bütün pul ownerdə toplanır. Admin öz qazancını (owner komissiyası çıxılmaqla) balansında görür.
  - Admin **TON** ilə çıxarış istəyir. Owner pulu əllə göndərir və istəyi botda "Ödənildi" kimi təsdiqləyir.
- **Dəvət olunmamış istifadəçi:** botu açan və ya yazan hər kəsə botu almaq təklif olunur. Orada "Owner ilə əlaqə" və "Müraciət göndər" düymələri var. Müraciət ownerə gəlir və bir düymə ilə həmin adamı admin etmək olur.
- **32 dil:** bütün rəsmi Telegram interfeys dilləri, üstəlik az və hi. İstifadəçi ilk dəfə yazanda dil Telegram interfeysinə görə seçilir. O dil aktiv deyilsə, default dil götürülür. Owner dilləri açıb-bağlaya və default dili dəyişə bilər.
- **Rola görə menyu komandaları:** komandaların adı ingiliscədir, açıqlamaları isə istifadəçinin dilindədir. Owner, admin və abunəçi hər biri yalnız öz komandalarını görür.
- **Bildirişlər** (🔔 düyməsi və ya `/notifications`, hər biri ayrıca açılıb-bağlanır):
  - Admin öz kanalları üzrə xəbər alır: qoşulma sorğusu, yeni üzv, satış, dəvətlə pulsuz giriş, abunəsi bitən və kanaldan çıxarılan üzv, kanalı özü tərk edən üzv (bu sonuncu default olaraq bağlıdır). Kimsə botun linki olmadan, başqa linklə qoşulsa, bu xəbərdarlıqla gəlir.
  - Owner bunlardan əlavə bütün platforma üzrə xəbər alır: yeni bot istifadəçisi (haradan gəldiyi ilə), yeni qoşulan kanal, bütün satışlar, botun hüququnu itirdiyi kanallar, istəsə bütün kanallardakı qoşulma sorğuları.
- **Reklam** (📣 düyməsi və ya `/ads`):
  - Reklam şəkil, video, GIF və ya mətndən, altında isə URL düymələrindən ibarət olur. Göndərilməzdən əvvəl müəllif onun önizləməsini görür.
  - Owner reklamı pulsuzdur və botun bütün istifadəçilərinə gedir.
  - Admin reklamı pulludur, qiymət hər 1000 alıcı üçün ayarlanır. İstifadəçi artdıqca "hamıya göndər" qiyməti də artır. Admin istəsə öz büdcəsini yazır və büdcəyə uyğun sayda adama göndərilir.
  - Pul əvvəlcə reklam balansından, çatmasa satış balansından çıxılır. Reklam balansı ⭐ Stars və ya 💎 Crypto Bot ilə artırılır, çıxarıla bilməz. Çatdırıla bilməyən hissənin pulu geri qaytarılır.
  - Admin reklamları default olaraq ownerin təsdiqindən keçir. Rədd edilsə, pul geri qaytarılır.
  - **Spama qarşı:** bir istifadəçi N saatda ən çox bir reklam alır. Hər müəllif reklamlar arasında gözləməlidir və eyni anda yalnız bir reklamı ola bilər. Reklamlar növbə ilə, saniyədə ~25 mesaj sürəti ilə göndərilir. Botu bloklayanlar avtomatik çıxarılır.
  - **İstifadəçi reklamı söndürə bilər:** hər reklamın altında "🔕 Reklamı söndür" düyməsi var, əsas menyuda da açıb-bağlama düyməsi var. Reklamı söndürənlərə heç bir reklam getmir və onlar qiymət hesablamasına daxil edilmir.
  - Owner bütün parametrləri ayarlayır: qiymət, istifadəçi başına limit, fasilələr, minimum büdcə, minimum balans artırma, moderasiya, reklamı açıb-bağlama.
- **Sistem vəziyyəti** (owner: 📊 Statistika → 🖥 Sistem və ya `/system`):
  - Bot: versiya (commit), iş müddəti, emal olunan yeniləmələr və orta cavab vaxtı.
  - Server: yaddaş, CPU yükü, boş disk.
  - Baza: ölçüsü, cədvəllərdəki sətir sayı, ehtiyat nüsxələr. Bir düymə ilə bazanın bütövlüyü yoxlanılır.
  - Əlaqələr: Telegram API və Crypto Pay cavab vaxtı.
  - Digər: fon işlərinin son nəticəsi, növbələr, işə düşəndən bəri baş verən xətalar və sonuncu xəta.
- **Statistika, yayım (broadcast), CSV export, əllə giriş vermə, texniki iş rejimi** və s.

## Quraşdırma

Node.js **22.13+** lazımdır (daxili `node:sqlite` istifadə olunur, native modul yoxdur).

```bash
npm install
cp .env.example .env    # BOT_TOKEN və OWNER_ID yazın
npm start
```

Baza `data/accessly.db` faylında avtomatik yaradılır.

> 🖥 Serverə quraşdırma və yeniləmə: **[DEPLOY.md](DEPLOY.md)** (`deploy/install.sh`, `deploy/update.sh`)

## İlk addımlar

1. Owner kimi bota `/start` yazın və 👑 Owner paneli açılacaq.
2. **⚙️ Settings → 💎 Crypto Bot → API token:** token @CryptoBot → Crypto Pay → Create App bölməsindən alınır. Test üçün @CryptoTestnetBot və "Testnet" rejimi var.
3. **➕ Add channel:** botu kanala admin edin. "Invite users via link" hüququ mütləqdir. "Ban users" hüququ müddəti bitənləri çıxarmaq üçün lazımdır. Bot hər şeyi yoxlayıb sizə yazacaq.
4. Kanal ayarlarında **💳 Plans** bölməsinə plan əlavə edin (müddət + ⭐ və/və ya $ qiymət). **🖼 Media** və **✏️ Text** bölmələrini də doldurun.
5. **🔗 Links** bölməsindəki qoşulma linkini paylaşın.

## Komandalar

| Owner | Admin | Abunəçi |
|---|---|---|
| /panel /stats /admins /channels /withdrawals /users /settings /broadcast | /panel /channels /addchannel /stats /balance /withdraw /broadcast | /subscriptions /invite |

Hamı üçün: /start /language /help /cancel

## Ayarlar (Owner → ⚙️ Settings)

| Ayar | Default | Açıqlama |
|---|---|---|
| Commission | 10% | Adminlərin satışından platformanın payı (hər admin üçün ayrıca dəyişmək olar) |
| Star rate | $0.013 | 1 ⭐-un USD dəyəri (balanslar USD ilə hesablanır) |
| Min. payout | $10 | Minimum çıxarış məbləği |
| Hold | 0 gün | Qazancın neçə gündən sonra çıxarıla biləcəyi (Telegram Stars-ı 21 gün saxlayır) |
| Reminders | 3,1 | Müddət bitməzdən neçə gün əvvəl xatırlatma göndərilsin |
| Sales text | built-in | Dəvət olunmamış istifadəçilərin gördüyü mətn (hər dil üçün ayrıca) |

## Struktur

```
src/
  index.js            başlanğıc nöqtəsi (launch, komandalar, scheduler)
  bot.js              Telegraf instance + handler-lərin sırası
  db.js settings.js i18n.js ui.js utils.js
  services/           biznes məntiqi (channels, subs, payments, cryptopay, finance, referrals, access, offer, scheduler, ...)
  handlers/           owner (o:*), admin (a:*), channel (c:*), join (j:*), user (u:*), broadcast (b:*), events, states
locales/              32 dil faylı (en.json əsasdır)
scripts/
  check-locales.js    bütün dillərdə açarları, {placeholder}-ları və HTML teqlərini yoxlayır
  e2e.js              saxta Telegram API ilə tam ssenari testi
```

## Yoxlama

```bash
npm run check   # dil faylları
npm test        # e2e ssenari (şəbəkə istifadə etmir)
```

## Qeydlər

- Bot long polling ilə işləyir. Eyni token ilə yalnız bir nüsxə işləməlidir.
- Telegram Stars botun Stars balansına gəlir və owner onu @BotFather / Fragment vasitəsilə çıxarır.
- Crypto ödənişlərinin statusu hər 20 saniyədən bir yoxlanılır. İstifadəçi "Ödənişi yoxla" düyməsi ilə dərhal da yoxlaya bilər.

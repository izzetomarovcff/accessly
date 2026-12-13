# Serverə quraşdırma və yeniləmə

Bu təlimat Linux server (Ubuntu 22.04/24.04, Debian 12 və ya RHEL/Fedora) üçündür. Bot **systemd** servisi kimi işləyir. Server yenidən başlayanda və ya bot çökəndə özü avtomatik qalxır.

## Nə lazımdır

| Tələb | Qeyd |
|---|---|
| Linux server, `sudo` hüququ | 512 MB RAM kifayətdir |
| İnternet çıxışı | `api.telegram.org` və `pay.crypt.bot` ünvanlarına. Açıq port və domen **lazım deyil**, bot long polling ilə işləyir |
| `git` | Yoxdursa, `install.sh` özü quraşdırır |
| Node.js **22.13+** | Yoxdursa və ya köhnədirsə, `install.sh` Node 24 LTS quraşdırır |
| Bot tokeni və owner ID | `.env` faylına yazılır. Bu fayl git-ə düşmür |

> ⚠️ **Eyni token ilə yalnız bir bot işləyə bilər.** Serverdə işə salmazdan əvvəl öz kompüterinizdə işləyən botu dayandırın. Əks halda Telegram `409 Conflict` xətası verəcək.

## 1. İlk quraşdırma

```bash
# serverdə, adi istifadəçi ilə (root olmadan)
git clone https://github.com/izzetomarovcff/accessly.git
cd accessly
bash deploy/install.sh
```

Skript bunları edir:

1. `git`, `curl` və Node.js-i yoxlayır, çatışmayanları quraşdırır.
2. `npm ci` ilə asılılıqları quraşdırır.
3. `.env` faylı yoxdursa, **BOT_TOKEN** və **OWNER_ID** soruşub faylı yaradır (`chmod 600`).
4. Tokeni Telegram-da yoxlayır.
5. `/etc/systemd/system/accessly.service` servisini yaradır, aktiv edir və botu işə salır.
6. Botun həqiqətən qalxdığını loglarda yoxlayır.

Repo private-dirsə, `git clone` zamanı GitHub login və **Personal Access Token** soruşulacaq. Alternativ olaraq serverə SSH deploy key əlavə edə bilərsiniz.

Sualsız quraşdırma (məsələn, skript içində):

```bash
BOT_TOKEN=123456:ABC... OWNER_ID=9026336424 bash deploy/install.sh
```

## 2. Yeniləmə

Kodu GitHub-a push etdikdən sonra serverdə:

```bash
cd ~/accessly
bash deploy/update.sh
```

Skript bunları edir:

1. Serverdəki faylların əllə dəyişdirilmədiyini yoxlayır. Dəyişiklik varsa, dayanır.
2. **Bazanın ehtiyat nüsxəsini** çıxarır: `backups/accessly-YYYYMMDD-HHMMSS.db`. Son 15 nüsxə saxlanır.
3. `git pull --ff-only` edir. Yeni commit yoxdursa, heç nə etmir.
4. `package.json` dəyişibsə, `npm ci` ilə asılılıqları yeniləyir.
5. Dil fayllarını yoxlayır (`scripts/check-locales.js`).
6. Servisi yenidən başladır və botun qalxdığını loglarda yoxlayır.
7. Hər hansı addım uğursuz olarsa, **avtomatik olaraq əvvəlki versiyaya qayıdır** və botu yenidən işə salır.

Yeni commit olmasa belə botu yenidən başlatmaq üçün:

```bash
bash deploy/update.sh --force
```

## 3. Gündəlik əmrlər

```bash
sudo systemctl status accessly          # vəziyyət
sudo journalctl -u accessly -f          # canlı loglar
sudo journalctl -u accessly -n 100      # son 100 sətir
sudo systemctl restart accessly         # yenidən başlat
sudo systemctl stop accessly            # dayandır
```

## 4. Baza və ehtiyat nüsxələr

- Baza `data/accessly.db` faylındadır (SQLite). `.env`-də `DB_PATH` ilə başqa yer göstərmək olar.
- `update.sh` hər yeniləmədən əvvəl ehtiyat nüsxə çıxarır. Əl ilə nüsxə çıxarmaq üçün:
  ```bash
  node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('data/accessly.db').exec(\"VACUUM INTO 'backups/manual.db'\")"
  ```
- Nüsxədən bərpa:
  ```bash
  sudo systemctl stop accessly
  cp backups/accessly-YYYYMMDD-HHMMSS.db data/accessly.db
  rm -f data/accessly.db-wal data/accessly.db-shm
  sudo systemctl start accessly
  ```
- `backups/` qovluğunu vaxtaşırı başqa yerə (öz kompüterinizə və ya bulud yaddaşına) köçürmək tövsiyə olunur.

## 5. Tokeni və ya owner-i dəyişmək

```bash
nano .env                       # BOT_TOKEN / OWNER_ID dəyişin
sudo systemctl restart accessly
```

## 6. Problemlər

| Simptom | Səbəb / həll |
|---|---|
| Loglarda `409: Conflict` | Eyni token ilə başqa yerdə də bot işləyir. Digərini dayandırın |
| `401: Unauthorized` | Token səhvdir və ya @BotFather-da yenilənib. `.env`-i düzəldin |
| `Node.js 22.13+ is required` | Node-u əllə quraşdırın: https://nodejs.org və ya `nvm install 24` |
| `There are local changes` (update zamanı) | Serverdə fayl dəyişdirilib. `git stash` və ya `git checkout -- .` edib təkrarlayın |
| Bot cavab vermir, servis isə `active`-dir | `journalctl -u accessly -n 100` ilə xətaya baxın. Serverin `api.telegram.org`-a çıxışı olduğunu yoxlayın |

## 7. Silmək

```bash
sudo systemctl disable --now accessly
sudo rm /etc/systemd/system/accessly.service
sudo systemctl daemon-reload
# lazımdırsa: rm -rf ~/accessly   (baza da silinəcək!)
```

# Betrieb

[← Übersicht](../readme.md)

- [Mit Docker](#mit-docker)
- [Mit Node starten](#mit-node-starten)
- [Konten](#konten)
- [Was die Anmeldung aushält](#was-die-anmeldung-aushält)
- [Hinter einem Reverse-Proxy](#hinter-einem-reverse-proxy)
- [Einstellungen](#einstellungen)
- [Daten](#daten)

## Mit Docker

```
mkdir -p data                      # vorher anlegen, sonst gehört es root
docker compose up -d --build       # App: http://localhost:8090
docker compose logs -f             # Serverausgabe
docker compose down                # stoppen
```

Der Container öffnet einen Port, 8090. Auf dem Host lässt er sich mit `HOST_PORT`
verschieben und mit `HOST_BIND` an eine Adresse binden – in einer `.env` neben der
`docker-compose.yml` (Vorlage: `.env.example`). Die Tests laufen im selben Image:

```
docker compose --profile test run --rm test
```

## Mit Node starten

Voraussetzung ist Node 24 oder neuer.

```
npm install
npm start                          # http://localhost:8090
npm run dev                        # startet bei jeder Änderung neu
```

`PORT` verschiebt den Port.

## Konten

Konten entstehen nur auf dem Server, mit dem Kontenwerkzeug im laufenden Container.
Eine Registrierung oder eine Verwaltungsseite gibt es nicht.

```
docker exec circle users add oma                    # anlegen, erstes Passwort wird ausgegeben
docker exec circle users name oma Oma Erna          # Name, den die anderen sehen
docker exec circle users mail oma erna@example.org  # E-Mail-Adresse (ohne Adresse: entfernen)
docker exec circle users passwd oma                 # neues erstes Passwort
docker exec circle users del oma                    # löschen
docker exec circle users list
docker exec circle users help
docker exec circle users instance Familie Müller    # Name der Instanz (ohne Namen: wieder „circle“)
```

Der Name der Instanz steht statt „circle“ im Fenstertitel, groß auf der
Anmeldeseite und unter dem Symbol auf dem Startbildschirm (höchstens 40 Zeichen).
Der Server liest ihn bei jeder ausgelieferten Seite; offene Seiten zeigen ihn nach
dem Neuladen. Wer circle schon zum Startbildschirm hinzugefügt hat, muss das für den
neuen Namen meist wiederholen – das Betriebssystem merkt sich den alten.

Beim Anlegen würfelt das Werkzeug ein erstes Passwort und zeigt es einmal an. Gib es
auf einem Weg weiter, dem du traust; bei der ersten Anmeldung wählt die Person ein
eigenes – mindestens 12 Zeichen, mit Klein- und Großbuchstaben, Ziffer und
Sonderzeichen. Ein eigenes erstes Passwort geht auch: `users add oma <passwort>`.

Änderungen gelten sofort: Der laufende Server merkt sie binnen Sekunden – ein
gelöschtes Konto wird abgemeldet, seine Chats zu zweit verschwinden, ein neuer Name
erscheint bei allen. Ohne Docker heißt es `node server/users.js …` (oder
`npm run users -- …`).

Ein neues erstes Passwort (`passwd`) beendet alle Anmeldungen des Kontos. Weil der
Schlüssel am alten Passwort hing, kann das Konto danach ältere Nachrichten nicht
mehr lesen.

Die Ausgabe ist im Container deutsch (`CIRCLE_LANG` in der `docker-compose.yml`,
`en` für Englisch); ohne Docker folgt sie `LANG`.

**Falls `./data` root gehört** (Docker legt den Ordner so an, wenn er beim ersten
Start fehlt), kann der Server nichts speichern und sagt das beim Start. Einmal
`sudo chown 1000:1000 data` neben der `docker-compose.yml` behebt es.

## Was die Anmeldung aushält

- Passwörter liegen als scrypt-Hash, nie im Klartext. Jedes Passwort braucht
  mindestens 12 Zeichen, Klein- und Großbuchstaben, eine Ziffer und ein
  Sonderzeichen und darf den Anmeldenamen nicht enthalten.
- Ab dem fünften Fehlversuch muss man warten – erst 30 Sekunden, dann jedes Mal
  doppelt so lange, bis 15 Minuten. Gezählt wird je Konto und je Adresse.
- Die Anmeldung steckt in einem Keks (`HttpOnly`, `SameSite=Lax`, hinter HTTPS
  `Secure`). Sie hält 30 Tage (`CIRCLE_SESSION_DAYS`); Abmelden, Passwortwechsel
  und Löschen beenden sie sofort, auch die offene Verbindung.
- Eine strenge Content-Security-Policy lässt nur Skripte vom eigenen Server zu.

## Hinter einem Reverse-Proxy

Der Server spricht HTTP und kennt kein TLS – das macht der Proxy davor. Ohne HTTPS
kann der Browser nicht verschlüsseln (außer auf `localhost`); die App sagt das dann
auch. Zwei Dinge braucht der Proxy unbedingt:

```nginx
location / {
    proxy_pass http://127.0.0.1:8090;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;      # sonst keine WebSocket
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;  # sonst fehlt dem Keks das Secure-Flag
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

Unter einem Unterpfad wie `/circle/` geht es genauso; wichtig ist der Schrägstrich
am Ende von `proxy_pass`:

```nginx
location = /circle { return 301 /circle/; }
location /circle/ {
    proxy_pass http://127.0.0.1:8090/;
    # … dieselben proxy_set_header-Zeilen wie oben
}
```

Der Port gehört dann nur an den Proxy: `HOST_BIND=127.0.0.1` in die `.env`.

## Einstellungen

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` | `8090` | Port |
| `CIRCLE_KEEP_DAYS` | `365` | so lange bewahrt der Server (verschlüsselte) Nachrichten auf, `0` = bis gelöscht |
| `CIRCLE_SESSION_DAYS` | `30` | so lange hält eine Anmeldung |
| `CIRCLE_USERS_FILE` | `data/users.json` | Kontendatei; Chats und Profilbilder liegen daneben |
| `CIRCLE_SECURE_COOKIES` | automatisch | `1`/`0` erzwingt das Secure-Flag bzw. schaltet es ab |
| `CIRCLE_LANG` | `de` (Docker), sonst `LANG` | Sprache des Kontenwerkzeugs |
| `CIRCLE_PUSH_CONTACT` | `https://github.com/db0x/circle` | Kontakt, den der Server den Push-Diensten nennt (VAPID `sub`), z. B. `mailto:admin@example.org` – damit sie sich bei Problemen melden können |
| `CIRCLE_PUSH_HOSTS` | – | weitere erlaubte Push-Dienste, durch Kommas getrennt (nur nötig für ungewöhnliche Browser) |

Für Docker gibt es zusätzlich `HOST_PORT` und `HOST_BIND` (siehe oben).

## Benachrichtigungen (Web Push)

Schaltet jemand in den Einstellungen Benachrichtigungen ein, meldet sich das Gerät
beim Push-Dienst seines Browsers an und nennt circle die Adresse. Kommt dann eine
Nachricht, während die Person nicht in circle ist, schickt der Server dorthin eine
kleine Notiz – verschlüsselt fürs Gerät, mit dem Server-Schlüssel signiert (VAPID).
Das Gerät holt sich daraufhin die Nachricht, öffnet sie mit seinem Schlüssel und
zeigt die Mitteilung.

- **Der Server muss nach außen dürfen** (HTTPS, Port 443) – zu den Push-Diensten der
  Browser: Google (`fcm.googleapis.com`, Chrome und Android), Mozilla (Firefox),
  Apple (Safari, iPhone), Microsoft (Edge unter Windows). Andere Ziele nimmt er
  nicht an.
- **Was die Push-Dienste sehen:** dass und wann ein Gerät etwas bekommt – nicht
  was. Die Notiz enthält Chat, Absender und Gruppennamen und ist fürs Gerät
  verschlüsselt; der Nachrichtentext steht gar nicht drin.
- **HTTPS ist Pflicht** – ohne gibt es im Browser weder Service Worker noch Push.
- Die Schlüssel (VAPID) entstehen beim ersten Mal und liegen in `data/push.json`.
  Geht die Datei verloren, melden sich die Geräte beim nächsten Öffnen von selbst
  neu an.

## Daten

Alles liegt in einem Verzeichnis (`./data`, im Container `/data`), lesbar nur für
den Server:

| Datei | Inhalt |
|---|---|
| `users.json` | Konten: Name, Handle, E-Mail, Passwort-Hash, öffentliche Schlüssel (X25519, ML-KEM-768) und die mit dem Passwort verschlüsselten privaten |
| `chats.json` | Chats: Mitglieder, Name, bis wohin wer gelesen hat |
| `messages/<id>.jsonl` | Nachrichten – nur verschlüsselt, mit Absender und Zeit |
| `push.json` | Web Push: das Schlüsselpaar des Servers (VAPID) und pro Konto die Push-Adressen seiner Geräte (höchstens 10). Abgemeldete Geräte fallen von selbst heraus |
| `avatars/<konto>.<webp\|jpeg\|png>` | Profilbilder, 128 px, höchstens 64 kB. Wie die Namen **nicht** Ende-zu-Ende-verschlüsselt: Alle im Kreis sehen sie, ausgeliefert nur an Angemeldete. Ein gelöschtes Konto nimmt sein Bild mit |
| `instance.json` | Name der Instanz, gesetzt mit `users instance <Name>`; fehlt die Datei, heißt sie „circle“ |

Sicherung = das Verzeichnis kopieren. Wer die Dateien hat, sieht, wer mit wem wann
geschrieben hat, aber nicht was.

Konten mit einem Schlüssel im alten Format (vor der Post-Quanten-Umstellung) gelten
als ohne Schlüssel: Bei der nächsten Anmeldung entsteht ein neuer, ältere
Nachrichten sind dann nicht mehr lesbar.

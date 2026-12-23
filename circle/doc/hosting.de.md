# Betrieb

[← Übersicht](../readme.md)

- [Wie Relay und circle zusammenhängen](#wie-relay-und-circle-zusammenhängen)
- [Einschalten](#einschalten)
- [Hinter einem Reverse-Proxy](#hinter-einem-reverse-proxy)
- [Einstellungen](#einstellungen)
- [Konten und Passwörter](#konten-und-passwörter)
- [Benachrichtigungen (Web Push)](#benachrichtigungen-web-push)
- [Daten](#daten)

## Wie Relay und circle zusammenhängen

circle läuft als eigener Container im `docker-compose.yml` von Relay. Nach außen hat
es **keinen Port**: Den Weg hinein kennt nur Relay.

```
Browser ──> Relay  /circle/*  (HTTP und WebSocket)  ──> circle :8090
            prüft die Sitzung, setzt
            X-Circle-User + X-Circle-Secret,
            entfernt Kekse und fremde X-Circle-*

circle  ──> Relay  :5002  GET  /circle/directory   Nutzerliste (Name, Handle, Bild, gesperrt, keyEpoch)
                          POST /circle/verify      Relay-Passwort prüfen (Entsperren, mit Relays Bremse)
                          POST /circle/files/deliver, /circle/files/remove   Dateien zustellen, entfernen
Relay   ──> circle :8091  POST /internal/directory Wink: „Liste hat sich geändert“
                          POST /internal/key       nach Passwortwechsel: der umgepackte Schlüssel
```

- **Relay ist die Identität.** circle glaubt einer Anfrage nur, wenn sie das
  gemeinsame Geheimnis `CIRCLE_SECRET` trägt. Den Benutzernamen setzt Relay aus
  seiner Sitzung ein. Was ein Browser selbst an `X-Circle-*` mitschickt, wirft
  Relay vorher weg.
- **WebSocket:** Relay nimmt ihn nur von der eigenen Herkunft an (Origin gegen
  Host). Beim Abmelden, Sperren oder Löschen in Relay schließt er sofort.
- **Nutzerliste:** circle holt sie beim Start und danach jede Minute. Ändert sich in
  Relay etwas, schickt Relay einen Wink und circle holt sie sofort. Die letzte Liste
  liegt in `directory.json`, damit circle auch startet, wenn Relay gerade nicht
  antwortet. Ohne Liste räumt circle nichts auf: Eine leere Liste hieße sonst „alle
  weg“.
- **Öffentlich**, also ohne Anmeldung durchgereicht, sind nur der Service Worker
  der früheren eigenen Seite und seine Module, das Manifest, Icons und
  Sprachkataloge. Das fällt mit `client/` weg. Relays eigener Worker liegt unter
  `<Relay>/sw.js` und kommt von Relay selbst.

## Einschalten

In Relays `.env`:

```
CIRCLE_SECRET=<openssl rand -hex 32>
```

Danach wie immer `docker compose up -d --build`. Ohne `CIRCLE_SECRET` ist der
Messenger aus: Relay zeigt weder Fenster noch Knopf, und `/circle/` antwortet mit
404.

Den Datenordner `state/circle` legt das Backend beim Start an und übergibt ihn
circle (UID 1000).

## Hinter einem Reverse-Proxy

Verschlüsseln kann der Browser nur über **HTTPS** (oder auf `localhost`). Über
`http://` zeigt circle stattdessen einen Hinweis.

Der Proxy vor Relay muss WebSockets durchlassen und `Host` weitergeben. Relay
vergleicht damit die Herkunft:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ""      close;
}

location /relay {
    proxy_pass http://127.0.0.1:5001;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 1h;          # sonst reißt eine ruhige Verbindung nach 60 s ab
}
```

Vollständige Beispiele stehen in Relays `deploy/nginx-relay*.conf.example`.

## Einstellungen

In Relays `.env`; `docker-compose.yml` reicht sie an circle weiter.

| Variable | Standard | Bedeutung |
|---|---|---|
| `CIRCLE_SECRET` | – | gemeinsames Geheimnis von Relay und circle; leer = Messenger aus |
| `CIRCLE_KEEP_DAYS` | `365` | so lange bewahrt der Server (verschlüsselte) Nachrichten auf, `0` = bis gelöscht |
| `CIRCLE_PUSH_CONTACT` | `https://github.com/db0x/relay` | Kontakt, den der Server den Push-Diensten nennt (VAPID `sub`), z. B. `mailto:admin@example.org` |

Fest in `docker-compose.yml` oder im Image:

| Variable | Wert | Bedeutung |
|---|---|---|
| `CIRCLE_RELAY_URL` | `http://backend:5002` | Relays interne Schnittstelle |
| `PORT` / `CIRCLE_INTERNAL_PORT` | `8090` / `8091` | App bzw. interne Schnittstelle (nur im Docker-Netz) |
| `CIRCLE_USERS_FILE` | `/data/users.json` | die eigene Ablage; alles andere liegt daneben |
| `CIRCLE_PUSH_HOSTS` | – | weitere erlaubte Push-Dienste, durch Kommas getrennt (nur für ungewöhnliche Browser) |

Auf Relays Seite gehören dazu `CIRCLE_URL` (`http://circle:8090`) und
`CIRCLE_INTERNAL_URL` (`http://circle:8091`). Beide passen ohne Zutun.

## Konten und Passwörter

Konten verwaltet Relay; in circle gibt es dafür nichts.

- **Neu in Relay:** Wer neu angelegt wird, ist binnen Sekunden im Chat.
- **Gesperrt oder gelöscht:** Ein gesperrtes Konto fliegt sofort hinaus. Ein
  gelöschtes nimmt außerdem seine Chats zu zweit mit.
- **Passwortregel:** Relay verlangt mindestens 12 Zeichen mit Klein- und
  Großbuchstaben, Ziffer und Sonderzeichen; den Anmeldenamen darf das Passwort
  nicht enthalten. Wer noch ein schwächeres hat, muss es bei der nächsten Anmeldung
  ändern. Bis dahin bleibt der Chat zu.
- **Passwort selbst ändern** (Konto-Dialog): Der Browser packt den
  Chat-Schlüssel mit dem neuen Passwort neu ein. Relay reicht ihn
  an circle weiter. Der Verlauf bleibt lesbar.
- **Admin setzt ein Passwort zurück:** Relay zählt `key_epoch` hoch, und circle
  verwirft daraufhin den alten Schlüssel. Bei der nächsten Anmeldung entsteht ein
  neuer; ältere Nachrichten sind für dieses Konto verloren.
- **Abmelden in Relay:** löscht auf dem Gerät den Schlüssel (IndexedDB
  `circle-e2e`) und meldet Relays Service Worker samt Push ab.

## Benachrichtigungen (Web Push)

Schaltet jemand in den Chat-Einstellungen Benachrichtigungen ein, meldet sich das
Gerät über Relays Service Worker (`<Relay>/sw.js`) beim Push-Dienst seines Browsers
an und nennt circle die Adresse. Kommt dann eine
Nachricht, während die Person nicht hinsieht, schickt der Server dorthin eine kleine
Notiz. Sie ist fürs Gerät verschlüsselt und mit dem Server-Schlüssel (VAPID)
signiert. Das Gerät holt daraufhin die Nachricht, öffnet sie selbst und zeigt die
Mitteilung.

- **Der Server muss nach außen dürfen** (HTTPS, Port 443), und zwar zu den
  Push-Diensten der Browser: Google, Mozilla, Apple und Microsoft. Andere Ziele
  nimmt er nicht an.
- **Was die Push-Dienste sehen:** dass und wann ein Gerät etwas bekommt, aber nicht
  was.
- **HTTPS ist Pflicht.** Ein Tipp auf die Mitteilung öffnet Relay mit dem Chat
  (`?chat=<id>`). Auf dem iPhone kommt Web Push nur bei einer zum Home-Bildschirm
  hinzugefügten Web-App an.

## Daten

Alles liegt in `state/circle` (im Container `/data`), neben Relays Datenbank. Damit
fällt es auch in Relays Backup.

| Datei | Inhalt |
|---|---|
| `users.json` | je Konto: Schlüssel (öffentliche, und die mit dem Passwort verpackten privaten), `keyEpoch`, „nicht stören“ |
| `directory.json` | die letzte Nutzerliste von Relay |
| `chats.json` | Chats: Mitglieder, Name, bis wohin wer gelesen hat |
| `messages/<id>.jsonl` | Nachrichten, nur verschlüsselt, mit Absender und Zeit |
| `push.json` | das Schlüsselpaar des Servers (VAPID) und pro Konto die Push-Adressen seiner Geräte |

Wer die Dateien hat, sieht, wer mit wem wann geschrieben hat, aber nicht was.
Namen und Profilbilder liegen in Relay.

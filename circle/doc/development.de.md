# Entwicklung

[← Übersicht](../readme.md)

- [Grundsätze](#grundsätze)
- [Aufbau](#aufbau)
- [Verschlüsselung im Detail](#verschlüsselung-im-detail)
- [Das Protokoll](#das-protokoll)
- [Sprachen](#sprachen)
- [Tests](#tests)
- [Was bewusst fehlt](#was-bewusst-fehlt)

> **Die Oberfläche ist umgezogen.** Seit Dezember 2026 hat Relay seine eigene
> Chat-Oberfläche (`backend/public/js/chat/`, Relays Fenster und Dialoge, Texte
> fest auf Deutsch). circle ist damit nur noch Server: WebSocket und `api/…`
> hinter Relays Proxy. Alles unter `client/` (und was hier dazu steht: Bootstrap,
> Manrope, Import-Map, `client/sw.js`, die Sprachkataloge) ist auf dem Weg nach
> draußen. Das Protokoll unten gilt unverändert; Relays `js/chat/chat.js` spricht
> es.
>
> **Krypto in zwei Kopien, bis `client/` weg ist:** `backend/public/js/chat/crypto.js`
> ist `client/js/e2e.js` mit anderem Importpfad (ML-KEM als Bündel in
> `backend/public/vendor/ml-kem.js`, gebaut aus denselben `@noble`-Versionen; der
> Befehl steht im Kopf der Datei). Ändert sich eine, muss die andere mit. Die
> Krypto-Tests in `test/` prüfen heute `client/js/e2e.js`; beim Entfernen von
> `client/` ziehen sie auf Relays Kopie um.

## Grundsätze

Übernommen aus Ho!!:

- **Kein Build-Schritt.** Der Browser lädt die Dateien, wie sie im Repo liegen
  (ES-Module). Was in `shared/` liegt, läuft im Browser und in Node.
- **Fünf Abhängigkeiten:** `ws` auf dem Server und `@noble/post-quantum` (ML-KEM,
  reines JavaScript, MIT, Version fest auf 0.8.0) im Browser – WebCrypto kann ML-KEM
  noch nicht. Die Bibliothek ist bisher nur von ihren Autoren selbst geprüft, nicht
  unabhängig; dank des hybriden Aufbaus schützt X25519 trotzdem, falls in ihr ein
  Fehler steckt. Alles
  andere – übrige Krypto, Ton, Zeichen – kommt aus der Plattform. Die Bibliothek
  liefert der Server so aus, wie sie in `node_modules` liegt (`/vendor/…`, nur
  die beiden `@noble`-Pakete); eine Import-Map in der HTML-Seite sagt dem Browser,
  wo `@noble/…` zu finden ist.
- **Bootstrap, nur das Stylesheet** (Version fest auf 5.3.9): `bootstrap.min.css`
  kommt ebenso aus `node_modules` (`/vendor/bootstrap/bootstrap.min.css`, sonst
  nichts aus dem Paket). Bootstraps Skripte werden nicht gebraucht – der Dialog ist
  ein natives `<dialog>` im Kleid eines Bootstrap-Modals, Auswahlboxen sind eigene
  (`js/select.js`, mit Maus, Touch und Tastatur wie die eingebauten), das
  Erscheinungsbild wählen drei Knöpfe nebeneinander. `npm` legt Popper als
  Begleitpaket mit ab; es wird nie ausgeliefert.
- **OverlayScrollbars** (Version fest auf 2.17.1, MIT, ohne eigene
  Abhängigkeiten) für jeden Scrollbereich: Chatliste, Nachrichten, Dialoge, die
  Listen darin, Auswahlbox, Emoji-Palette. Ausgeliefert werden
  nur `overlayscrollbars.mjs` und `overlayscrollbars.min.css`; die Import-Map
  nennt das Modul. `js/scroll.js` macht aus dem Element, das schon scrollt, den
  *Viewport* der Bibliothek und aus seinem Elternelement den *Host* – darum muss
  jeder Scrollbereich das einzige Kind einer eigenen Hülle sein (`.list-host`,
  `.msg-host`, `.dlg-scroll`, `.list-scroll` …). `scrollTop`, Scroll-Ereignisse
  und `replaceChildren()` am Element funktionieren dadurch wie vorher. Nur das
  Eingabefeld ist ein Sonderfall, weil die Bibliothek keine Textfelder kann: Das
  `textarea` wächst immer auf volle Höhe, die Hülle `.in-scroll` darum ist höchstens
  fünf Zeilen hoch und scrollt.
- **Manrope** (`@fontsource-variable/manrope`, Version fest auf 5.3.2, OFL): die
  Schrift, als variable WOFF2-Dateien für Latin und Latin-Ext
  (`/vendor/manrope/…`). `style.css` meldet sie mit `@font-face` an; die CSP bleibt
  bei `'self'`, kein Schriftdienst.
- **Service Worker und Web Push.** `client/sw.js` ist ein Modul-Worker auf
  oberster Ebene von circle (hinter Relay: Scope `<Relay>/circle/`), öffentlich wie
  seine Importe – Browser laden ihn ohne Kekse, darum lassen Relays Proxy und
  `server/auth.js` genau diese Pfade ohne Nutzer durch. Worker kennen keine
  Import-Map: Darum liefert der Server jedes Modul mit den `@noble/…`-Importen als
  relative Pfade aus (`withBareImports()` in `server/index.js`); auf der Platte
  bleiben die nackten Namen, damit Node in den Tests sie selbst auflöst. Der Worker
  bekommt vom Server nur eine Notiz (Chat, Nummer, Absender), holt die Nachricht
  über `GET api/push/msg` und öffnet sie mit `loadKey()`/`decrypt()` aus `e2e.js`.
  `server/push.js` verschlüsselt die Notiz nach RFC 8291 (`aes128gcm`) und
  signiert nach RFC 8292 (VAPID, ES256) – nur mit `node:crypto` – und schickt nur
  an die Push-Dienste der Browser. `js/push.js` meldet das Gerät an und ab, je
  nach Einstellung; mit Push im Hintergrund schweigt die Seite selbst, damit nichts
  doppelt kommt. CSP: `worker-src 'self'`.
- **Keine Sätze im Code.** Server und Client reden in Schlüsseln (`chat.err.tooMany`),
  die Kataloge in `client/i18n/` machen Text daraus.
- **Strenge CSP:** kein Inline-Skript außer der Import-Map (erlaubt über ihren
  SHA-256-Hash, den der Server beim Start aus den Seiten berechnet), keine
  `style`-Attribute, keine `on…`-Attribute im HTML. Einzige Inline-Stilregel ist
  das feste `<style>`, mit dem OverlayScrollbars einmal die Scrollbalken des
  Browsers vermisst; auch sie ist per Hash erlaubt, den der Server beim Start aus
  der ausgelieferten Bibliothek berechnet – findet er die Stelle nach einem Update
  nicht mehr, startet er nicht (`overlayStyleHash()` in `server/index.js`). Stile werden über Klassen oder
  `style.setProperty` gesetzt.
- **Zuerst das Telefon.** `style.css` beschreibt den kleinen Bildschirm; erst
  `@media (min-width: 761px)` stellt Liste und Chat nebeneinander.
- **Aussehen „Papier“ auf Bootstrap.** Hell und dunkel sind Bootstraps eigene Modi
  (`data-bs-theme` auf `<html>`). `js/theme.js` setzt ihn vor dem ersten Zeichnen –
  nach System oder nach der Wahl mit dem Sonne/Mond-Knopf (`data-theme-toggle`)
  bzw. in den Einstellungen (`localStorage` `circle-theme`). `style.css` setzt oben
  Bootstrap-Variablen: warmes Weiß (`#fbf9f5`) und Tinte (`#1d1f22`) statt Grau, im
  Dunkeln warme Grautöne; Akzent ist ein dunkleres Blau (`#0a6ea8`, `--circle-accent`)
  für Kontrast auf Papier, das Blau des Rings (`#0084c8`) bleibt dem Logo.
  Bootstrap backt sein Blau in Buttons, Fokusrahmen und Schalter ein; diese Stellen
  überschreibt `style.css` gleich darunter. Eigene Flächen stehen als
  `--circle-…`-Variablen daneben (Textfeld, Linien, Blasen, Senden-Knopf). Das Logo
  steht als Inline-SVG in den Seiten, damit es dem gewählten Modus folgt:
  `img/circle-light.svg` (dunkle Scheibe) im hellen, `img/circle.svg` (helle
  Scheibe) im dunklen Modus; `img/favicon.svg` wechselt selbst. Die PNGs fürs
  Home-Icon sind daraus mit `rsvg-convert` gerendert.

## Aufbau

circle läuft nur hinter Relay (siehe [Betrieb](hosting.de.md#wie-relay-und-circle-zusammenhängen)).
Auf Relays Seite gehören dazu `backend/circle.js` (Proxy für HTTP und WebSocket),
`backend/internal.js` (Nutzerliste, Passwort prüfen), `backend/passwortregel.js`,
`public/js/chat/circle-window.js` (das Fenster) und `public/js/account/circle-key.js`
bzw. `circle-bye.js` (Schlüssel beim Passwortwechsel umpacken, beim Abmelden löschen).

```
server/
  index.js      HTTP-Server, Sicherheitsheader, statische Dateien, interner Port 8091, Start
  auth.js       Identität aus Relays Kopfzeilen, öffentliche Pfade, Schlüssel-Ablage (/api/auth/…)
  directory.js  Nutzerliste von Relay: holen, zwischenspeichern, Passwort prüfen lassen
  userstore.js  Relays Liste + eigene Ablage (users.json: Schlüssel, keyEpoch, nicht stören)
  chats.js      chats.json und messages/*.jsonl: Chats, Nachrichten, Ablauf
  hub.js        WebSocket: wer ist da, Nachrichten verteilen, Ratenbremse
  avatars.js    Adresse des Profilbilds – das liefert Relay (/avatar/h/<handle>)
  push.js       Web Push: VAPID, Geräte, Verschlüsselung (RFC 8291), Senden
shared/
  i18n.js       Übersetzen, Mehrzahl, Datumsformate
  emoji.js      :codes: und Smileys → Emoji
client/
  index.html    die App          js/host.js   im Fenster von Relay: sichtbar?, Zähler
  js/e2e.js     Verschlüsselung  js/net.js    Verbindung mit Wiederanlauf
  js/state.js   Zustand          js/main.js   Ablauf, Routing (#/c/<id>)
  js/ui/        Liste, Chat, Dialoge, Emoji-Palette, Benachrichtigungen
  js/theme.js   hell/dunkel, läuft vor allem anderen
  js/select.js  eigene Auswahlbox
  js/presence.js aktiv/abwesend an den Server melden (Hintergrund, 5 min Ruhe)
  js/push.js    Gerät für Web Push an- und abmelden, Service Worker registrieren
  sw.js         Service Worker: Push-Notiz → Nachricht holen, entschlüsseln, zeigen
  css/style.css was Bootstrap nicht hat: Papier-Farben, Schrift, Chat, Blasen, Avatare
  img/          Icons (aus circle.svg und circle_light.svg im Wurzelverzeichnis),
                status.svg: der Statusring, per CSS-Maske eingefärbt
  i18n/         de.json, en.json
test/           ein Skript je Bereich, echte Server auf zufälligen Ports
```

## Verschlüsselung im Detail

In `client/js/e2e.js`. Gebaut wie Signals PQXDH: ein klassischer Schlüsseltausch
auf elliptischen Kurven und eine Post-Quanten-Schlüsselkapselung nebeneinander,
beide Geheimnisse gehen in eine Schlüsselableitung. Wer mitlesen will, muss beide
brechen – auch, wer heute Daten sammelt, um sie mit einem künftigen Quantenrechner
zu öffnen.

**Schlüssel je Konto.** Zwei Schlüsselpaare:

| | Verfahren | öffentlicher Schlüssel |
|---|---|---|
| klassisch | X25519 (WebCrypto) | 32 Bytes |
| Post-Quanten | ML-KEM-768 (FIPS 203, `@noble/post-quantum`) | 1184 Bytes |

Die privaten Hälften (der X25519-Schlüssel und der 64-Byte-Seed, aus dem ML-KEM
seinen Schlüssel macht) werden zusammen mit einem Schlüssel aus dem Passwort
verpackt (PBKDF2-SHA-256, 600 000 Runden, eigenes Salz; AES-GCM, gebunden an beide
öffentlichen Schlüssel) und so auf dem Server abgelegt. Nach der Anmeldung packt der
Browser sie aus: X25519 als *nicht exportierbaren* Schlüssel in IndexedDB, den
ML-KEM-Seed daneben, versiegelt mit einem zweiten nicht exportierbaren Schlüssel.
Entsperrt wird mit dem Relay-Passwort; circle lässt es von Relay prüfen
(`POST /circle/verify`, mit Relays Anmeldebremse), bevor es einen ersten Schlüssel
annimmt. Beim Passwortwechsel in Relay packt der Browser neu ein und Relay reicht
das Ergebnis an circle (`/internal/key`, nur mit denselben öffentlichen
Schlüsseln). Setzt ein Admin das Passwort zurück, zählt Relay `key_epoch` hoch und
circle verwirft den Schlüssel (der Server kennt das Passwort nicht); es gibt einen
neuen.

**Je Nachricht.** Ein frischer AES-256-GCM-Schlüssel verschlüsselt den Text. Er wird
für jedes Mitglied – auch für den Absender selbst – einzeln verpackt:

```
dh  = X25519(privat Absender, öffentlich Mitglied)
c, ss = ML-KEM-768.Encaps(öffentlich Mitglied)      frisch je Nachricht und Mitglied
key = HKDF-SHA-256(0xFF×32 ‖ dh ‖ ss, info = "circle-e2e-v2|" + beide X25519-Schlüssel sortiert)
```

Die 32 Bytes `0xFF` vorne stammen aus PQXDH und trennen die Eingabe von der eines
reinen X25519-Protokolls. Beide Verschlüsselungen tragen als Zusatzdaten
`circle-msg-v2|<chat>|<Absenderschlüssel>`: Der Server kann eine Nachricht weder in
einen anderen Chat schieben noch einem anderen in den Mund legen. Ein gefälschter
ML-KEM-Chiffretext liefert beim Empfänger ein zufälliges Geheimnis (implizite
Ablehnung), AES-GCM weist ihn dann ab.

```json
{ "v": 2, "a": "<X25519 des Absenders>", "iv": "…", "ct": "…",
  "k": { "<X25519 des Mitglieds>": { "c": "<ML-KEM-Chiffretext>", "iv": "…", "k": "<verpackter Nachrichtenschlüssel>" } } }
```

Eine Nachricht zu zweit ist so etwa 3,3 kB groß, ein langer Text an eine volle
Gruppe (32) etwa 61 kB – `test/e2e.js` misst das. Der Server prüft nur die Form:
Version, Absenderschlüssel stimmt, jeder Empfänger ist Mitglied, der Absender hat
eine Kopie, Größen im Rahmen.

**Dateien.** Eine Datei bekommt einen eigenen Zufallsschlüssel und eine zufällige
Kennung (32 Hex-Zeichen). Verschlüsselt wird in Stücken zu 1 MiB (AES-256-GCM,
Zusatzdaten `circle-file-v1|<chat>|<Kennung>`, IV = Stücknummer in den Bytes 7–10 und
`1` im letzten Byte beim letzten Stück) – vertauschte oder abgeschnittene Stücke
fallen auf. Name, Größe, Schlüssel und Bildmaße stehen als JSON `{n, s, k, w, h}` im
Text einer gewöhnlichen Nachricht. Deren Umschlag nennt zusätzlich offen die Kennung
(`"f": "…"`), und die Zusatzdaten der Nachricht enden dann auf `|file|<Kennung>`:
Der Server kann einer Nachricht keine andere Datei unterschieben, und ältere Clients
zeigen „nicht lesbar“ statt des JSON. Eine Bildunterschrift steht als `c` (höchstens
1000 Zeichen) mit im JSON; ein Client, der sie nicht kennt, zeigt die Datei ohne sie. Der Server sieht Kennung, Größe und wer die
Datei bekommt, aber weder Namen noch Art.

**Zitate.** Eine Antwort trägt nur die *Nummer* der zitierten Nachricht, versiegelt mit
dem Schlüssel der Nachricht neben dem Text (`"q": {iv, ct}`, Zusatzdaten der Nachricht
plus `|quote`). Den zitierten Text sucht jeder Client im Original: So kann niemand ein
Zitat fälschen, und was gelöscht ist, verschwindet auch aus den Zitaten. Der Server
sieht nur, dass zitiert wird. Ältere Clients zeigen den Text ohne Zitat.

**Reaktionen.** Ein Emoji in einem eigenen Umschlag, gebunden an die Nachricht
(Zusatzdaten `circle-msg-v2|<chat>|<pub>|react|<Nummer>`) – der Server kann sie an
keine andere hängen. Er sieht, wer auf welche Nachricht reagiert, nicht womit; die
Länge des Geheimtexts verrät höchstens, wie viele Bytes das Emoji hat.

**Sicherheitscode.** 12 Ziffern aus SHA-256 über Handle und *beide* öffentlichen
Schlüssel beider Seiten. Zeigen zwei Telefone denselben Code, hat der Server weder
den klassischen noch den Post-Quanten-Schlüssel ausgetauscht.

**Das Passwort.** Wer eine Kopie der Server-Daten hat, kann die verpackten
Schlüssel offline mit geratenen Passwörtern angreifen. Deshalb gilt in Relay die
Regel aus `backend/passwortregel.js`: mindestens 12 Zeichen, Klein- und
Großbuchstaben, Ziffer, Sonderzeichen, nicht der Anmeldename. Ältere, schwächere
Passwörter muss man bei der nächsten Anmeldung ändern; bis dahin lässt Relay
niemanden zu circle durch.

**Grenzen.** Wer den Server betreibt, liefert den Code der Seite aus und sieht das
Passwort bei der Anmeldung in Relay. Gegen einen bösartigen Betreiber hilft
Browser-Verschlüsselung nicht – gegen eine gestohlene Kopie der Daten schon. Es
gibt keine Forward Secrecy (siehe unten). Wer einer Gruppe später beitritt, kann
ältere Nachrichten nicht lesen; sie waren nicht für ihn verpackt.

## Das Protokoll

Eine WebSocket je Tab, JSON-Nachrichten mit `t` als Art. Auf der Leitung stehen nur
Handles, nie Anmeldenamen.

| Client → Server | Server → Client |
|---|---|
| `open`, `more` (ältere Seite), `read`, `typing` | `hello` (ich, Mitglieder, Chats, Grenzen) |
| `send` (mit `ref`), `del` | `msg`, `deleted`, `history`, `typing` |
| `newChat`, `rename`, `addMembers`, `leave` | `chat`, `chats`, `opened`, `chatGone` |
| `get` (`seqs`: einzelne Nachrichten) | `entries` (zitierte, die der Client noch nicht geladen hat) |
| `react` (`seq`, `env`; ohne `env`: zurücknehmen) | `reaction` (`seq`, `from`, `env` oder `null`) |
| `files` | `files` (alle Nachrichten mit Datei, für Relays Ordner „Chat“) |
| `profile` | `members`, `profile`, `error` (mit `ref`, wenn es eine Nachricht betrifft) |

Eine Ratenbremse (Token-Bucket: 40 auf einmal, 15 je Sekunde) verwirft zu viel; eine
verworfene Nachricht kommt als `err.slowDown` zurück und erscheint im Chat als
„nicht gesendet – antippen für neuen Versuch“. Wer weiter flutet, wird getrennt.

### Wer einen Hinweis bekommt

Eine Benachrichtigung (Web Push, FCM) geht an jeden, der circle gerade nicht vor sich
hat. Weil ein Handy im Funkloch nichts sagt und seine Verbindung offen aussieht, fragt
der Server jede Verbindung per WebSocket-Ping: alle 25 s, und sofort, wenn sie eine
Nachricht ohne Hinweis bekommen hat. Bleibt die Antwort 15 s aus, trennt er sie und
schickt die Hinweise nach (`LIFE` in `server/hub.js`) – außer für inzwischen Gelesenes.

Entschieden wird je **Gerät**, nicht je Konto: Relay offen am Rechner heißt nicht, dass
jemand die Nachricht sieht. Ist ein anderes Gerät aktiv, wartet der Server 5 s
(`ELSEWHERE`) und schickt den Hinweis dann doch ans Handy, wenn die Nachricht noch
ungelesen ist. Nur ein Handy, das die App selbst vorn hat, bekommt keinen; an ihrem
FCM-Token erkennt der Server, welche Verbindung zu welchem Handy gehört. Nimmt Google
einen Hinweis nicht an, versucht er es nach 3 s, 20 s und 2 min wieder (`RETRY` in
`server/push.js`).

Google hält für ein Handy, das offline ist, je Chat nur den neuesten Hinweis, eine Woche
lang. Die App fragt deshalb nach jedem Hinweis nach allem Ungelesenen
(`GET api/push/unread`) und meldet, was sie noch nicht gemeldet hat. Erreicht sie den
Server nicht, versucht sie es über Androids WorkManager wieder (`push/CatchUp.kt`). Ob
Google einen Hinweis angenommen hat, steht im Log von circle (`FCM: <Konto>, chat … #…: ok`).

### Reaktionen

Eine je Mitglied und Nachricht; eine neue ersetzt die alte. In `history` und `entries`
stehen sie an der Nachricht (`re: {<Handle>: env}`), jeweils nur mit dem Schlüssel für
den Leser. Auf der Platte ist eine Reaktion eine eigene Zeile (`{re: <Nummer>, by, at,
env}`), bis das nächste Aufräumen sie in die Nachricht einarbeitet. Reaktionen lösen
keine Benachrichtigung aus, zählen nicht als ungelesen und schieben den Chat nicht nach
oben. `hello` meldet `react: true`; fehlt das, bietet die Android-App weder Reaktionen
noch Zitate an.

### Dateien: circle und Relay

circle hält keine Dateien, nur ihre Kennungen (`server/files.js`):

1. Der Client legt den Geheimtext bei Relay ab: `PUT <Relay>/chatfiles/<Kennung>`.
2. Er schickt `send` mit `env.f`. circle lässt Relay zustellen
   (`POST /circle/files/deliver {id, from, to}`): eine Kopie für jeden, der die
   Nachricht öffnen kann. Erst danach gibt es die Nachricht, sonst `chat.err.file`.
3. Geholt wird mit `GET <Relay>/chatfiles/<Kennung>` – jeder nur seine Kopie.

Ausnahme von Ende zu Ende: Öffnet jemand in Relay ein Dokument im Editor, schickt sein
Browser es dafür entschlüsselt an Relay (`POST /chatfiles/ansicht`, siehe README).

Verschwindet die Nachricht (gelöscht, abgelaufen, Chat weg), verschwindet die Datei
bei allen; wer eine Gruppe verlässt, verliert nur seine Kopien. Was zu entfernen ist,
steht in `chats.json` unter `gone`, bis Relay es bestätigt hat
(`POST /circle/files/remove`). `hello` meldet `files: true`; fehlt das, bietet die
Android-App keine Dateien an.

## Sprachen

Deutsch und Englisch, in `client/i18n/*.json`. Mehrzahl über `schlüssel#one` und
`schlüssel#other`, Platzhalter als `{name}`. Eine neue Sprache: Katalog anlegen, in
`client/js/i18n.js` (`LANGUAGES`) und `shared/i18n.js` (`TAGS`) eintragen.
`test/i18n.js` prüft, dass jeder benutzte Schlüssel in jedem Katalog steht und
keiner übrig ist.

## Tests

```
npm test               # alles
npm run test:chat      # einzeln: test:i18n, test:e2e, test:auth, test:chat, test:push
CIRCLE_VERBOSE=1 npm run test:chat   # mit Serverausgabe
```

Ohne lokales Node 24 laufen sie im Image: `docker compose build circle` und dann
`docker run --rm --entrypoint npm relay-circle test`.

Die Tests starten echte Server auf zufälligen Ports mit eigenem Datenverzeichnis und
reden über HTTP und WebSocket mit ihnen. Relay spielt dabei ein kleiner Nachbau in
`test/helpers.js` (Nutzerliste, Passwort prüfen, Kopfzeilen); `test/e2e.js` prüft die Verschlüsselung in
Node – auch, dass ein gebrochenes X25519 allein oder ein gebrochenes ML-KEM allein
nichts öffnet. `test/push.js` spielt selbst den Push-Dienst: Es entschlüsselt die
Notizen wie ein Browser, prüft die VAPID-Signatur und wer wann eine bekommt. Die CI (`.github/workflows/circle.yml` in Relay) läuft auf Node 24 (LTS) und dem
jeweils neuesten Node. Das Zusammenspiel mit dem echten Relay – Zugang, Fenster,
Zähler, Passwortwechsel, Abmelden – prüft Relays E2E-Suite (`tests/circle.spec.js`).

## Was bewusst fehlt

- **Eigene Konten.** Konten, Namen, Profilbilder und Passwörter gehören Relay.
- **Sprachnachrichten.**
- **Forward Secrecy.** Ein Schlüssel je Konto, kein Ratchet: Wer Passwort und Daten
  hat, liest alles, was noch auf dem Server liegt. Deshalb verfallen Nachrichten
  (`CIRCLE_KEEP_DAYS`).

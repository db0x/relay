# circle

[![Lizenz: MIT](https://img.shields.io/badge/Lizenz-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%E2%89%A524-brightgreen.svg)](package.json)
[![Mit Claude Code entwickelt](https://img.shields.io/badge/Entwickelt%20mit-Claude%20Code-D97757?logo=claude&logoColor=white)](https://claude.com/claude-code)

Ein Messenger für den inneren Kreis – Familie, enge Freunde, die paar Leute, mit
denen man wirklich schreibt. Selbst betrieben, im Browser, Ende-zu-Ende-verschlüsselt.

![circle am Rechner: Chatliste links, ein Gruppenchat rechts](doc/screenshots/desktop-de.png)

- **Ein Kreis pro Server.** Konten legt nur an, wer den Server betreibt – mit
  `docker exec` auf dem Server.
  Keine Registrierung, keine Telefonnummern, keine Fremden. Jedes Konto hat einen
  Namen, ein Handle und eine E-Mail-Adresse.
- **Ende-zu-Ende-verschlüsselt, auch gegen Quantenrechner.** Jede Nachricht wird im
  Browser verschlüsselt und für jedes Mitglied des Chats einzeln eingepackt – wie
  bei Signal mit X25519 *und* ML-KEM-768 zugleich. Auf dem Server liegt nur
  Kauderwelsch; ein Sicherheitscode zeigt, dass niemand einen Schlüssel
  untergeschoben hat.
- **Auf jedem Gerät.** Der Schlüssel hängt am Passwort: Er liegt mit dem Passwort
  verschlüsselt auf dem Server, und wer sich irgendwo anmeldet, hat ihn dort.
  Darum muss das Passwort etwas taugen: mindestens 12 Zeichen mit Klein- und
  Großbuchstaben, Ziffer und Sonderzeichen.
- **Zu zweit und in Gruppen** (bis 32): umbenennen, Leute dazuholen, austreten.
- **Profilbilder:** jeder kann in den Einstellungen ein Bild hinterlegen; der Browser
  schneidet es zu und verkleinert es, das Original verlässt das Gerät nicht.
- **Status als Ring ums Profilbild:** grau offline, grün aktiv, orange abwesend
  (Seite im Hintergrund oder 5 Minuten nichts getan), rot „nicht stören“ – mit
  einem Klick auf die Glocke oben, und es stellt auf allen eigenen Geräten Ton und
  Benachrichtigungen ab.
- **Was man erwartet:** ungelesene Nachrichten, „gesehen“, wer gerade schreibt,
  eigene Nachrichten für alle löschen, Links, Ton und Benachrichtigungen.
- **Benachrichtigungen, auch wenn circle zu ist:** per Web Push, wie bei anderen
  Messengern – auf Android, am Rechner und auf dem iPhone (dort, wenn circle zum
  Home-Bildschirm hinzugefügt ist). Der Text bleibt Ende-zu-Ende-verschlüsselt:
  Der Server schickt nur „Nachricht von Oma in Familie“, das Gerät holt die
  verschlüsselte Nachricht und öffnet sie selbst. Wer gerade in circle ist oder
  „nicht stören“ gewählt hat, bekommt keine.
- **Emoji:** eine Palette neben dem Eingabefeld, `:)` und `:heart:` werden beim
  Tippen zu 🙂 und ❤️, ein Emoji allein wird groß.
- **Fürs Telefon gebaut:** die Oberfläche ist zuerst für den kleinen Bildschirm
  gemacht und als App installierbar (Chrome: „App installieren“, iPhone: „Zum
  Home-Bildschirm“); am Rechner kommt die Chatliste daneben.
- **Ruhig wie Papier:** warmes Weiß statt Grau, kräftige Schrift (Manrope) statt
  Flächen, feine Linien zwischen den Chats, Filter „Alle / Ungelesen / Gruppen“.
  Hell und dunkel nach Systemeinstellung – oder direkt umgeschaltet mit
  Sonne/Mond, auf der Anmeldeseite und in der App.
- **Kein Build-Schritt, kaum Abhängigkeiten:** reines HTML, CSS und JavaScript im
  Browser, der Ton wird im Browser erzeugt. Abhängigkeiten: `ws` für den Server,
  `@noble/post-quantum` für ML-KEM, das die Browser noch nicht eingebaut haben,
  das Stylesheet von Bootstrap (ohne dessen Skripte), OverlayScrollbars für
  schmale, überall gleiche Scrollbalken und die Schrift Manrope – alles liefert
  circle selbst aus, nichts kommt von fremden Servern.

<p align="center"><img src="doc/screenshots/phone-de.png" width="300" alt="circle auf dem Telefon im dunklen Modus: ein Gruppenchat"></p>

## Schnellstart

```
mkdir -p data
docker compose up -d --build     # http://localhost:8090
docker exec circle users add oma # Konto anlegen, erstes Passwort wird ausgegeben
```

Jedem sein erstes Passwort auf einem vertrauenswürdigen Weg geben; bei der ersten
Anmeldung wählt jeder ein eigenes. Ohne Docker:

```
npm install
npm start                        # http://localhost:8090
node server/users.js add oma
```

Verschlüsseln kann der Browser nur über **HTTPS** (oder auf `localhost`). Auf
einem Server gehört also ein Reverse-Proxy mit Zertifikat davor – siehe
[Betrieb](doc/hosting.de.md#hinter-einem-reverse-proxy).

## Konten verwalten

Konten gibt es nur über das Kontenwerkzeug im laufenden Container – keine
Registrierung, keine Verwaltungsseite. Dasselbe Werkzeug gibt der Instanz ihren
Namen.

| Befehl | Was er tut |
|---|---|
| `docker exec circle users add oma` | Konto anlegen; ein erstes Passwort wird gewürfelt und einmal angezeigt |
| `docker exec circle users add oma <passwort>` | Konto mit selbst gewähltem erstem Passwort anlegen |
| `docker exec circle users name oma Oma Erna` | Namen setzen, den die anderen sehen (ohne Namen: wieder der Kontoname) |
| `docker exec circle users mail oma erna@example.org` | E-Mail-Adresse setzen (ohne Adresse: entfernen) |
| `docker exec circle users passwd oma` | neues erstes Passwort (gewürfelt oder als weiteres Argument) |
| `docker exec circle users del oma` | Konto löschen |
| `docker exec circle users list` | alle Konten mit Handle, Name, E-Mail und Status |
| `docker exec circle users help` | Übersicht aller Befehle |
| `docker exec circle users instance Familie Müller` | Name der Instanz – statt „circle“ im Fenstertitel, auf der Anmeldeseite und auf dem Startbildschirm (ohne Namen: wieder „circle“) |

- **Passwortregel:** mindestens 12 Zeichen, mit Klein- und Großbuchstaben, Ziffer
  und Sonderzeichen. Das erste Passwort ersetzt jeder bei der ersten Anmeldung
  durch ein eigenes.
- **Änderungen gelten sofort**, ohne Neustart: Ein gelöschtes Konto wird
  abgemeldet, ein neuer Name erscheint bei allen. Den Namen der Instanz zeigen
  offene Seiten nach dem Neuladen.
- **Vorsicht mit `passwd`:** Es beendet alle Anmeldungen des Kontos, und weil der
  Schlüssel am alten Passwort hing, kann das Konto danach ältere Nachrichten nicht
  mehr lesen.
- Ohne Docker: `node server/users.js …` statt `docker exec circle users …`.

Mehr dazu unter [Betrieb → Konten](doc/hosting.de.md#konten).

## Dokumentation

| | |
|---|---|
| **[Betrieb](doc/hosting.de.md)** | Docker und Node, Konten mit `docker exec`, HTTPS und Reverse-Proxy, Einstellungen, Daten |
| **[Entwicklung](doc/development.de.md)** | Aufbau, Grundsätze, Verschlüsselung im Detail, Sprachen, Tests |

## Lizenz

MIT – siehe [LICENSE](LICENSE).

Aufbau und Grundsätze stammen aus [Ho!!](https://github.com/db0x/Ho): Anmeldung,
Kontenwerkzeug, Sprachen, Emoji und Schlüsselverwaltung sind von dort übernommen
und für den Messenger zugeschnitten.

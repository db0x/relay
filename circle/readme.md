# circle

Der Messenger von Relay: für den inneren Kreis, im Browser,
Ende-zu-Ende-verschlüsselt, auch gegen Quantenrechner.

circle war ein eigenständiges Projekt und ist seit Dezember 2026 fester Teil von
Relay. Es läuft **nur hinter Relay**: als eigener Container, erreichbar unter
`<Relay>/circle/` (WebSocket und `api/…`). Die Oberfläche ist Relays eigene
(`backend/public/js/chat/`); circles frühere Seite in `client/` wird entfernt. Relay ist dabei die Identität. Wer in Relay angemeldet ist, ist
es auch in circle, mit denselben Konten, Namen und Profilbildern. Eigene Konten,
eine eigene Anmeldung oder ein Kontenwerkzeug hat circle nicht mehr.

![circle am Rechner: Chatliste links, ein Gruppenchat rechts](doc/screenshots/desktop-de.png)

## Der Weg hinein

Der Chat-Knopf in Relays Werkzeugleiste. Das Fenster lässt sich wie die anderen
verschieben, einklappen und vergrößern. Ungelesene Nachrichten zählt eine Zahl am
Knopf. Solange das Fenster eingeklappt ist, gilt nichts als gelesen. Auf dem
Telefon (Relays Mobilmodus) steht die Liste oder ein Gespräch da, eins nach dem
anderen. Benachrichtigungen kommen über Relays Service Worker, auch wenn Relay
geschlossen ist.

## Was circle kann

- **Ende-zu-Ende-verschlüsselt:** Jede Nachricht wird im Browser verschlüsselt und
  für jedes Mitglied des Chats einzeln eingepackt. Wie bei Signal geschieht das mit
  X25519 *und* ML-KEM-768 zugleich. Auf dem Server liegt nur Kauderwelsch. Ein
  Sicherheitscode zeigt, dass niemand einen Schlüssel untergeschoben hat.
- **Auf jedem Gerät:** Der Schlüssel hängt am **Relay-Passwort**. Er liegt, mit dem
  Passwort verschlüsselt, auf dem Server. Auf einem neuen Gerät fragt circle einmal
  nach dem Relay-Passwort. Darum gilt in Relay eine strenge Passwortregel:
  mindestens 12 Zeichen mit Klein- und Großbuchstaben, Ziffer und Sonderzeichen.
- **Zu zweit und in Gruppen** (bis 32): umbenennen, Leute dazuholen, austreten.
- **Status als Ring ums Profilbild:**
  - grau: offline
  - grün: aktiv
  - orange: abwesend (Seite im Hintergrund oder 5 Minuten nichts getan)
  - rot: „nicht stören“

  „Nicht stören“ schaltet man mit einem Klick auf die Glocke ein. Es stellt auf
  allen eigenen Geräten Ton und Benachrichtigungen ab.
- **Was man erwartet:** ungelesene Nachrichten, „gesehen“, wer gerade schreibt,
  eigene Nachrichten für alle löschen, Links, Ton, Emoji.
- **Benachrichtigungen per Web Push:** Der Text bleibt verschlüsselt. Der Server
  schickt nur „Nachricht von Oma in Familie“; das Gerät holt die Nachricht und
  öffnet sie selbst.
- **Kaum Abhängigkeiten:** Alles kommt vom eigenen Server, nichts von fremden.

<p align="center"><img src="doc/screenshots/phone-de.png" width="300" alt="circle auf dem Telefon im dunklen Modus: ein Gruppenchat"></p>

## Was Relay beisteuert

| | |
|---|---|
| Konten | alle Relay-Nutzer sind im Chat; gesperrte und gelöschte verschwinden sofort |
| Handle | jeder Relay-Nutzer hat eins (6 Zeichen); im Chat stehen nur Handles, nie Anmeldenamen |
| Namen und Profilbilder | aus Relay, geändert wird dort |
| Anmeldung | Relays Sitzung; Abmelden in Relay nimmt auch den Chat-Schlüssel vom Gerät |
| Passwort | Relays Passwort öffnet den Schlüssel; ein Wechsel in Relay packt ihn um, der Verlauf bleibt |

Setzt ein Admin ein Passwort zurück, ist der alte Schlüssel verloren: Ohne das alte
Passwort kann ihn niemand öffnen. Bei der nächsten Anmeldung entsteht ein neuer, und
ältere Nachrichten sind für dieses Konto nicht mehr lesbar.

## Dokumentation

| | |
|---|---|
| **[Betrieb](doc/hosting.de.md)** | wie Relay und circle zusammenhängen, Einstellungen, Reverse-Proxy, Daten |
| **[Entwicklung](doc/development.de.md)** | Aufbau, Grundsätze, Verschlüsselung im Detail, Sprachen, Tests |

## Lizenz

MIT – siehe [LICENSE](LICENSE).

Aufbau und Grundsätze stammen aus [Ho!!](https://github.com/db0x/Ho).

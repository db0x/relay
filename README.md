# Relay

[![platform](https://img.shields.io/badge/platform-docker-2496ED?style=flat-square&logo=docker&logoColor=white)](docker-compose.yml)
[![License](https://img.shields.io/badge/License-AGPL_v3-blue?style=flat-square)](LICENSE)
[![editor](https://img.shields.io/badge/editor-Euro--Office-003399?style=flat-square)](https://github.com/Euro-Office/DocumentServer)
[![E2E Tests](https://img.shields.io/github/actions/workflow/status/db0x/relay/e2e.yml?branch=main&style=flat-square&logo=github&label=E2E%20Tests)](https://github.com/db0x/relay/actions/workflows/e2e.yml)

Family document server for the home network: Euro-Office editor in the browser,
multiple users with login, per-user files and sharing between users. Auto-save
to disk, JWT-secured between backend and DocumentServer.

The name matches its sister project **Voltage** (desktop shell): Relay switches
through and passes things on — documents between family members.

## Components

- **documentserver** — Euro-Office DocumentServer (editor engine), port `5000`.
- **backend** — small Node.js/Express service: login, file list,
  upload/download, WOPI-style integration (signed file links + JWT config +
  callback) and the file API. Web UI on port `5001`. Split by domain:
  - `app.js` — Express setup, middleware, router mounting
  - `config.js` — environment variables and constants
  - `storage.js` — path safety & filesystem (user isolation)
  - `access.js` — central authorization (`accessFor`)
  - `routes/auth.js` — login/logout/password (+ `loginRequired`)
  - `routes/admin.js` — user management (admins only)
  - `routes/api.js` — session-authenticated file API for Voltage incl. forcesave
  - `routes/browse.js` — home page, file/folder actions, shares
  - `routes/editor.js` — Euro-Office: `/edit`, signed `/files` links, `/callback`
  - `circle.js` / `internal.js` — the messenger behind `/circle/` (proxy) and
    its internal interface (user list, password check; port 5002, Docker
    network only)
  - `db.js`/`users.js`/`shares.js` (SQLite), `manage.js` (CLI),
    `views/` (EJS templates), `blank/` (empty Office templates for "New file")
- **documents/** — the files live **directly on local disk** here, one
  subfolder per user (`documents/<username>/`) with arbitrary nested folders
  inside. Everyone sees only their own files and the ones shared with them;
  files placed directly in `documents/` are invisible.
- **circle** — the messenger (see "Chat" below), no published port; reachable
  only through the backend at `/circle/`.
- **state/** — database (`users.db`: hashed passwords, sessions, shares) and
  `state/circle/` (the messenger's encrypted messages and keys).

## First start

1. Copy `.env.example` to `.env`, set `SERVER_HOST` to this machine's LAN
   address and roll all four secrets (`openssl rand -hex 32`).
   Optionally set `INSTANCE_NAME` — that name appears in the UI instead of
   "Relay" (page title, header, login).
   Optionally set `BASE_PATH` (e.g. `/relay`) to serve Relay under a sub-path
   behind a reverse proxy, e.g. `http://moria/relay` — see
   `deploy/nginx-relay.conf.example`. All UI links, redirects and the file API
   then live under that prefix (API base becomes `<host>/relay/api/files`).
   The DocumentServer is reachable directly on port `5000` by default; to put
   it behind nginx as well (`PUBLIC_DS_URL=http://moria/ds`, only port 80
   exposed via `BIND_ADDR=127.0.0.1`), see the same example file.
   Without nginx, `DS_DURCHREICHEN=1` lets Relay serve the DocumentServer
   itself under `/ds` (same origin as Relay, WebSockets included).
2. `docker compose up -d --build`
3. On the very first start with an empty user database, Relay creates the
   admin account **`admin` with a random one-time password** and prints it
   once into the container log:
   ```bash
   docker compose logs backend | grep -A2 "Einmal-Passwort"
   ```
   (Set `ADMIN_PASSWORD` in `.env` beforehand to choose it yourself.)
4. Browser (any device on the LAN): `http://<SERVER_HOST>:5001` — log in as
   `admin` with that password. Relay then **requires** a new password before
   anything else is reachable. Afterwards create the first users via
   menu → "Nutzerverwaltung" (user management).

For an installation reachable from the internet, use
`deploy/nginx-relay-tls.conf.example` — it needs `BIND_ADDR=127.0.0.1` and
`TRUST_PROXY=1` in addition to the settings above.

Alternatively, users can still be created via CLI (prompts for the password
interactively):
```bash
docker compose exec backend node manage.js add thomas "Thomas"
```

## User management

**Admins** can create new users in the UI (menu → "Nutzerverwaltung"),
optionally with admin rights right away, grant or revoke admin rights for
other users, **lock/unlock** users, and **delete** users including all their
data (files, shares in both directions, avatar, profile — irreversible;
admins must have their rights revoked first, you cannot delete yourself). Locked means: no login, running
browser sessions end immediately, and with them the file API (Voltage); the
user's files and shares remain untouched.
You cannot revoke your own admin rights and you cannot lock yourself —
this prevents locking yourself out; the CLI is the fallback.
Admin and lock are mutually exclusive: admins cannot be locked (revoke the
rights first), locked users cannot become admins (unlock first) — this also
applies in the CLI.

Every row carries **one kebab menu** with the actions that apply to that user
(same pattern as a file row). Side by side they were up to five buttons that
ran out of the dialog and became unreachable; in a menu the width no longer
matters and further per-user settings fit without a rebuild. "Bibliothek" is
the one entry that also exists for your own account and for admins — see
[Shared library](#shared-library-videos-read-only).

If there are no users at all (fresh installation), Relay automatically
creates **`admin`/`admin`** as an admin on startup; after the first login,
a notice reminds you to change the password.

CLI commands (inside the running container):

```bash
docker compose exec backend node manage.js add <name> "<display name>"
docker compose exec backend node manage.js list                # [admin] marks admins
docker compose exec backend node manage.js passwd <name>
docker compose exec backend node manage.js admin <name> on|off
docker compose exec backend node manage.js lock <name> on|off
docker compose exec backend node manage.js del <name>
```

Every user can change their own password, display name and an **optional
e-mail address** on the home page (menu → "Mein Konto"; password needs old +
2× new and must pass the password rule, see "Chat"; the e-mail is format-checked client- and server-side, leaving it
empty removes it). `manage.js passwd` remains the emergency path in case
someone forgot their password.

## Avatars

Every user can upload a profile picture (menu → "Mein Konto", pencil button
on the picture; PNG/JPEG/WebP, resized server-side to 128×128 via sharp). It shows up next to the user name
on the home page and inside the editor: header, co-editing cursors, comments
and version history. Storage is one file per user in `state/avatars/`
(no DB column — file existence is the truth; deleted with the user).
The editor loads the images via **HMAC-signed URLs** (like the `/files`
links), because the editor iframe may run on a different origin where
session cookies are not sent; the other users' avatars are answered from
the embedded user list via the `onRequestUsers` API event.

## Editing documents (a window, not a page change)

Clicking a document name opens Euro-Office **inside Relay**, in a window of the
desktop — draggable, minimizable, resizable, and switchable to full screen. Before this, it was a full-page
navigation: the desktop, note icons, open windows and the chat were all gone
for the duration of the edit. Now the page never unloads, so chat messages and
the bell keep arriving while you work, and
closing the document puts you back exactly where you were.

The window's content is an **iframe on the very same `/edit/...` page** that
existed before. That is deliberate: the whole Euro-Office side (the JWT-signed
config, the load-hang watchdog, the editor theme, co-editing avatars) stays in
one place — `views/edit.ejs` + `public/js/edit.js`. Only the frame around it is
new (`views/partials/editor-window.ejs`, `public/js/files/editor-view.js`).

It follows the same window pattern as the file list, the note board and the
chat, so **resizing lives in `core/window.js` and every window got it at once**
— grab the corner at the bottom right. Position *and* size are remembered per
user (`desktop_layout.x/y/w/h`). One thing is different here: this window has
no permanent content, so without an open document it stays collapsed and its
topbar switch is hidden — there would be nothing to bring back. Minimizing
keeps the document open (the DocumentServer session lives on); closing saves
and ends it.

Two consequences worth knowing:

- **Relay now allows itself to be embedded by itself**: the CSP says
  `frame-ancestors 'self'` instead of `'none'`, and `X-Frame-Options` is
  `SAMEORIGIN`. A *foreign* origin still cannot embed Relay, which is what the
  clickjacking protection is actually about.
- **Closing forces a save.** Tearing the iframe out would end the
  DocumentServer session abruptly, and it keeps its save window open for a few
  seconds — the last edits could be lost. So closing first posts to
  `/forcesave/<owner>/<path>` (session-authenticated, permission checked) and
  only then drops the frame. It gives up after 5 seconds: an editor that refuses
  to close would be the worse failure, and the DocumentServer's own grace
  period still catches the changes.

The full-page route `/edit/...` stays: Voltage opens it that way, direct links
keep working, and the window's title bar has an "open in its own tab" button.
Ctrl/Cmd-click on a document name still opens a new tab as usual.

### `?neu=<ext>` — straight into the create dialog

The index page opens the create dialog for that file type when the address carries
`?neu=docx|xlsx|pptx`, then removes the marker again. It exists for a Voltage app that owns exactly
one file type and was started without a document: there, "a new one of these" is the only sensible
reading, and sending the user through a file list first would be a detour. A file created that way
opens **full-page** in the editor rather than in the desktop's drawn window (the hidden `ganzseitig`
field decides). An extension Relay has no blank for — `pdf` — opens nothing.

Because such a launch is also the first one, `loginRequired` passes the whole `originalUrl` as
`?next=`: without the query the deep link would be lost exactly when the login is still pending.

### Inside the Voltage runtime, a document can get a real window

Relay's window manager is drawn inside the page. In a browser tab that is the
right answer — there is nothing else. Inside the Voltage desktop app it
simulates something the machine already has, so there a document can open as
**its own application window** — pointed at `/edit/<owner>/<path>` and already
signed in through the shared app profile.

Relay notices the runtime through `window.voltage`, which Voltage's preload
exposes only for apps that load its relay plugin — see
[`public/js/core/voltage.js`](backend/public/js/core/voltage.js). Deliberately
not via the User-Agent: that string ends up in logs and third-party analytics,
and a marker there would be a statement about the user. In every ordinary
browser the property is absent and nothing changes.

Relay offers every document address to the runtime and follows its answer;
WHICH kinds actually leave is configured over there, per document family
(PDF / text / spreadsheet / presentation), not here. Either way exactly one
window holds a document — there or here, never both. If the runtime reports
that it opened nothing, the click falls back to the in-page window, which is
also what happens when nothing is configured.

## Document language for new files

The "New file" dialog offers a language picker (default: German) that sets
the **document language** of the fresh file — spellcheck works right away.
The list covers the DocumentServer's dictionary languages; the language is
patched into the copied blank template (docx/pptx) at creation time.
**Admins** can hide languages from the picker via menu → "Einstellungen"
(stored in the `settings` table in `users.db`); the German default cannot
be hidden and unknown/hidden codes are rejected server-side.

## Folders

Every user can create subfolders in their own area ("Neuer Ordner" in the
toolbar) and navigate into them by clicking (the breadcrumb bar leads back).
New files and uploads land in the currently open folder.

- **List or tiles** — the switch next to "Upload" shows a folder as tiles with a
  preview: the first page of a PDF or the picture itself, the type icon for
  everything else. Remembered per user and folder, like the sorting. Previews
  are drawn on first sight (`vorschau.js`, `pdftoppm` with limited memory and
  time) and kept in `SCRATCH_DIR/.vorschau`, outside the backup; they go with
  their file and after 60 days without use.
- **Move** — the arrow icon in a file row moves one of your own files into
  another folder (or back to the top level). Existing shares of the file
  move along with it.
- **Delete only when empty** — a folder with content must be emptied first.
- **Folders cannot be shared** — only individual files are shareable; they
  appear at the recipient's top level with their path shown.

File rows carry a type icon derived from `DOCTYPE` (so it stays in sync when a
format is added there) plus notes, images and videos. Anything Relay does not
recognise — `.iso`, `.zip`, a name without an extension — gets the neutral
`unknown.svg` rather than the text-document icon, which used to claim a type
that was not there. The same rule runs in the browser for document links inside
notes (`iconFuer` in `js/notes/doclinks.js`).

## PDF

PDFs can be uploaded (and shared) like any other file and open in the
Euro-Office **PDF viewer** — always read-only (download and print allowed, no
editing, no save callback), regardless of share permissions. Creating and
editing remain limited to the office formats.

## Notes

Markdown notes with their own editor — the first feature that does not use
Euro-Office. The note icon in the toolbar opens a modal editor (90% of the
viewport): **CodeMirror 5** with markdown syntax highlighting on the left,
a **live HTML preview** (50/50 split) on the right, rendered by **marked**,
sanitized with **DOMPurify** (shared notes must not inject script) and with
**highlight.js** for fenced code blocks; parser errors show up in a status
line. All four libraries are served locally from `public/vendor/` — the
LAN server must not depend on a CDN. The files are not in the repository:
the image build takes them from `backend/browserlibs` (versions in its
lockfile, watched by Dependabot). The editor is prefilled with `# Titel`. Saving stores
the note as `{uuid}-{title}.md` in the user's **Notizen** folder (created on
demand); the title is the first line (leading `#` stripped). Lists and
dialogs show only the title — never the UUID (underscores render as spaces).
Clicking a note reopens the editor; if the owner changes the title line, the
file is renamed (UUID stays, shares move along). Shared notes open read-only
("Nur lesen") or editable ("Bearbeiten") accordingly. Otherwise notes are
normal files: share, move, delete, download and sync API all work unchanged.

## Text files

Plain text (json, txt, xml, yaml, scripts, … — decided by MIME type plus two
short lists in `backend/texttypen.js`) opens in its own editor dialog, a
CodeMirror without preview. Ctrl+S saves without leaving the dialog. Line
endings, BOM and Windows-1252 encoding of a file are preserved; if the file
was changed elsewhere in the meantime, saving warns first. Library files and
read-only shares open read-only. `csv` stays a spreadsheet, `md` stays a note;
files over 2 MB or with binary content fall back to the previous behaviour.

## Shares

Every user can share their own files with other users — via the share icon
in the file row. The permission is chosen per user:

- **Edit** — real live co-editing (both in the same Euro-Office document).
- **Read-only** — the editor opens in view mode, download allowed, saving not.

Shared files appear in the recipient's list, labeled "von *owner*" (from
*owner*). Sharing is **by reference**: the file physically stays in the
owner's folder, there is no copy.

- Revoke shares: same share icon → "entziehen" (revoke).
- **Only the owner may delete**; deleting a file removes all of its shares.
- If a user is deleted (`manage.js del`), their shares disappear as well.
- The **file API stays owner-scoped** — via `/api/files`, a session sees only
  its own files, never shared ones.

This is enforced server-side in `accessFor()` (access.js) on all browser
routes (`/edit`, `/download`, `/delete`); read-only mode is additionally baked
into the **JWT-signed** Euro-Office config and cannot be tampered with
client-side.

## Chat (circle, end-to-end encrypted)

Relay's messenger is **circle**, which lives in [`circle/`](circle/readme.md).
It runs as its own container next to the backend and exists **only behind
Relay**: Relay proxies `/circle/*` (HTTP and WebSocket, `backend/circle.js`) and
is the identity. circle has no accounts, login or account tool of its own.

- **The chat window is Relay's own.** It sits on the desktop like the other
  windows, toggled in the topbar, with an unread counter on the button
  (`backend/public/js/chat/*`). Encryption happens there in the browser
  (`js/chat/crypto.js`, ML-KEM bundled in `public/vendor/ml-kem.js`); circle
  only sees ciphertext. On a phone it follows Relay's mobile mode: list or
  conversation, one at a time.
- **Notifications** come by Web Push through Relay's service worker
  (`BASE/sw.js`, push only: no cache, no request interception). A tap opens
  Relay with that chat. circle's own page under `/circle/` is on its way out.
- **Optional background pattern** behind the conversation: a switch in the chat
  settings, off by default and remembered per device (browser and Android app).
  `public/img/chat-muster.svg` is only the stencil, the colour comes from the
  light or dark theme (`.chat-muster` in `css/index.css`, `chatPattern()` in the app).
- **Accounts come from Relay.** Every Relay user is in the chat and has a
  **handle** (6 characters, `users.handle`). On the wire only handles appear,
  never login names. Names and avatars come from Relay too; locking or deleting
  a user in Relay throws them out at once.
- **End-to-end encryption:** X25519 *and* ML-KEM-768 per message and member,
  like Signal's PQXDH. The private keys are wrapped with the **Relay password**
  (PBKDF2, 600k rounds, random salt) and stored by circle. Details are in
  [circle/doc/development.de.md](circle/doc/development.de.md).
- **Files.** Images and other files are encrypted in the browser with a key of
  their own, which travels inside the message. Every participant gets a copy of
  the ciphertext in their own directory (`documents/<user>/.chat/<id>.enc`; hard
  links, so it takes the space once), up to `MAX_UPLOAD_MB`. In "Dateien" they
  appear as the folder **Chat**, readable only while the chat key is open in this
  browser. They cannot be shared, moved or renamed and are treated like the
  message that carries them: deleting it deletes the file for everyone, and it
  expires with it (`CIRCLE_KEEP_DAYS`). Search does not find them.
  A file can carry a caption (up to 1000 characters), encrypted like the rest: text
  typed along with an attachment becomes the caption of the first file.
- **Quotes and reactions.** Members can answer a message with a quote and react
  to it with one emoji each. Both are end-to-end encrypted too: circle sees that
  someone reacted to a message, not with what. Reactions send no notification.
- **Opening documents breaks the encryption for that moment.** Images, video,
  audio and plain text open in the browser. Euro-Office runs on the server, so
  clicking a PDF, Word, Excel or PowerPoint file sends it there **decrypted**: as a
  read-only copy in the scratch area (outside `documents/`, not backed up),
  removed a minute after the editor closes, by the janitor after 12 hours at the
  latest. The DocumentServer keeps its own cache for about a day. "Copy to my
  files" creates an ordinary, unencrypted file that can be edited.
- **Password rule.** Because the password guards that key, Relay enforces a
  rule everywhere (`backend/passwortregel.js`): at least 12 characters, with
  lower and upper case, a digit and a special character, and not containing
  the login name. Older, weaker passwords must be changed at the next login;
  until then the chat stays closed. The exception is the bootstrap admin's
  `ADMIN_PASSWORD`.
- **Password change.** Changing the password in the account dialog carries the
  key over: the browser rewraps it and Relay hands it to circle.
- **Password reset.** An admin reset (or `manage.js passwd`) increments
  `key_epoch`, and circle drops the key. Older messages are then lost for that
  account; nobody can rewrap without the old password.
- **Logging out** removes the key and the service worker from the device.
- **Switching it on.** Set `CIRCLE_SECRET` in `.env`. Without it there is no
  chat window and `/circle/` answers 404.
- **HTTPS (or localhost) is required**, because browsers offer the crypto only
  on a secure origin. The reverse proxy must pass WebSocket upgrades through
  (see `deploy/nginx-relay*.conf.example`).

How Relay and circle talk to each other, plus settings and data, is described
in [circle/doc/hosting.de.md](circle/doc/hosting.de.md).

## Shared library (videos, read-only)

Beside the per-user folders, Relay can show a **library that belongs to the
server** — typically a video collection on a NAS. Set `SHARED_LIB` in the
`.env` to the host path; docker-compose mounts it **read-only** (`:ro`) at
`/data/library`. Empty = no library at all.

- **Granting access** — an admin opens "Nutzerverwaltung" → per-user row menu →
  **Bibliothek**: the library's folder **tree**, indented, with a checkbox on
  every node. Folders can be granted at **any level** — all of `Doku` plus a
  single subfolder out of `fsk6`. A grant covers everything below it, so
  subfolders of a checked node are shown ticked and disabled, and a grant
  already covered by one further up is dropped on save (`nurWurzeln`). Unlike
  shares, admins can be granted access too — the library belongs to the
  server, not to a user. The tree **collapses**: it opens showing only the top
  level plus the paths leading to grants already given, so a real collection
  stays workable; a collapsed folder whose subtree contains a grant highlights
  its caret, and "Alle aufklappen" opens everything at once. Coverage is
  computed independently of what is folded away — a collapsed subtree is
  covered by a checked ancestor just the same. The tree is capped (500 nodes,
  6 levels) and cached for 60 s; the cap also bounds a symlink pointing at one
  of its own ancestors.
- **Display name** — every granted folder can get a name of its own, next to
  its checkbox: the user sees "Filme ab 6" where the filesystem says `fsk6`.
  The name belongs to the **grant, not the folder** (column `label` on
  `library_access`), so two users can see the same folder under different
  names — and renaming for one changes nothing for the other. Empty (or equal
  to the folder name) stores NULL and falls back to the filesystem name. The
  name is what shows in the file list, in the breadcrumb, and in search — both
  as the hit label and inside its "Bibliothek · …" hint, so the filesystem
  name does not leak back in through the side door. For the same reason the
  list badge drops its origin hint once a name is set.
- **In the file list** — a granted folder is also the **entry point**: it shows
  up at the top level next to the user's own folders, with a purple folder icon
  and a "Bibliothek" badge that names its place in the library when it is
  nested ("Bibliothek · fsk6") — two grants may share a name. Navigating uses
  the same `?p=` parameter with a `lib:` marker (`?p=lib:Filme/2024`), so
  breadcrumbs, sorting and the AJAX folder navigation work unchanged.
  Breadcrumbs stop at the granted folder: a crumb above it would be a dead
  click, the user has no access there.
- **Read-only, really** — there is no route that writes into the library:
  no upload, no new folder, no move, no rename, no delete. The `:ro` mount
  enforces it a second time at the kernel level.
- **Videos** play in a dialog with the browser's built-in `<video>` — no extra
  library. `res.sendFile` answers range requests, so seeking works. Formats
  come from the `VIDEO_TYPES` whitelist (mp4/m4v, webm, ogv, mov, mkv, avi);
  whether mkv/avi actually play depends on the codec, and the dialog falls back
  to a download hint when the browser cannot. **Audio is a separate question
  from video**: browsers decode no Dolby Digital (AC-3/E-AC-3), DTS or TrueHD,
  which is what most movie rips carry. The picture then plays and there is
  simply no sound — and nothing to switch on, because without a decodable track
  the player hides its volume control. The dialog detects that (decoded audio
  bytes stay 0 while video bytes climb; `mozHasAudio` on Firefox, and nothing
  is claimed where neither is available) and says so instead of leaving people
  hunting for a control that is not there. Two samples, not one, and the notice
  is **revocable**: a big file served for the first time sits in no cache and
  its audio decoder can start late, which produced two false alarms during
  testing. The second sample additionally requires the *video* byte count to
  have grown — that separates "still loading" from "decoding but silent"
  (verified on a throttled connection) — and if audio starts after all, the
  notice takes itself back. Measured on two real files: AC-3 →
  video 515463 bytes / audio 0, the same movie with AAC → audio 83757.
- **Retrofitting sound** — where the server can tell (a library video, probed
  with `ffprobe`), the notice carries a **"Ton nachrüsten"** button instead of
  just an explanation. Relay then builds a one-off copy with AAC audio
  (`transcode.js`): the **picture is copied, not re-encoded**, so it costs
  little more than reading and writing — measured 9.5 s for 3 minutes of film,
  about 5 minutes for a 96-minute one. The film keeps playing (silently) while
  that runs; when it is done the source is swapped and playback resumes at the
  same second. **Seeking survives**, and that is the whole reason for building
  a file instead of streaming a live conversion: a running conversion cannot
  answer byte-range requests, a finished file can. One conversion at a time
  (a queue); the copies live in `LIB_CACHE` (`/data/cache`), capped by
  `LIB_CACHE_MB` with the oldest dropped first — scratch space, outside the
  backup by construction, and roughly the size of the original per film. The dialog header has a
  **window-size toggle**: it drops its own frame and hands the whole browser
  window to the player (aspect ratio kept — this is *not* the player's own
  fullscreen, which additionally hides the browser's own chrome). In that mode
  the title bar slides out of the way and comes back when the pointer reaches
  the top edge (a 64px hover strip in front of it, plus the bar itself, so
  there is no gap to flicker in). In normal size the dialog can be **dragged
  larger** at the grip in its bottom-right corner; the size is remembered. Playback starts on its own; the click on
  the file name is the user gesture browsers require for sound, and a refused
  start is caught so the play button simply stays put. **Escape while
  fullscreen belongs to the browser** — the global handler in `core/dialogs.js`
  bails out when `document.fullscreenElement` is set; without that, one key
  press left the viewer inside fullscreen in front of a black frame, because
  closing the dialog also strips the video source. Everything else in the
  library can be downloaded; images open the existing preview dialog.
- **Documents, spreadsheets, presentations and PDFs open in Euro-Office**, in
  **view mode**, via `/edit/~lib/*` — below `/edit/`, because Voltage gives only those
  addresses a window of their own, and with a tilde, because "lib" would be a
  valid username. `/lib/edit/*` still works for old links. The config carries `edit:false`, `mode:"view"` and, deliberately, **no
  `callbackUrl`**: without one the DocumentServer has no way to write anything
  back (the mount is read-only anyway, so a write would fail regardless). The
  DocumentServer fetches the file from `/lib/files/*` under its own HMAC
  signature (namespaced `lib:`, so a library link can never pass as a user-file
  link), served as an attachment with nosniff; that route additionally
  re-checks the path stays inside the library. The participant list stays
  empty — nothing is co-edited here, so no names end up in the page source.
  Anything else (`.zip`, a stray `.md`, …) still downloads.
- **Search** covers the library too: the app-menu search finds granted folders
  (jump into them) and their files (play/download), labeled "Bibliothek · path".
  The index per top-level folder is cached for 60 s — search runs on every
  keystroke and a media collection on a network share is expensive to walk.
  The `@`-mention list in the note editor asks with `lib=0` and leaves the
  library out: its links are owner + path, and a library file has no owner.
- Videos in a user's **own** folder (they can only get there via the file API —
  the upload dialog does not offer video formats) behave the same way.

**The library is never backed up.** "Backup ausführen" mirrors `documents/`
and `state/`; the library is a separate mount outside both, so rsync never
sees it — it is the server's, read-only, and backed up on its own level (NAS).
A symlink in a user folder does not change that either: `rsync -a` copies
symlinks as symlinks, not their target. The one configuration that *would*
break this is a `SHARED_LIB` pointing **inside** `DOCUMENTS_DIR` — the same
collection then sits in the middle of the user tree and is an ordinary folder
to rsync. `library.insideDocs()` detects it (same device + inode, which a bind
mount preserves), the backup excludes it, and the log tells the admin it
happened. What *does* get backed up is the grants table including display
names — without it a restore would lose who may see what.

**What a library file needs to stream**: browsers play neither Dolby Digital /
DTS / TrueHD audio nor MPEG-2 video, and a DVD-era collection is full of both.
Relay never transcodes on playback — a file streams only if its video is
H.264, VP8, VP9, AV1 or Theora **and** at least one audio track is AAC, MP3,
Opus, Vorbis, FLAC or PCM. The audio-only case has a button in the player
(`transcode.js`, above); a wrong *video* codec cannot be fixed at playback
time and has to be converted in the files themselves, which is a maintenance
job on the collection and not part of Relay.

Path safety here deliberately does **not** use `secureFilename`: library names
are not Relay's own and may contain umlauts, spaces and brackets. Instead
`library.js` rejects path tricks (`..`, backslash, NUL) and resolves the path
(`realpath`), verifying it stays below the resolved library root — so a symlink
inside the library cannot lead out of it.

## File API (session auth)

For the Voltage desktop client. Authentication is the **login session** — the
same cookie the web UI uses; there is no separate credential. Each session only
sees its own user folder. Admin accounts are excluded: a management account
gets no sync interface.

There used to be a per-user **API token** here. It is gone, deliberately. A
token was an unlimited full-account credential (via `/edit/<file>` it could
even be turned into a session), it had to sit in plaintext on every client that
used it, and it could only be revoked for *all* clients at once — so in
practice it never was. A session does all of that better: it expires, it is
stored individually (`sessionstore.js`) and it can be ended per device
("überall abmelden").

Existing databases are migrated on first start: the `api_token` column is
dropped (the table is rebuilt — SQLite cannot drop a `UNIQUE` column). Any
client still holding a token stops working and needs to log in instead.

Because the API is now cookie-authenticated, it is **no longer exempt from the
CSRF check**. Changing calls (`PUT`, `POST`, `DELETE`) must carry the proof as
an `X-CSRF-Token` header; `GET` is unaffected. Clients fetch the value once via
`GET /api/session`, which answers `{ user, csrf }` — a foreign page cannot read
that response (no CORS, and the cookie is `SameSite=Lax`).

| Method   | Path                       | Purpose                                       |
|----------|----------------------------|-----------------------------------------------|
| `GET`    | `/api/session`             | Who am I + CSRF proof (JSON)                  |
| `GET`    | `/api/files`               | File list, top level (JSON, flat names)       |
| `GET`    | `/api/files?recursive=1`   | File list, recursive (relative paths)         |
| `PUT`    | `/api/files/<path>`        | Upload/overwrite (raw body)                   |
| `GET`    | `/api/files/<path>`        | Download                                      |
| `DELETE` | `/api/files/<path>`        | Delete                                        |

`<path>` may contain subfolders (`taxes/2026.xlsx`); `PUT` creates missing
folders automatically. Without `?recursive=1` the list behaves as it did
before folder support (top level only) — Voltage relies on that. Empty folders
do not appear in the API.

### Scratch area: documents relay does not own

Voltage can also open a document that lives on the **local disk** and has no
place in relay at all. Editing it still requires an upload, because Euro-Office
opens a URL, not a file — but such a copy must not become a second document.
It therefore goes to a **scratch area** with its own root (`SCRATCH_DIR`,
default `/data/scratch`), next to `documents/` rather than inside it. That
single decision is what keeps it out of everything: the file list, the search,
the used-space figure and the backup all read `DOCS/` and `STATE_DIR/` and
never see this path. Nothing here can be shared, moved or renamed either —
there is no route for it.

| Method   | Path                              | Purpose                                             |
|----------|-----------------------------------|-----------------------------------------------------|
| `POST`   | `/api/scratch?name=<basename>`    | Hand a local file up (raw body) → `{ id, name, bytes, edit }` |
| `GET`    | `/api/scratch/<id>`               | Download the current state (the client's sync-back) |
| `DELETE` | `/api/scratch/<id>`               | Drop the copy; idempotent                           |
| `POST`   | `/api/scratch/<id>/forcesave`     | Save the open editor session now                    |
| `GET`    | `/scratch/edit/<id>`              | The editor page for a scratch copy                  |

The `id` is issued by the server and random: the name is only a title and the
source of the extension, never the address — two `brief.docx` open at once from
different folders would otherwise overwrite each other. A copy belongs to the
user who created it; for anyone else it does not exist (404).

**It is cleaned up twice.** The client deletes the copy once the last sync is
through, and a janitor removes anything older than **12 hours** (hourly, plus
once at startup — `scratch.js`). The second one is not optional: a crashed
client, a dropped network or a machine that simply goes to sleep would
otherwise leave the copy behind for good, which is the very thing the scratch
area exists to prevent.

Which route a document takes is the **client's** decision, and only the client
can make it: only it knows whether the file came from relay or from the local
disk. Voltage compares content by md5 first — a file already in relay keeps
using `/api/files` and is never deleted.

Trying it with `curl` means carrying the session cookie — log in once into a
cookie jar, read the CSRF proof from `/api/session`, then use both:

```bash
ROOT=http://localhost:5001
CSRF=$(curl -s -c jar -b jar $ROOT/login | grep -o 'name="_csrf" value="[^"]*"' | cut -d'"' -f4)
curl -s -c jar -b jar -d "username=thomas&password=***&_csrf=$CSRF" $ROOT/login

CSRF=$(curl -s -b jar -c jar $ROOT/api/session | grep -o '"csrf":"[^"]*"' | cut -d'"' -f4)
BASE=$ROOT/api/files
curl -b jar -c jar $BASE                                              # list
curl -b jar -c jar -T letter.docx -H "X-CSRF-Token: $CSRF" $BASE/letter.docx   # upload
curl -b jar -c jar -o letter.docx $BASE/letter.docx                   # download
curl -b jar -c jar -X DELETE -H "X-CSRF-Token: $CSRF" $BASE/letter.docx        # delete
```

## Operations

```bash
docker compose logs -f backend          # shows saves (callback)
docker compose ps                        # status
docker compose down                      # stop (data survives in volumes/folders)
docker compose up -d                      # start
```

Documents live in `./documents/`, the user database in `./state/` — both
locations are configurable via `DOCUMENTS_DIR` / `STATE_DIR` in `.env`
(e.g. `/srv/relay/documents` on a server), so `docker-compose.yml` never
needs local edits. DocumentServer data (DB, cache) lives in the Docker
volumes `ds_db`, `ds_lib`, `ds_data` and survives restarts.

**Backup**: set `BACKUP` in `.env` to a host directory; it's mounted into the
backend container at `/data/backup`. Admins get a "Backup" entry in the
menu with a single "Backup ausführen" action, which mirrors `documents/`
and `state/` into it via `rsync -a --delete` (the backup directory always
matches the current state — nothing removed at the source stays in the
backup either).

## Tests

End-to-end tests (Playwright) live in `tests/` and cover **Relay's own layer**
— login/session, user management and sharing — deliberately *not* Euro-Office
itself. They build the backend image and run it as a throwaway container with
an empty database, so no DocumentServer and no secrets are needed:

```bash
cd tests
npm install
npm test                                  # builds the image, runs, cleans up
npx playwright test sharing.spec.js       # single file
npx playwright test --headed              # watch it click
```

Useful environment variables:

| Variable | Effect |
| --- | --- |
| `RELAY_TEST_PORT` | host port of the throwaway container (default `5998`) |
| `RELAY_TEST_BASE_URL` | test an already running instance instead of starting a container |
| `RELAY_TEST_CHROMIUM` | path to an existing Chromium (skips Playwright's own download) |
| `RELAY_TEST_KEEP=1` | keep the container after the run (to inspect logs/database) |

Besides the happy paths, the suite asserts the **authorization rules** —
a user cannot reach another user's file by URL, a recipient cannot delete a
shared file, a non-admin cannot reach the admin routes. These checks bypass
the UI (`page.request`) so they verify the server, not just a hidden button.
CI runs the same suite on every push (`.github/workflows/e2e.yml`).

The suite starts **circle** next to the backend (own Docker network, as in
`docker-compose.yml`). `circle.spec.js` covers access, the chat window
(counter, read only when visible), a password change and logout;
`chat-dateien.spec.js` covers files in the chat, `chat-reaktionen.spec.js`
quotes and reactions. Test users
get passwords that pass the password rule (`STARTPASSWORT` in
`tests/helpers/relay.js`). circle's own unit and server tests live in
`circle/test` (`.github/workflows/circle.yml`); locally without Node 24:
`docker run --rm --entrypoint npm relay-circle test`.

## Security / status

- **Login** (session cookie, valid 90 days) protects all browser routes
  (`/`, `/edit`, `/upload`, `/download`). Passwords hashed in `state/users.db`.
- The logged-in user appears in the editor — co-editing shows real names.
- **JWT active** between backend and DocumentServer (`JWT_SECRET`); tampered
  configs/callbacks are rejected.
- **Signed `/files` links** (`FILE_SECRET`, valid 12h) — the DocumentServer
  can only fetch files via URLs issued by the backend. That's why `/files` and
  `/callback` need **no** login cookie. The owner is part of the signature —
  a link never opens another user's files.
- The **file API runs on the login session**, not on a separate token — no
  long-lived credential has to live on a client. It is therefore covered by the
  CSRF check like every form.
- **`frame-ancestors 'self'`** (not `'none'`): Relay embeds its own editor page
  in a dialog. Foreign origins still cannot embed Relay.
- **Chat messages are end-to-end encrypted** — circle stores ciphertext only
  and cannot read them (see "Chat" above). Requires HTTPS/localhost. Relay
  proves its requests to circle with `CIRCLE_SECRET` and strips any
  `X-Circle-*` headers a browser sends; the WebSocket is accepted only from
  Relay's own origin.
- Secrets in `.env` are sensitive — don't share them, don't commit them.
- Intended for the **home network** only: no TLS, no protection against
  brute force from the internet. Exposing it externally would require a
  reverse proxy with HTTPS in front.

## Important implementation details (do not "clean up")

- `documentserver/local.json` is **copied into the image via the Dockerfile**,
  NOT mounted. A single-file bind mount would prevent the startup script from
  writing into it via `json -I` (temp + `mv`) → broken secrets.
- `local.json` deliberately contains the **complete `token`/`secret`
  skeleton**. The `json` tool does not create missing intermediate objects;
  without the skeleton, the startup script's JWT writes fail silently and JWT
  stays off.
- `request-filtering-agent.allowPrivateIPAddress=true`: otherwise Euro-Office
  blocks downloads via the private Docker IPs (SSRF protection).
- `FileConverter.converter.maxDownloadBytes`: the DocumentServer default
  (100 MB) refuses to **open** larger files. `relay-entry.sh` (wrapper
  entrypoint of the DS image) writes `MAX_FILE_MB` (default 512) into
  `local.json` at container start — the same value caps the file API, so
  everything Relay can store can also be opened. The `FileConverter`
  skeleton must stay in `local.json` (`json` creates no missing objects).
- The `document.key` is based on the file's mtime: multiple open tabs share
  the same editor session; after a save, a new version begins.
- `/edit/<file>` (without owner) is a compatibility route for Voltage, which
  knows the file name but no user name: `loginRequired` supplies the user,
  it redirects to `/edit/<user>/<path>`, and if needed finds the file by name
  search in the user's own folder tree.

## License

Relay is licensed under the **GNU AGPL-3.0** (see [LICENSE](LICENSE)).
Copyright (C) 2026 db0x.

The deployment pulls in the **Euro-Office DocumentServer**, a fork of ONLYOFFICE
Document Server maintained by a European consortium and licensed **AGPL-3.0-only**.
Relay integrates it through its documented API (api.js, JWT-signed config, save
callbacks) and matches its license. The repository contains no editor source
code; `documentserver/` only holds build and config files for the official image.

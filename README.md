# Langwies Reservierungen

Reservierungs-App im Langwies-Stil, aufgebaut ähnlich wie Gastro.Digital:

- **Team-App** (`/`, mit Passwort): Tischplan mit Räumen, Gästeliste zum Abhaken, Spracheingabe, Auslastung, Feedback, Einstellungen. Alle Geräte sehen dieselben Daten.
- **Online-Buchung für Gäste** (`/buchen`): Personen, Datum, freie Uhrzeit wählen – der Tisch wird automatisch vergeben.
- **Am Empfang** (angelehnt an OpenTable, resmio, aleno):
  - **Walk-in**: Personenzahl antippen – die App schlägt den passenden freien Tisch vor (bei Bedarf zwei Tische zusammen) und setzt die Gäste mit einem Tipp. Kein Tisch frei? → **Warteliste** mit Wartezeit und „Platzieren“.
  - **Zeitleiste**: jeder Tisch eine Zeile, Reservierungen als Balken, rote Jetzt-Linie; auf eine freie Stelle tippen = dort reservieren.
  - **Gästeprofil**: Name, Telefon oder E-Mail werden wiedererkannt – frühere Besuche, No-Shows, letzte Notiz, Merkmale; Kontakt mit einem Tipp übernehmen.
  - **Merkmale** (Stammgast, VIP, Allergie, Kinderstuhl, Geburtstag, Rollstuhl, Hund) in Liste und Dialog.
  - **No-Show** in der Gästeliste (ab 15 Min. Verspätung), Tisch wird sofort frei.
  - **Tisch automatisch zuteilen** („Passenden Tisch wählen“ oder beim Speichern ohne Tisch).
  - **Tagesnotiz** fürs Team, **Rückgängig** nach Löschen/Statuswechsel, **Drucken** der Gästeliste, **Tastenkürzel** (N, W, T, ←/→, /).
- **Online-Buchung**: Wünsche zum Antippen; ist ein Tag voll, werden die nächsten freien Termine direkt angeboten.
- **E-Mails** über [Resend](https://resend.com): Bestätigung mit Storno-Link, Erinnerung, Feedback-Anfrage nach dem Besuch.

## Betrieb auf Render

Web Service (Node) mit `npm install` / `npm start` und einer Postgres-Datenbank.

| Variable | Bedeutung |
|---|---|
| `DATABASE_URL` | Verbindung zur Render-Postgres-Datenbank |
| `STAFF_PASSWORD` | Passwort für die Team-App |
| `SESSION_SECRET` | langer Zufallstext |
| `PUBLIC_URL` | öffentliche Adresse, z. B. `https://langwies-reservierungen.onrender.com` |
| `TZ` | `Europe/Vienna` |
| `RESEND_API_KEY` | optional, für E-Mails |
| `MAIL_FROM` | optional, z. B. `Langwies <reservierung@deine-domain.at>` |

Lokal: `node server.js` (ohne `DATABASE_URL` werden die Daten in `data.json` gespeichert).

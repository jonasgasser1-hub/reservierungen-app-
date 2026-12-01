# Langwies Reservierungen

Reservierungs-App im Langwies-Stil, aufgebaut ähnlich wie Gastro.Digital:

- **Team-App** (`/`, mit Passwort): Tischplan mit Räumen, Gästeliste zum Abhaken, Spracheingabe, Auslastung, Feedback, Einstellungen. Alle Geräte sehen dieselben Daten.
- **Online-Buchung für Gäste** (`/buchen`): Personen, Datum, freie Uhrzeit wählen – der Tisch wird automatisch vergeben.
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

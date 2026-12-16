# Studio-Website mit Live-Roblox-Stats

## Starten
Doppelklick auf `start.bat` (oder `npm start`). Die Seite läuft dann auf http://localhost:3000.
Braucht nur Node.js 18 oder neuer, keine Pakete.

## Spiele, Name, Kontakt ändern
Alles steht in `public/config.json`:
- `studio.name` / `studio.suffix`: Studio-Name (z. B. "Lutin" + "Studios")
- `studio.tagline`, `studio.robloxGroup`, `studio.email`
- `team[].x`: X-Profil, über das man euch kontaktiert
- `games`: ein Eintrag pro Spiel. `placeId` ist die Zahl aus dem Roblox-Link
  (roblox.com/games/**91473411977820**/...). `title` und `tagline` sind optional.
- `mau`: Monthly Active Users aus dem Creator Dashboard eintragen (Roblox gibt MAU nicht öffentlich raus).
  Ist bei mindestens einem Spiel ein Wert gesetzt, zeigt die Seite die Summe statt "Visits 24h".
- `team`: z. B. `[{"name": "Max", "role": "Founder", "avatar": "https://...", "link": "https://..."}]`

Der Server liest die Datei bei jeder Änderung neu ein, ein Neustart ist nicht nötig.

## Was live getrackt wird
Alle 3 Sekunden von den öffentlichen Roblox-APIs: Spieler online (CCU), Visits, Favoriten, Likes/Dislikes.
Der Server speichert zusätzlich in `data/`: Verlauf (Chart, 24 h), Peak-CCU (all-time), Visits der letzten Stunde/24 h/30 Tage.
Diese Werte werden genauer, je länger der Server läuft.

## Online stellen
- Mit Server (empfohlen): Ordner auf Render, Railway, Fly.io oder einen VPS hochladen, Startbefehl `node server.js`.
- Nur statisch (Netlify, GitHub Pages, Vercel static): nur den Ordner `public/` hochladen.
  Die Seite holt die Daten dann direkt im Browser über roproxy.com. Peak und Verlauf zählen dann nur pro Besucher.

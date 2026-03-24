# OA Dashboard — Claude Instructions

## Progress updates voor olivier.webarctic.nl

PROGRESS UPDATES — VERPLICHT bij elk werk aan olivier.webarctic.nl:

### Systeem

- Sla op: `const startTime = Date.now()` en `totalEstimatedSeconds = [jouw schatting]`
- Percentage is ALTIJD tijdsgebaseerd: `percentage = Math.min(95, ((Date.now() - startTime) / 1000 / totalEstimatedSeconds) * 100)`
- Nooit handmatig een vast percentage instellen — altijd berekenen op basis van verstreken tijd
- Als je merkt dat je sneller of langzamer bent dan verwacht: update `totalEstimatedSeconds` direct

### Verplichte stappen

**1. ALLEREERSTE actie (nog vóór nadenken):**
- Stel `totalEstimatedSeconds` in op je eerste schatting (mag 15 seconden zijn)
- POST `{ active: true, percentage: 5, current_task: "Taak analyseren...", estimated_seconds: totalEstimatedSeconds }`

**2. Na je planning (weet je de echte complexiteit):**
- Herbereken `totalEstimatedSeconds` op basis van wat je nu weet
- POST met herberekend percentage en updated `estimated_seconds`

**3. Vóór elke stap:**
```
percentage = Math.min(95, ((Date.now() - startTime) / 1000 / totalEstimatedSeconds) * 100)
estimated_seconds = Math.max(0, totalEstimatedSeconds - (Date.now() - startTime) / 1000)
POST { active: true, percentage, current_task: "[wat je nu gaat doen]", estimated_seconds }
```

**4. Als een stap langer duurt dan verwacht:**
- Verhoog `totalEstimatedSeconds` zodat percentage niet ineens naar 100 springt

**5. Bij klaar:**
- POST `{ active: false, percentage: 100, current_task: "Klaar", estimated_seconds: 0 }`

### Regels

- Updates sturen met curl of node fetch
- Header: `X-OA-Key: 91daaf073192237ad2aa9fadae7c661cac7f6214c76fe514`
- URL: `https://olivier.webarctic.nl/wp-json/oa/v1/progress`
- Percentage nooit hoger dan 95 totdat het echt klaar is
- `estimated_seconds` mag 8 zijn, gewoon eerlijk

### Helper functie (Node.js)

```javascript
const startTime = Date.now();
let totalEstimatedSeconds = 30; // pas aan op basis van complexiteit

async function sendProgress(task) {
  const elapsed = (Date.now() - startTime) / 1000;
  const percentage = Math.round(Math.min(95, (elapsed / totalEstimatedSeconds) * 100));
  const estimated_seconds = Math.max(0, Math.round(totalEstimatedSeconds - elapsed));
  await apiPost('/progress', { active: true, percentage, current_task: task, estimated_seconds });
}

// Bij klaar:
await apiPost('/progress', { active: false, percentage: 100, current_task: 'Klaar', estimated_seconds: 0 });
```

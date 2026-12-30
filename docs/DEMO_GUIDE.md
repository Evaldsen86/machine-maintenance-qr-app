# Demoguide – Maskiina.gl

Til mødet med udvikleren. Selve gennemgangen tager cirka 15 minutter.

**Hovedbudskab:** Det, du viser, er en fungerende prototype af arbejdsgangen. Data ligger kun i browseren. Den nye PostgreSQL-backend findes, men skærmene bruger den endnu ikke.

## Før mødet

1. Hent koden med rettelserne. Er pull requesten ikke flettet ind, så skift til branchen `cursor/demo-prep-handover-bdad`.
2. Kør `npm install` og derefter `npm run dev`. Åbn http://localhost:8081.
3. Brug en **ny, tom browserprofil** (fx en gæsteprofil i Chrome). Så blandes demoen ikke med rigtige data. Bliv i samme profil hele vejen.
4. Skriv **DEMO** foran alle navne. Brug ingen rigtige kunder eller medarbejdere.
5. Prøv forløbet igennem én gang inden møtet.

### Demobrugere

Adgangskoden kan være hvad som helst, fx `demo`. Du skifter bruger ved at klikke på initialerne øverst til højre og vælge **Log ud**.

| Rolle | E-mail |
|---|---|
| Administrator | lars@example.com |
| Tekniker | peter@example.com |
| Leder (valgfri) | lone@example.com |

### Forbered en reservedel

Log ind som administrator → **Lager** → **Tilføj reservedel**. Navn `DEMO Bremseklods`, artikelnummer `DEMO-100`, beholdning 10, minimum 2, indkøbspris 200, avance 50. Klik **Tilføj**.

## Gennemgang

### 1. Dashboard (administrator)
Vis oversigten og fanerne **Opgaver**, **Kalender** og **Leder**.
*Sig:* De tre eksisterende maskiner er faste eksempeldata.

### 2. Opret maskine
**Ny Maskine** → navn `DEMO Lastbil 1`, model `Demo 500`, serienummer `DEMO-001` → rul ned og klik **Gem maskine**. Åbn maskinen.

### 3. QR-kode
Klik **QR-kode** og vis koden. Du kan downloade den som PNG.
Vis derefter **Scan QR** → **Manuel Indtastning**, skriv `DEMO Lastbil 1` og klik **Find Maskine**.
*Sig:* Kamerascanning er rettet i koden, men ikke afprøvet med et rigtigt kamera. Telefonens almindelige kamera kan ikke åbne koden endnu.

### 4. Tilbud bliver til opgave
**Dashboard** → **Tilbud** → **Opret nyt tilbud**. Kunde `DEMO Kunde ApS`, titel `DEMO Bremseservice`, vælg maskinen, status **Accepteret**, én linje `Arbejde`, antal 2, pris 750. Klik **Opret tilbud** og derefter **Opret projekt**.
*Sig:* Et "projekt" er i dag én enkelt opgave. Der findes endnu ikke rigtige arbejdsordrer med numre eller et kundekartotek.

### 5. Teknikeren registrerer tid
Skift til teknikeren. Åbn maskinen → fanen **Opgaver** → opgaven → **Start arbejde**.
Søg `DEMO` under reservedele, vælg delen og klik **Tilføj**. Klik **Stop arbejde**.
*Sig:* Når timeren stoppes, går opgaven tilbage til "Afventer". Det skal afklares, hvordan en tekniker melder en opgave færdig.

### 6. Godkend timerne (administrator)
Skift til administrator → **Tidsregistrering**. Klik på blyanten (**Rediger**), sæt start til 08:00 og slut til 10:00 samme dag, og klik **Gem ændringer**. Lad beskrivelsen stå. Klik derefter **Godkend** (fluebenet).
*Sig:* Rettelsen er kun for at få et realistisk beløb i demoen. I den færdige løsning skal indsendte og godkendte timer være låst.

### 7. Godkend opgaven og lav faktura
Åbn maskinen → **Opgaver** → opgaven → **Rediger** → status **Færdig** → **Gem ændringer**. Klik **Godkend opgave** og så **Generer faktura**. Sæt flueben ved tidsregistreringen og klik **Generer faktura** nederst. Beløbet bliver 1.800 kr.
*Sig:* I prototypen kan kun en administrator godkende selve opgaven. Godkendelse af timer og af opgaven hænger ikke sammen endnu.

### 8. Faktura og arkiv
Klik **Faktura genereret** for at åbne fakturalisten, og vis **Se**. Gå til **Arkiv** og vis koblingen mellem tilbud og faktura.
*Sig:* Fakturaen er en kladde uden fakturanummer. Fra fakturaen kan man ikke klikke sig tilbage til opgave, maskine og medarbejder. Det samme tilbud kan faktureres to gange. PDF'en indeholder faste eksempeloplysninger og bør ikke bruges.

### 9. Lager
Vis under **Lager**, at beholdningen er faldet fra 10 til 9.

### 10. Backend (fortæl eller vis koden)
Vis udvikleren `backend/src/services/timeEntryService.js` og `database/prisma/schema.prisma`. 38 integrationstests er bestået mod en isoleret testdatabase, heraf 20 nye tests af adskillelse mellem virksomheder.

## Det er stadig ufærdigt

| Område | Status |
|---|---|
| Login i demoen | Testbrugere uden rigtig adgangskode |
| Lagring | Kun i denne browser |
| Kunder, arbejdsordrer, projekter | Mangler som selvstændige moduler |
| Løn | Kun skitse; eksporten laver ingen fil |
| Fakturering | Kladder uden nummer og uden fuld sporbarhed |
| Service og smøring | Delvist; intervaller er faste |
| Dokumenter og e-læring | Filer forsvinder ved genindlæsning |
| Brugerstyring og indstillinger | Gemmes for det meste ikke |
| Indkøb, udlejning, compliance, KPI, AI | Findes ikke; kun beskrevet |
| Docker-drift og backup | Ikke funktionsdygtigt |

Undgå at vise løn, e-læring, dokumentupload og CSV-import af lager.

## Det skal udvikleren hjælpe med

Giv udvikleren `docs/DEVELOPER_HANDOVER.md` og `docs/DEVELOPER_TASK_LIST.md`.

1. **Først (P0):** fjerne den indbyggede adgangskode, reparere databasemigreringen, få Docker, automatiske tests og backup til at virke.
2. **Dernæst (P1):** rigtigt login og roller, og flytte maskiner, opgaver og tidsregistrering over på PostgreSQL.
3. **Økonomi:** adskille status for godkendelse, løn, fakturering og arkiv, og bygge sporbar fakturering efter `docs/INVOICE_TRACEABILITY_REVIEW.md`.

### Gode spørgsmål til udvikleren
- Er du enig i vurderingen og timeestimaterne?
- Hvad er den mindste løsning, vi kan afprøve internt?
- Hvordan vil du teste, at virksomheder ikke kan se hinandens data?
- Hvordan sikrer du backup og gendannelse på vores egen server?
- Kan vi starte med en lille, afgrænset opgave til fast pris?

## Hvis noget driller
- **Forkert side eller gamle data:** genindlæs siden.
- **Data er væk:** tjek, at du er i samme browserprofil og på samme adresse.
- **Timerne mangler på opgaven:** beskrivelsen skal indeholde opgavens titel.
- **Ingen "Godkend opgave":** du skal være logget ind som lars@example.com, og status skal være Færdig.

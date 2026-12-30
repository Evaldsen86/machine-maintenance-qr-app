# Demoguide – Maskiina.gl

Til mødet med udvikleren. Selve gennemgangen tager cirka 15 minutter.

**Hovedbudskab:** Det meste af det, du viser, er en prototype af arbejdsgangen, hvor data kun ligger i browseren. Login, maskiner og offentlige QR-koder virker også mod den nye PostgreSQL-backend (se [Test den offentlige QR-side](#test-den-offentlige-qr-side)).

## Før mødet

1. Hent koden med rettelserne. Er pull requesten ikke flettet ind, så skift til branchen `cursor/public-qr-security-bdad`.
2. Kør `npm install` og derefter `npm run demo`. Det sætter demoflaget `VITE_DEMO_MODE=true`. Åbn http://localhost:8081. Der må ikke stå en `VITE_API_URL` i en `.env`-fil i projektmappen.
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
*Sig:* I demotilstand virker koden kun for indloggede brugere. Rigtige, offentlige QR-koder laves med backenden. Kamerascanning er ikke afprøvet med et rigtigt kamera.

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
Vis udvikleren `backend/src/services/timeEntryService.js` og `database/prisma/schema.prisma`. 52 integrationstests er bestået mod en isoleret testdatabase, herunder tests af offentlig QR-adgang og adskillelse mellem virksomheder.

## Test den offentlige QR-side

### Engangsopsætning på Windows

Bed gerne en udvikler om hjælp til dette afsnit. Du skal have Node.js og PostgreSQL installeret og en tom database, fx `maskiina_dev`.

1. Kopiér `backend/.env.example` til `backend/.env` og åbn den i Notesblok.
2. Ret `DATABASE_URL`, så den passer til din database.
3. Sæt `JWT_SECRET` til en lang, tilfældig tekst og `SEED_PASSWORD` til en adgangskode på mindst 12 tegn, som du selv vælger.
4. Kør i PowerShell fra projektmappen:

```powershell
npm install
cd backend
npm install
npm run prisma:generate
npm run prisma:migrate:local
npm run seed:v1
npm start
```

5. Åbn et nyt PowerShell-vindue i projektmappen og kør:

```powershell
$env:VITE_API_URL="http://localhost:3000/api/v1"
npm run dev
```

Næste gang er det nok at køre `npm start` i `backend` og gentage trin 5.

### Afprøvning i Chrome

1. Åbn http://localhost:8081 og log ind som `admin@maskiina.local` med din valgte adgangskode. Virksomhedsfeltet skal stå på `default-company`.
2. Klik **Indstillinger**, slå **Tillad offentlig visning via QR-kode** til, vælg felter og klik **Gem indstillinger**.
3. Gå til **Maskiner** → **Ny maskine**, udfyld felterne og klik **Gem maskine**. Åbn maskinen.
4. Klik **Opret QR-kode**.
5. Udfyld fx type og årgang under **Offentlige oplysninger** og klik **Godkend og offentliggør**.
6. Klik **Kopiér link**. Åbn et inkognitovindue med Ctrl+Shift+N og indsæt linket. Her ser du kun de godkendte oplysninger.
7. Prøv at skrive http://localhost:8081/dashboard i inkognitovinduet. Du bliver sendt til login.
8. Klik **Spær kode** → **Bekræft** i det første vindue og genindlæs inkognitovinduet. Oplysningerne er væk.

Linket virker kun på den computer, hvor programmet kører. En telefon kan først åbne det, når systemet er sat i drift på en server.

## Prøv automatiske påmindelser

Systemet kan give besked, når en timer er glemt, og når indsendt tid har ventet for længe på godkendelse. Begge påmindelser er slået fra fra start.

1. Gennemfør engangsopsætningen ovenfor. Har du gjort det før, så kør `npm run prisma:migrate:local` igen i `backend`, før du starter.
2. Åbn et nyt PowerShell-vindue i projektmappen, lav testdata og start baggrundstjenesten. Lad vinduet stå åbent.

```powershell
cd backend
npm run demo:reminders
npm run worker
```

3. Log ind som `admin@maskiina.local` og klik **Automatisering**.
4. Vælg virksomhedens tidszone.
5. Slå **Glemt timer** til, ret eventuelt antallet af timer og klik **Gem**. Du kan også vælge, at ledere får besked senere.
6. Slå **Tid afventer godkendelse** til, klik **Gem** og derefter **Kontrollér nu**.
7. Efter få sekunder vises resultatet under **Seneste kørsler** og **Leveringsstatus**. Klokken øverst viser dine egne beskeder. Log ind som `tech@maskiina.local` for at se medarbejderens besked.

I testopsætningen sendes der ingen rigtige e-mails. De står som **Simuleret (testtilstand)**. Hver påmindelse sendes kun én gang. Kør `npm run demo:reminders` igen for at få nye testdata. Tidsregistrering kan endnu ikke oprettes eller godkendes på skærmen, når backenden er tilsluttet.

## Prøv login, log ud og roller

Gør dette, når backenden kører, og `VITE_API_URL` er sat. Demoen uden backend er uændret.

1. Kør `npm run prisma:migrate:local` i `backend`, og start `npm start` igen, hvis du allerede havde en database.
2. Åbn http://localhost:8081. Udfyld **Virksomhed** `default-company`, **Email** `admin@maskiina.local` og din adgangskode.
3. Du forbliver logget ind, også efter et kvarter. Genindlæs siden for at tjekke det.
4. Klik på initialerne øverst til højre og vælg **Log ud**. Prøv derefter at åbne http://localhost:8081/dashboard. Du bliver sendt til login.
5. Log ind igen som administrator og klik **Brugere**.
6. Opret fx `DEMO Ny Tekniker` med en midlertidig adgangskode på mindst 12 tegn og rollen **Tekniker**.
7. Log ud, og log ind som den nye bruger. Du skal vælge en ny adgangskode, før maskinerne vises.
8. Som administrator kan du fjerne en rolle, deaktivere en bruger eller give en midlertidig adgangskode. Den sidste administrator kan ikke fjernes.
9. En bruger uden rolle kan logge ind, men ser ingen interne data. Rollen **Økonomi** kan se maskiner, men ikke oprette dem.

Der sendes ingen e-mail ved glemt adgangskode. En administrator nulstiller den i stedet.

## Det er stadig ufærdigt

| Område | Status |
|---|---|
| Login i demoen | Testbrugere uden rigtig adgangskode; slået fra i drift |
| Lagring | Prototypen gemmer kun i browseren. Med backend vises kun maskiner, QR, automatisering, brugere og indstillinger |
| Kunder, arbejdsordrer, projekter | Mangler som selvstændige moduler |
| Løn | Kun skitse; eksporten laver ingen fil |
| Fakturering | Kladder uden nummer og uden fuld sporbarhed |
| Service og smøring | Delvist; intervaller er faste |
| Dokumenter og e-læring | Filer forsvinder ved genindlæsning |
| Brugerstyring og indstillinger | Brugere og roller gemmes i API-tilstand. Øvrige indstillinger er stadig begrænsede |
| Indkøb, udlejning, compliance, KPI, AI | Findes ikke; kun beskrevet |
| Docker-drift og backup | Ikke funktionsdygtigt |

Undgå at vise løn, e-læring, dokumentupload og CSV-import af lager.

## Det skal udvikleren hjælpe med

Giv udvikleren `docs/DEVELOPER_HANDOVER.md` og `docs/DEVELOPER_TASK_LIST.md`.

1. **Selv nu:** skift den adgangskode, der tidligere stod i koden, alle steder hvor den bruges.
2. **Først (P0):** reparere databasemigreringen, få Docker, automatiske tests og backup til at virke.
3. **Dernæst (P1):** flytte maskiner, opgaver og tidsregistrering over på PostgreSQL. Login, log ud og roller er på plads i API-tilstand.
4. **Økonomi:** adskille status for godkendelse, løn, fakturering og arkiv, og bygge sporbar fakturering efter `docs/FINANCIAL_TRACEABILITY_DESIGN.md`. Hele rækkefølgen står i `docs/ROADMAP.md`.

### Gode spørgsmål til udvikleren
- Er du enig i vurderingen og timeestimaterne?
- Hvad er den mindste løsning, vi kan afprøve internt?
- Hvordan vil du teste, at virksomheder ikke kan se hinandens data?
- Hvordan sikrer du backup og gendannelse på vores egen server?
- Kan vi starte med en lille, afgrænset opgave til fast pris?

## Hvis noget driller
- **"Login er ikke konfigureret":** start demoen med `npm run demo`.
- **Logget ud efter et kvarter:** genindlæs siden. Hvis du stadig bliver logget ud, så log ind igen og tjek, at virksomhedsfeltet er udfyldt.
- **Kan ikke logge ind:** tjek virksomhed, e-mail og adgangskode. Efter mange fejl skal du vente et kvarter.
- **Forkert side eller gamle data:** genindlæs siden.
- **Data er væk:** tjek, at du er i samme browserprofil og på samme adresse.
- **Timerne mangler på opgaven:** beskrivelsen skal indeholde opgavens titel.
- **Ingen "Godkend opgave":** du skal være logget ind som lars@example.com, og status skal være Færdig.

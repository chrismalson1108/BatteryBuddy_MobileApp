# A spreadsheet of every reading and every algorithm - plan, 2026-10-02

Chris: "a spreadsheet with all of our data that is constantly updated ...
organized by different pages for OCV, cranking tests and coulomb counting so we
can see all of our algorithms ... the normalized numbers ... to compare and
contrast that we can then confirm with other 3rd party battery testers ... This
should be organized, easy to read, modify and use with continued testing."

## Shape

A Google Sheet in Chris's Drive:

| Page | Who writes it | What |
|---|---|---|
| Start here | - | How the sheet works, how to add a tester reading, what every column means |
| Settings | the team | The data link, time zone, how many days of log to analyse, a refresh number |
| Vehicles | auto | One row per vehicle: battery, health headline, the resting voltage that counts, the board's counter |
| Cranking | auto | Every crank: raw numbers, both temperature normalisations, every health method side by side, whether it counts and why not |
| OCV | auto | Every rest: the board's 65-minute reading and its V0/V1/V2 workings, later readings, the reading that counts, charge by each curve, prediction vs later, the counter at the same moment |
| OCV methods | auto | Every rest: all six 12-hour predictions (CDR three windows raw and at 25 C, power law, stretched and single exponential, measured) against what the battery read |
| Coulomb counting | auto | Hour by hour: the board's counter, charge in and out from the log, charge from terminal voltage and from the last rested reading |
| Tester log | the team | One row per third-party tester reading; formulas pull our numbers for the same vehicle at that time and show the difference |
| Notes | the team | Free text |

**Auto pages are never edited** (they refresh); team pages look our numbers up
by vehicle and time, and by column NAME, so new rows and new columns never
misalign a tester reading.

## How it stays current

`=IMPORTDATA(...)` on each auto page pulls a CSV from a Supabase Edge Function,
`sheet-export`. Google re-fetches on open and about hourly while open; the
Settings refresh number forces it. The data itself reaches the cloud whenever a
phone syncs with a board.

**The numbers are the app's numbers.** The function runs
`src/domain/sheetExport.ts`, which only calls the app's own domain code
(`buildRests`, `ocvEstimates`, `sohMethods`, `computeSoh`, `socFromOcv`, the two
temperature curves ...), bundled for Deno by `scripts/build-sheet-export.sh`. A
test fails if the bundle is older than the code it was built from.

**Access** is one long random key in the link (`SHEET_EXPORT_TOKEN`, a function
secret) mapped to the team account (`SHEET_EXPORT_OWNER`). Anyone who can open
the sheet can see the link, so the sheet stays shared only with the team; the
key can be replaced in one command and one Settings cell. Read-only: the
function never writes, and exports no GPS positions.

## Limits

- A Supabase function has about 2 s of CPU per request; the heaviest page (OCV
  methods: three curve fits per rest) is measured against today's data and
  bounded by the Settings day window.
- IMPORTDATA refreshes on Google's schedule (about hourly), not instantly.

# Battery labels, barcodes, BCI group sizes and vehicle data

<!--
Generated from a multi-agent research pass on 2026-08-20. Every report was
written by a domain agent and then rewritten by an adversarial fact-checker
whose job was to catch hallucinated packages, wrong constants and claims stated
with false confidence; each carries its own "CORRECTIONS MADE" section.

Treat anything marked UNVERIFIED as exactly that. Where a document and the
measured hardware disagree, the hardware wins.
-->

# Battery Label / Barcode / VIN Data — Findings & Honest Flow Design
*(adversarially fact-checked and corrected, 2026-08-20)*

---

## CORRECTIONS MADE

Verified against live API calls, the npm registry, the GitHub issue tracker, manufacturer documentation, and BCI references. What changed and why:

**Package / API / endpoint corrections (top priority)**

1. **The expo-camera SDK 55 barcode bug is misdescribed, mis-versioned, and NOT fully fixed on the current SDK.** The report claims the cause was "the podspec's default-true fallback didn't write to `Podfile.properties.json`." Reading expo/expo#44491 and PR #44635: the actual causes were (a) ZXingObjC pre-built as a shared SPM dependency shipped an xcframework with **no `Modules/module.modulemap`**, so `#if canImport(ZXingObjC)` failed and a **stub** was compiled instead of the scanner; (b) a **podspec config-key mismatch** made `barcodeScannerEnabled: false` ineffective on iOS; and (c) separately, `expo-modules-autolinking@55.0.19` mis-detected any project with a `packages/` dir as a monorepo and failed to discover the `ExpoCameraBarcodeScanning` / `ZXingObjC` companion pods. No mention of `Podfile.properties.json` anywhere in the thread. **Affected version was 55.0.16, not `~55.0.13`; fixed in 55.0.18 (with expo 55.0.23) — and the issue comments report it RESURFACING on expo 57**, which is the current release line. The report's advice to "pin to a version carrying the fix" is therefore incomplete and would leave you broken on SDK 57. Rewritten with the real mechanisms and the SDK 57 workaround.
2. **Added the iOS UPC-A trap, which breaks the report's own barcode branching.** Apple's AVFoundation/VisionKit has no UPC-A type — a UPC-A is reported as **EAN-13**. So on iOS the `symbology === 'upc_a'` branch will essentially never fire. Also: expo-camera already strips the leading zero natively (while still reporting `ean13`), so **do not strip it again** or you will amputate a real digit from UPC-A codes that legitimately begin with `0`.
3. **vPIC "42 populated fields" is wrong — it is 65** (56 if you exclude `"Not Applicable"`). Measured live on the same Tesla VIN the report used.
4. **The vPIC battery-field list was incomplete.** Added `BatteryA_to`, `BatteryV_to`, `BatteryKWh_to`. All confirmed empty on live calls to both a 2019 Model 3 and a Leaf VIN.
5. **`GetModelsForMakeYear/.../vehicletype/car` is not "clean."** Live call returns 7 Ford models — including a junk entry `'34`. Also flagged that filtering to `car` alone drops Edge / Escape / Explorer / F-150 (43 unfiltered → 7), so a `car`-only static list is a broken picker.
6. **Auto Care ACES/PIES pricing conflated two different products.** `$2,500/yr` is the **entry-level member bundle** (ACES + PIES, member companies under $1M revenue). Standalone Light-Duty VCdb starts at **$3,150 member / $4,410 non-member** at the lowest of 14 revenue bands, rising to ~$8,625 member; PIES/PAdb is priced separately ($1,050–$7,763 member). Corrected, with non-member figures added.
7. Added the **`X-RateLimit-Limit` / `-Remaining` / `-Reset` headers UPCitemdb does expose** (the report didn't mention them), and confirmed the `/prod/trial` vs `/prod/v1` path split and the 100-requests/day Explorer quota.
8. Verified every npm package named — **all eight exist at the versions and dates given.** No hallucinations found in the OCR table. Softened `vision-camera-ocr` from "dead" to the accurate "unmaintained since Feb 2022, not formally deprecated on npm."

**Battery-fact corrections**

9. **East Penn / Deka is not Julian.** The report's `23065 = day 65 of 2023` example is wrong for this brand. Deka uses **letter-month + year-digit, skipping `I` only** (`D7` = April 2017), which means `J`=Sep, `K`=Oct, `L`=Nov, `M`=Dec. This is a *different* letter scheme from EnerSys/Odyssey (which skips both `E` and `I`), which strengthens rather than weakens the report's per-brand-decoder argument.
10. **The Exide row was internally contradictory.** It listed `G`=Jul, `H`=Aug (implying skip-`I`-only) and then `J`=Oct, `K`=Nov, `L`=Dec (implying a different skip). Under skip-`I`-only, `J`=Sep. Corrected and downgraded to explicitly low confidence.
11. **The UPCitemdb Odyssey description the report quotes as evidence is itself factually wrong** — and the report presented `CCA: ['820']` without noticing. Odyssey's own spec for 35-PC1400T is **850 CCA / 130 min RC / 65 Ah (20hr)**, not 820 CCA / 125 RC. This is now the single strongest piece of evidence in the document for "never trust retail metadata," so it has been promoted rather than buried.
12. **Group 41 ≠ L4.** L4 is Group 94R (H7). Group 41 (293×175×175) has no clean EN equivalent; the `T65/L4-ish` claim is removed and marked UNVERIFIED.
13. **Group 96R's standard alias is T5** (a low-profile H5 variant), not "L2-ish." Also added: **H4 = Group 140R** per BCI, so the H-series does not start at H5.
14. **Group 65 width corrected** from 192 mm to **190 mm** (306×190×192), the figure most sources carry, with the variance noted.
15. **CCA sanity bound 200–1200 would reject legitimate batteries** — and contradicts the report's own Group 31 row (750–1150 typical, with commercial units above it). Widened to 150–1500 with a soft-warn band.
16. **CA/MCA ratio**: sources put MCA at **20–25%** above CCA, so `~1.25×` is the top of the range, not the centre. Ratio-check band adjusted to 1.15–1.35.
17. **Added the EN 50342 trap** the report omits entirely: European labels print **EN cranking amps, a different test from SAE CCA**, and the numbers are not interchangeable. This directly corrupts an SoH denominator and belongs next to the CA/CCA warning.
18. **Interstate**: the stamped code is a **shipping** date code per Interstate's own guidance, not strictly a manufacture date. Nuance added.
19. **51/51R viewing convention clarified** — "facing the battery" is ambiguous; the convention is *terminals toward you, viewed from the front*.
20. **CCA test conditions made explicit** (−18 °C / 0 °F, 30 s, ≥7.2 V terminal voltage) — verified, and worth printing because it is what makes the ratio checks defensible.

**Internal contradictions fixed**

21. **The confirm screen labels `Installed` with "decoded from Optima date code."** A date code is a *manufacture* date, and the report itself argues install date matters more. Split into two distinct fields, `manufacturedAt` (decoded) and `installedAt` (user), both with independent provenance.
22. **The flow diagram says "OCR the same frame,"** but the recommended library (`@react-native-ml-kit/text-recognition`) is a **still-image** API taking a file URI — it cannot consume the barcode preview frame. Corrected to a still capture.
23. **The OCR regexes only match number-then-keyword for CCA/CA/Ah**, but keyword-then-number for RC/Group. Labels commonly print `CCA: 650`. Made the CCA/CA/Ah patterns bidirectional — this was a silent-miss bug, not a style nit.

**Confidence downgrades**

24. `~50–70%` barcode→identity hit rate is an unsourced estimate → marked UNVERIFIED.
25. "AGM runs +50–150 CCA over flooded" → marked explicitly as a rule of thumb.
26. Publish *dates* for `expo-camera 57.0.4` and `react-native-vision-camera 5.2.2` and all weekly-download figures → marked as unverified snapshots (versions themselves confirmed).
27. `ADS131M02` verified as a real TI part and its concrete ceiling added (2-ch, 24-bit, simultaneous, **up to 64 kSPS**, PGA 1–128) — the report's vague "kSPS" understated a genuine advantage.

---

## The bottom line up front

**A scanned barcode on a car battery will not give you CCA.** There is no *free, machine-readable* database that maps a battery UPC or part number to its electrical specifications. (Manufacturer web catalogs and retailer fitment tools exist, but none expose a public API — see §3.) The barcode on the label is a *retail identifier*: it identifies which SKU to ring up, and nothing about the battery's electrical behaviour is encoded in it.

The real answer is a three-tier ladder, and tier 3 is the one that carries the product:

1. **Barcode → identity** (brand + manufacturer part number). Achievable *maybe* half to two-thirds of the time via a UPC API — **UNVERIFIED estimate, measure it against your own scan corpus before you plan around it.** Gives you a *name*, not a *spec*.
2. **OCR of the printed label → the actual CCA number.** Genuinely viable on-device, and this is the highest-value scan because CCA is printed in large type on essentially every battery.
3. **BCI group size → typical spec defaults.** Ships offline, always works, never wrong-but-confident. This is your floor and it should be good enough to run the product alone.

There's a fourth thing that matters more than any of them: **record where each number came from**, because your SoH math is only as trustworthy as the rated CCA it divides by.

---

## 1. What is physically on a 12V battery label

Near-universal across brands (all printed as human-readable text, not encoded):

| Marking | Notes |
|---|---|
| **BCI group size** | e.g. `35`, `24F`, `H6/48`. Almost always present, often large. |
| **CCA** | Cold Cranking Amps. **BCI test: fully charged, soaked at −18 °C (0 °F), rated current drawn for 30 s, terminal voltage must stay ≥ 7.2 V.** The headline number, usually the biggest text on the label. |
| **CA / MCA** | Cranking Amps / Marine Cranking Amps, **same test at 0 °C (32 °F)**. Runs **~20–25% above CCA**. Frequently confused with CCA by users — a real OCR hazard. |
| **EN** | ⚠️ **A different test entirely (EN 50342), not SAE CCA.** Common on European-market and H-series batteries, sometimes printed *alongside* an SAE CCA figure. Never treat an EN number as a CCA number — see the OCR rules in §7. |
| **RC** | Reserve Capacity in minutes: time at a **25 A** draw before terminal voltage falls below **10.5 V**. Common on mid/premium. |
| **Ah** | Often **absent** on North American labels; common on European-style (H-series) and AGM. Note some batteries print both a 20-hr and a 10-hr figure (Odyssey's 35-PC1400T is 65 Ah @ 20hr, 55 Ah @ 10hr) — capture which. |
| **Part number** | Brand-specific format, e.g. Optima `8020-164`, Odyssey `35-PC1400T`. |
| **Date code** | Stamped, etched, or on a sticker — see below. |
| **Chemistry** | "AGM", "EFB", "Flooded" — sometimes only implied by branding. |

**Critical for your product:** Ah is often not printed at all; CCA, CA and EN can all sit within a few centimetres of each other in similar type. Any OCR must disambiguate by keyword, never by "the biggest number".

### Date codes by brand

Confidence labelled honestly — manufacturer-sourced vs. aggregated.

| Brand | Format | Confidence |
|---|---|---|
| **Odyssey / NorthStar / EnerSys** | **Letter + digit, on a label on the BACK. `A`=Jan…`N`=Dec, skipping BOTH `E` and `I`.** Example from EnerSys' own doc: `M0` = **November 2020**. Serial is 12 alphanumeric (2 letters + 10 digits), top and back. | **High — decoded from EnerSys' own PDF** |
| **Optima** | **Julian.** First 4 of the 10-digit serial on the white 1″×3″ "Non-Spillable" side label: 1 year digit + 3-digit day-of-year. Optima's own examples: `6086…` = day 86 of 2026 = **27 Mar 2026**; `7365…` = **31 Dec 2027**. | **High — verified on Optima's own page** |
| **East Penn / Deka** | ⚠️ **CORRECTED — not Julian.** **Letter-month + year-digit, skipping `I` ONLY**, on a sticker or stamped on the side; read only the first two characters. `D7` = **April 2017**. Under skip-`I`-only: `J`=Sep, `K`=Oct, `L`=Nov, `M`=Dec. | Medium-high |
| **Interstate** | Hot-stamped 4–5 char code on the **top edge of the cover**, near a corner, visible only looking down. Letter=month `A`=Jan…`L`=Dec (no skips), digit=year — `L3` = Dec 2023. Read the first two chars, ignore the rest. **Interstate calls this a *shipping* date code**, so it is a lower bound on age, not strictly manufacture. Stickers on the case are *distributor/recharge* dates. | Medium-high |
| **Motorcraft** | Letter=month + digit=year, on the case side. | Medium — UNVERIFIED against a Ford-published source |
| **ACDelco** | Two schemes in circulation: alphanumeric starting `P`/`S` + 3 digits + letter; and the plain letter-month + year-digit. | **Low — sources conflict** |
| **Exide** | Numeric `MMYY` (`0323` = Mar 2023) *and* a letter scheme. ⚠️ The letter scheme's skip rule is genuinely unclear in aggregated sources; if it is skip-`I`-only (as `G`=Jul, `H`=Aug implies) then `J`=**Sep**, not Oct. **Do not ship an Exide decoder without a manufacturer-sourced table.** | **Low — sources conflict and are self-inconsistent** |
| **Duralast (AutoZone)** | Usually a plain numeric sticker `M/YY` or `MM/YY`, e.g. `4/19` = Apr 2019. | Medium |
| **EverStart (Walmart)** | Letter-month + year digit, sometimes a plain `MM/YY` store sticker. Made by Clarios or East Penn depending on model — **so the letter scheme may follow the actual plant, not the brand.** | Medium |
| **DieHard** | Letter-month + year digit. Brand has changed manufacturer (Sears → Advance Auto), so older and newer stock differ. | Low-medium |
| **NAPA** | Letter + digits on label or stamped; NAPA is a rebrander (East Penn among others) so format tracks the actual plant. | Low |

**Three traps worth designing around:**

- **There are at least three incompatible letter schemes in circulation, and they collide on the letters you'd most want.** Odyssey/NorthStar skip `E` **and** `I` (so `J` = **August**). East Penn/Deka skips `I` only (so `J` = **September**). Interstate skips nothing (so `J` = **October**). A naive `A=1…L=12` decoder is silently off by up to two months on exactly the premium AGM batteries your device is most likely to be fitted to. If you ship a date-code decoder, it must be **per-brand**, and it must **refuse rather than guess** when brand is unknown.
- **Stickers lie.** Round/adhesive stickers are frequently distributor receipt, recharge, or retail-inventory dates — Optima explicitly warns these "may differ by up to a year or more" and reflect retailer stocking or voltage checks. Stamped/etched wins over sticker, always.
- **A rebranded battery follows its plant, not its badge.** EverStart and NAPA are the obvious cases. Brand detected from the label is not sufficient to select a decoder for these.

Given all that: **date-code decoding is a "confirm this" affordance, not an authority.** Show your best guess with the brand's scheme named, and let the user correct it. And note carefully — **a date code gives you a manufacture (or shipping) date, which is not the install date.** The install date matters to you far more, and the user usually knows it. Keep them as two separate fields (see §8).

---

## 2. Barcodes: what's actually there

**Symbologies you will encounter:**

| Symbology | Where | Carries specs? |
|---|---|---|
| **UPC-A / EAN-13** | Retail label | **No.** Pure identifier. |
| **Code 128 / GS1-128** | Manufacturer/warehouse label, serial tracking | Sometimes serial + date lot, in a **proprietary, undocumented** layout. Not portable across brands. |
| **ITF-14** | Outer carton, not the battery | No |
| **QR** | Increasingly, warranty registration | A URL, occasionally with serial in the query string |
| **Data Matrix** | Rare on batteries | — |

**Is a UPC just a retail SKU with no spec information? Yes — definitionally.** UPC-A is 12 digits: GS1 company prefix + arbitrary item reference + check digit. The item reference is *assigned arbitrarily by the brand*; every variation gets its own number and no attribute is encoded positionally. There is no CCA field. There is nowhere for one to be. **You cannot derive CCA from a UPC by computation — only by lookup.**

Code 128 on a manufacturer label *may* contain a serial with an embedded date, but each brand's layout is proprietary and undocumented. Not a foundation to build on; at best an opportunistic bonus.

**Design consequence:** capture the raw string *and* the detected symbology. A `upc_a`/`ean13` result is a catalog key. A `code128` result is probably a serial — store it verbatim (it's genuinely useful for warranty claims) and don't try to parse it.

> ⚠️ **iOS will not tell you `upc_a`, and this breaks naive branching.** A UPC-A is structurally an EAN-13 with a leading zero, and Apple's AVFoundation/VisionKit report it as **`ean13`**. Every scanner built on Apple's APIs inherits this — expo-camera on iOS included. So:
> - **Treat `upc_a` and `ean13` as the same branch.** Do not write logic that only fires on `upc_a`; on iOS it essentially never will.
> - **expo-camera already strips the leading zero on iOS** while still reporting the type as `ean13`. **Do not strip it again** — you will cut a real digit off any UPC-A that legitimately starts with `0`.
> - If you need genuinely consistent `upc_a` vs `ean13` classification across platforms, the ML Kit barcode scanner runs the same decoder on both and the mismatch disappears. That is a reason to consider consolidating on ML Kit for barcodes too, since you are already taking the ML Kit dependency for OCR.

---

## 3. Is there a lookup API? — Tested, not assumed

**No free API maps a battery part number or UPC to CCA/Ah/group.** Tested rather than asserted.

**What UPC APIs actually return.** Querying UPCitemdb's live API with real battery UPCs:

```
GET https://api.upcitemdb.com/prod/trial/lookup?upc=635241138696
```

Structured fields returned across every result: `ean, title, description, upc, brand, model, color, size, dimension, weight, category, currency, lowest_recorded_price, highest_recorded_price, images, offers, asin, elid`.

**Spec-bearing structured fields: NONE.** No `cca`, no `group_size`, no `ah`.

But look at what came back for the Odyssey:

```
title: Odyssey Battery 35-PC1400T Automotive Battery
description: Battery; Group 35; 1400 PHCA; 820 CCA; 850 MCA; RC Min. 125;
             L-9.46 in.; W-6.84 in.; H-8.69 in.; w/Tin Plated Brass SAE Auto Posts
→ regex CCA: ['820']   GRP: ['35']   RC: ['125']
```

> ⚠️ **And that description is WRONG.** Odyssey's own published spec for 35-PC1400T is **850 CCA, 130 min RC, 65 Ah (20hr) / 55 Ah (10hr), 1400 PHCA.** The retail metadata is off by 30 CCA and 5 minutes of RC. This is the most important single data point in this document: a regex over `description` will happily hand you a **confidently-formatted wrong number**, which is strictly worse than no number at all, because a wrong rated CCA silently and permanently skews every SoH reading that divides by it.
>
> It gets worse. Retailer listings for this same nominal battery span **675–900 CCA**, and the part number itself has moved (`35-PC1400T` → `ODP-AGM35`, listed by Advance at 765 CCA). So "same part number" is not even a stable key across catalogs. **Seed your catalog from manufacturer spec sheets, never from marketplace descriptions.**

Versus the Optima on the same query:

```
title: OPTIMA Batteries Optima Red Top 8020-164 Group 35 Battery
model: 8020-164
→ Group 35 in the title. CCA: nowhere.
```

**So: specs are sometimes recoverable by regex over `title` + `description`, sometimes absent, and sometimes present-but-wrong.** It's opportunistic, not a contract. Treat any hit as a *suggestion to confirm*, never as truth — and given the Odyssey result, consider **not prefilling from marketplace description text at all**, or prefilling it visually distinct and unconfirmed. The genuinely reliable payload is `brand` + `model` — the manufacturer part number — which is exactly the right key into your own catalog.

**Practical gotchas:**
- The trial tier is **100 combined requests/day** (Explorer plan, no signup), with a **burst limit layered on top of the daily limit** — consecutive rapid calls return `TOO_FAST`; sustained overuse returns `EXCEED_LIMIT`. Empirically ~6 s spacing kept it happy, though the exact free-tier burst window is not published (the DEV plan's is documented as 15 lookups / 5 searches per 30 s). **This must be a server-side proxy with caching, not a client-side call.**
- **Read the rate-limit headers rather than guessing.** Every response carries `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (and `X-RateLimit-Current` on paid plans when exceeded). Your proxy should back off on these, not on a hardcoded sleep.
- **Paid access uses a different path**, not just a header: `/prod/v1` with the API key in the request header, vs `/prod/trial` unauthenticated. Budget for the path change when you upgrade.
- Search is text-matching and not category-aware: `"Interstate car battery"` returned AAA and 9V **alkaline** cells. If you use search rather than exact-UPC lookup, you must filter results.

**Other options, honestly:**
- **Go-UPC, Barcode Lookup** — same shape. Retail metadata, no automotive spec schema. Paid.
- **ACES/PIES (Auto Care Association)** — *this is the real industry answer.* PIES carries brand/MPN/GTIN and product attributes; VCdb carries YMM fitment. A JSON/API delivery format is offered alongside the MS Access / SQL Server / MySQL dumps, with an API announced Jan 2025. **But it's a paid annual subscription on a 14-tier revenue-banded schedule:**
  - Entry-level bundle (ACES + PIES, **member** companies under $1M revenue): **$2,500/yr**
  - Light Duty & Powersports VCdb standalone: **$3,150 member / $4,410 non-member** at Level 1, up to **~$8,625 member / $12,075 non-member** at Level 14 (>$10B)
  - PIES/PAdb priced separately: **$1,050–$7,763 member**
  - Plus Auto Care Association membership itself, if you want member rates
  - And you generally still need the brands' own PIES files, which are distributed by the brands, not by Auto Care.

  Correct for a commercial product at scale; wrong for an MVP.
- **Retailer sites** (O'Reilly, AutoZone, Interstate battery finders) — no public APIs. Scraping is ToS-violating and brittle. Don't.

**Verdict: build a small local catalog, seeded from manufacturer spec sheets and grown from the part numbers your own users actually scan.** Every OCR-confirmed or user-confirmed `(part number → CCA, group, chemistry)` pair is a row. Your install base writes your database for you, and it gets better precisely where your users are. Use the UPC API only to resolve barcode → brand/MPN.

---

## 4. BCI group size table — ship this offline

This is the real answer to the commissioning problem. Dimensions are well-established; **CCA/Ah/RC are typical ranges for prefill defaults only.**

⚠️ Two batteries of the same group can differ by 200+ CCA. This table produces a *starting point the user confirms*, never a spec. Dimension figures also vary by a few mm between sources — fine for identification, don't use for fitment decisions.

| Group | L×W×H (mm) | L×W×H (in) | Terminal | Typical CCA | Typ. Ah | Typ. RC | EU equiv | Common on |
|---|---|---|---|---|---|---|---|---|
| **24** | 260×173×225 | 10.25×6.81×8.86 | Top, + left | 550–750 | 70–85 | 115–140 | — | Honda/Toyota/Acura |
| **24F** | 273×173×229 | 10.75×6.81×9.00 | Top, + right | 585–750 | 70–85 | 115–140 | — | Honda, Toyota, Nissan |
| **25** | 230×175×225 | 9.06×6.88×8.86 | Top | 550–700 | 60–75 | 90–120 | — | Nissan, Subaru |
| **27** | 306×173×225 | 12.06×6.81×8.86 | Top | 650–900 | 90–105 | 150–180 | — | Trucks, marine, RV |
| **31** | 330×173×240 | 13.00×6.81×9.44 | Top/stud | 750–1150 | 95–125 | 180–220 | — | HD truck, commercial |
| **34** | 260×173×200 | 10.25×6.81×7.87 | Top | 650–800 | 55–75 | 100–130 | — | Dodge/Chrysler, Subaru |
| **35** | 230×175×225 | 9.06×6.88×8.86 | Top | 550–750 | 44–65 | 90–120 | — | Toyota, Subaru, Nissan |
| **41** | 293×175×175 | 11.56×6.88×6.88 | Top | 600–730 | 60–75 | 100–120 | *(none clean — see note)* | Euro/domestic sedans |
| **47** | 242×175×190 | 9.53×6.88×7.48 | Top | 600–760 | 60–70 | 100–125 | **H5**, L2, 55L2 | Chevy Cruze, VW, Ford |
| **48** | 278×175×190 | 10.94×6.88×7.48 | Top | 680–800 | 70–80 | 120–140 | **H6**, L3, 66L3 | BMW, Audi, Ford, GM |
| **49** | 354×175×190 | 13.94×6.88×7.48 | Top | 850–950 | 92–105 | 155–185 | **H8**, L5, LN5 | BMW, Mercedes, Audi |
| **51** | 238×129×223 | 9.38×5.06×8.81 | Top, + left | 400–500 | 40–50 | 70–90 | — | Honda/Mazda compacts |
| **51R** | 238×129×223 | 9.38×5.06×8.81 | Top, **+ right** | 400–500 | 40–50 | 70–90 | — | Honda Civic/Fit |
| **65** | 306×**190**×192 | 12.06×7.48×7.56 | Top | 650–950 | 70–85 | 130–160 | — | Ford F-series, Lincoln |
| **75** | 230×179×186 | 9.06×7.06×7.31 | **Side** | 500–700 | 55–70 | 90–120 | — | GM cars |
| **78** | 260×179×186 | 10.25×7.06×7.31 | **Side** | 600–800 | 65–80 | 110–140 | — | GM trucks/SUVs |
| **86** | 230×173×203 | 9.06×6.81×8.00 | Side | 500–650 | 50–65 | 85–110 | — | Older GM |
| **94R** | 315×175×190 | 12.44×6.88×7.48 | Top, + right | 730–900 | 80–95 | 140–170 | **H7**, L4, LN4 | VW, Audi, BMW, Ford |
| **96R** | 242×175×175 | 9.53×6.88×6.88 | Top, + right | 500–650 | 50–60 | 85–110 | **T5** (low-profile H5) | VW, Ford compacts |
| **121R** | 208×177×215 | 8.25×6.97×8.46 | Top, + right | 350–500 | 35–45 | 60–85 | — | Compacts |
| **124R** | 262×177×218 | 10.31×6.97×8.58 | Top, + right | 550–700 | 65–75 | 110–135 | — | Chrysler/Dodge |
| **140R** | *(add if you carry Euro fitments)* | | | | | | **H4** | Small Euro |

> **Group 65 width note:** 190 mm is the figure most references carry (12 1/16 × 7 1/2 × 7 9/16); some list 192 mm. Within the few-mm variance the table already warns about.
>
> **Group 41 note (CORRECTED):** the previous draft claimed `T65/L4-ish`. **L4 is Group 94R (H7)** — Group 41's 293×175×175 box does not map onto an EN L-size. Left blank rather than guessed. UNVERIFIED whether any standard EN equivalent exists.

**Encode these rules too:**
- `R` suffix = **positive terminal on the right, viewed from the front with the terminals toward you.** A `51` (+ left) and a `51R` (+ right) are the same box, take the same hold-down, and will not both work with the factory cable routing — the positive cable may be stretched across the top of the battery or simply not reach. Surface this in the picker with a diagram; it's the single most common user error.
- **H-series ⇄ BCI:** `H4↔140R`, `H5↔47`, `H6↔48`, `H7↔94R`, `H8↔49`, and `T5↔96R` (a low-profile H5). Note the series does **not** start at H5. Users read the H-number off European-market batteries. Accept both and normalise.
- AGM in the same group **typically** runs **+50–150 CCA** over flooded — *a rule of thumb, varies by manufacturer and model, not a spec.* More importantly, AGM has a meaningfully different OCV–SoC curve (full-charge resting OCV sits noticeably higher than flooded), which matters directly to your SoC estimator, so chemistry is not cosmetic metadata.

---

## 5. VIN decoding — NHTSA vPIC (verified live, today)

**Free, public, no API key, no auth header.** All results below are from actual calls made on 2026-08-20.

**Base URL:** `https://vpic.nhtsa.dot.gov/api/vehicles/`

```bash
curl "https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/5YJ3E1EA8KF317633?format=json"
```

```json
{
  "Count": 1,
  "Message": "Results returned successfully...",
  "Results": [{
    "Make": "TESLA", "Model": "Model 3", "ModelYear": "2019",
    "BodyClass": "Sedan/Saloon", "VehicleType": "PASSENGER CAR",
    "FuelTypePrimary": "Electric",
    "ElectrificationLevel": "BEV (Battery Electric Vehicle)",
    "ErrorCode": "0",
    "ErrorText": "0 - VIN decoded clean. Check Digit (9th position) is correct"
  }]
}
```

**Endpoints that matter to you:**

| Endpoint | Verified result |
|---|---|
| `DecodeVinValues/{vin}?format=json` | **Use this.** Flat object, **154 keys, 65 non-empty** for a real VIN (**56** if you also discard `"Not Applicable"`). *(Corrected — the earlier "42" figure was wrong.)* |
| `DecodeVin/{vin}?format=json` | Verbose — rows of `{Variable, Value, ValueId}`. More parsing, no more data. |
| `DecodeVINValuesBatch` (POST) | Works. Body: `data=VIN,year;VIN,year` — **semicolon between records, comma before year**. Decoded 3 VINs in one call, `Count: 3`, per-record `ErrorCode`. Ideal for fleet backfill. |
| `GetMakesForVehicleType/car` | **195 makes** (clean) |
| `GetModelsForMakeYear/make/ford/modelyear/2016/vehicletype/car` | **7 models** — and **not fully clean**: returns `Focus, Fusion, Mustang, Taurus, Fiesta, C-Max, '34`. That last entry is junk. |

**Rate limits:** no key, no documented limit, and **no rate-limit headers exposed** — confirmed by inspecting response headers (only `cache-control: no-cache`, HSTS, `x-content-type-options`, `x-frame-options`). 15 rapid sequential requests all returned `200`. Don't take that as licence: cache aggressively (a VIN decode is immutable — cache forever) and proxy server-side. Note the server sends `no-cache`, so **your caching must be a deliberate application-layer decision**; nothing upstream will do it for you.

**Does it return anything battery-related? This is the important trap.**

The response contains `BatteryA`, `BatteryA_to`, `BatteryV`, `BatteryV_to`, `BatteryKWh`, `BatteryKWh_to`, `BatteryType`, `BatteryCells`, `BatteryModules`, `BatteryPacks`, `BatteryInfo`, `ChargerLevel`, `ChargerPowerKW`. **A developer will see these and assume the problem is solved. It isn't.**

1. They describe the **EV traction pack**, never the 12V starter battery.
2. **They are empty in practice.** Tested live against a 2019 Tesla Model 3 and a Nissan Leaf VIN — both correctly identified as BEV, and **every single `Battery*` and `Charger*` field came back `""`.** They're optional manufacturer-submitted fields that largely go unpopulated.

**vPIC gives you zero information about the 12V battery. No group size, no CCA, no OEM part number.** Its value to you is Year/Make/Model/Engine — which you then use to *suggest a likely group size* from your own YMM→group mapping, and to label the vehicle in the fleet list.

**Other real-world quirks, all verified live:**
- `GetAllMakes` returns **12,338** makes — the first four alphabetically are `#1 ALPINE CUSTOMS`, `1/OFF KUSTOMS, LLC`, `102 IRONWORKS, INC.`, `12832429 CANADA INC.` It's NHTSA's manufacturer registry, not a car-brand list. Never put it in a picker.
- Unfiltered `GetModelsForMakeYear/make/ford/modelyear/2016` returns **43** entries including `Affordable Aluminum`, `Travel Park`, `Bradford Built`, `CRANFORD RADIATOR INC.`, `Eagle Ford Tanks & Trailers LLC` alongside `Mustang`. **Always pass `vehicletype`.**
- ⚠️ **But `vehicletype=car` alone is also wrong for a picker.** It drops Edge, Escape, Explorer, F-150, F-250… — i.e. most of Ford's actual lineup. You need the **union of `car` + `truck` + `mpv`**, then de-duplicate, then still filter the junk (`'34` survived the `car` filter).
- Floats come back unrounded: a 2003 Accord reports `DisplacementL: "2.998832712"` (183 ci × 16.387064 cm³). Round for display.
- **A bad check digit still returns `200` with a full decode plus `ErrorCode: "1"`** — verified: a synthetic Leaf VIN decoded to `NISSAN Leaf 2013 BEV` with `ErrorCode: 1`. **Check `ErrorCode`, not the HTTP status.** `ErrorCode` can also be a comma-joined list (`"0,14"` observed in the batch call), so parse it as a set, not a scalar.

### Scanning the VIN barcode

- **Driver's door jamb sticker: Code 39** (USS Code 39, typically without visible start/stop chars). It is the symbology approved for VIN encoding under AIAG / ISO 3779 practice, and is widely reported as present on North American vehicles from the 1981 model year onward — the same year the 17-character VIN was standardised. **Treat "universal since 1981" as a strong generalisation rather than a guarantee**: condition, grey-market imports and some older stock will fail you.
- **Windshield dash plate:** often unbarcoded; newer GM (and some Ford) use **Data Matrix**.
- Both `code39` and `datamatrix` are in `expo-camera`'s supported `barcodeTypes` set.

**Reliability in practice is mixed** — glare through windshield glass, low light in the door jamb, sharp angles, and dirt all bite. Code 39 has no mandatory check digit, so a partial read can produce a *plausible wrong VIN*. **Always validate the VIN check digit (position 9) client-side before calling vPIC**, and always show the decoded Year/Make/Model for confirmation. Keep manual entry equally prominent — 17 characters is annoying but it's the path that always works.

---

## 6. Other free vehicle-data APIs

Honestly: **vPIC is the only free one worth building on**, and it's enough for an "add a vehicle" flow.

- **NHTSA Recalls / Safety Ratings** (`api.nhtsa.gov`) — free, same family. Not useful for battery, possibly a nice fleet-owner touch later.
- **CarQuery** — free tier exists, but unreliable uptime and murky licensing. Don't depend on it. *(UNVERIFIED as of today; check its current status before relying on it either way.)*
- **Static YMM datasets on npm/GitHub** — fine as an offline fallback for the picker when there's no network, **but verify the specific package's maintenance status and licence before depending on it**; this category churns and abandonware is common. Generating your own list from vPIC (below) avoids the dependency entirely. Since your device provisioning is BLE-first, **an offline-capable vehicle picker genuinely matters**: a user commissioning a device in a garage or driveway may have no connectivity at all.

Recommended: ship a static YMM list for offline, use vPIC when online, and build that static list from `GetMakesForVehicleType` across **`car` + `truck` + `mpv`** (not `car` alone), de-duplicated and junk-filtered.

---

## 7. OCR — yes, this is viable, and it's your highest-value scan

`expo-camera` handles barcodes but **does not do text recognition**. You need a separate module.

**npm state verified against the registry, 2026-08-20.** All eight packages below exist; versions confirmed. Publish dates confirmed where noted; weekly-download figures are **unverified snapshots** and will drift.

| Package | Latest | Published | Weekly DL | Verdict |
|---|---|---|---|---|
| `expo-camera` | **57.0.4** ✓ | *(date UNVERIFIED)* | — | Barcodes. Actively maintained. **But read the SDK 57 note below before assuming barcodes work.** |
| `@react-native-ml-kit/text-recognition` | **2.0.0** ✓ | **2025-09-01** ✓ | ~39k *(unverified)* | **Recommended.** Still-image OCR, on-device, free. |
| `react-native-vision-camera` | **5.2.2** ✓ | *(date UNVERIFIED)* | ~506k *(unverified)* | Best for realtime frame OCR; heavier integration. |
| `@infinitered/react-native-mlkit-text-recognition` | **5.0.1** ✓ | **2025-11-25** ✓ | — | Solid alternative, Infinite Red maintained. |
| `expo-mlkit-ocr` | **0.2.7** ✓ | **2026-05-06** ✓ | ~3.8k *(unverified)* | Expo Modules API, ML Kit Text Recognition v2, iOS+Android. Younger, smaller. |
| `react-native-mlkit-ocr` | **0.3.0** ✓ | **2023-04-13** ✓ | ~3.8k *(unverified)* | **Stale — avoid.** |
| `vision-camera-ocr` | **1.0.0** ✓ | **2022-02-21** ✓ | — | **Unmaintained** — single release, no updates since Feb 2022. Not formally deprecated on npm, but it predates VisionCamera v3's frame-processor rewrite and will not work against v5. Avoid. |

**Recommendation: `expo-camera` for barcodes + `@react-native-ml-kit/text-recognition` for a still capture.** On-device, free, no network, no per-scan cost, no PII leaving the phone. **Take a photo, then OCR the saved image, then regex it** — note this is a *still-image* API taking a file URI; it cannot be fed the live barcode preview frame. You don't need realtime frame processing for a static label — that's a lot of complexity for no gain here.

**Build-level gotchas:**

- `expo-barcode-scanner` was **deprecated in SDK 50 and removed in SDK 52**. Use `CameraView` + `onBarcodeScanned` + `barcodeScannerSettings={{ barcodeTypes: [...] }}`. Don't follow old tutorials. `BarCodeScanner.scanFromURLAsync()` → `Camera.scanFromURLAsync()`, which is **QR-only on iOS**.

- ⚠️ **Live, and NOT fully resolved on the current SDK: expo-camera iOS barcode scanning silently compiles to a stub.** *(This is the correction that matters most in this section — the earlier draft had the mechanism, the version, and the resolution status all wrong.)*

  **What actually happened (expo/expo#44491, opened 2026-04-04, closed 2026-04-29; fix PR #44635 merged 2026-04-09):**
  1. When ZXingObjC was pre-built as a **shared SPM dependency**, the resulting xcframework had **no `Modules/module.modulemap`**. `#if canImport(ZXingObjC)` therefore evaluated false and expo-camera compiled a **barcode-scanning stub** — the app logs *"Barcode scanning has been disabled"* at runtime and `onBarcodeScanned` never fires. PR #44635 adds the SPM checkout's public-headers directory as a modulemap fallback.
  2. Separately, `barcodeScannerEnabled: false` in the config plugin was **ineffective on iOS due to an incorrect key in the podspec** — also fixed in #44635.
  3. Separately again, **`expo-modules-autolinking@55.0.19`** assumed any project containing a `packages/` directory was an Expo monorepo, which prevented discovery of the `ExpoCameraBarcodeScanning` and `ZXingObjC` companion pods in `node_modules`.

  **Versions:** broken in **expo-camera 55.0.16**; reported fixed in **55.0.18 with expo 55.0.23**. **⚠️ The thread reports the failure RESURFACING on expo 57**, which is the line `expo-camera@57.0.4` belongs to.

  **Workarounds named in the thread:**
  - *expo 55:* add `buildFromSource: ["expo-camera"]` to `package.json`, or declare `extraPods` via `expo-build-properties`.
  - *expo 57:* set `usePrecompiledModules: false` and explicitly declare both pods — `ZXingObjC` with `modular_headers: true`, plus `ExpoCameraBarcodeScanning`.

  **Do not treat "upgrade to latest" as the fix.** **Smoke-test barcode scanning on a real device build every time you bump expo, expo-camera, or expo-modules-autolinking**, because this class of failure produces *no build error* — it compiles clean, passes CI, and ships broken. If you already declare `modular_headers` via a config plugin for other pods, that plugin is the natural place to pin this too.

- ML Kit is a native module — needs a **dev client / EAS build**. It will not work in Expo Go. (Same constraint your BLE provisioning already imposes, so no new cost.)

**OCR extraction rules** (order matters — this is where naive implementations go wrong):

```
# ⚠️ Match BOTH orders. Labels print "CCA 650" as often as "650 CCA".
CCA:   /(?:(\d{3,4})\s*(?:CCA|COLD\s*CRANK\w*)|(?:CCA|COLD\s*CRANK\w*)\D{0,4}(\d{3,4}))/i
CA:    /(?:(\d{3,4})\s*(?:MCA|CA|CRANKING\s*AMPS?)|(?:MCA|CA|CRANKING\s*AMPS?)\D{0,4}(\d{3,4}))/i
EN:    /(?:(\d{3,4})\s*(?:A\s*)?EN\b|EN\s*(?:50342)?\D{0,4}(\d{3,4}))/i   ← capture, do NOT treat as CCA
RC:    /RC\D{0,12}(\d{2,3})|(\d{2,3})\s*MIN\.?\s*(?:RC|RESERVE)/i
Ah:    /(\d{2,3})\s*A\.?H\b|\bA\.?H\b\D{0,4}(\d{2,3})/i
Group: /\b(?:GROUP|GRP|BCI)\s*(?:SIZE)?[-# ]?\s*(\d{1,3}[A-Z]{0,2})\b|\b(H[3-9]|T[3-9]|L[0-6])\b/i
PHCA:  /(\d{3,4})\s*PHCA/i        ← Odyssey pulse rating. NOT CCA. Reject as a CCA candidate.
```

**The disambiguation rules are the actual product here:**

- **Never take a bare number as CCA.** Reject unanchored matches outright.
- **CA/MCA runs 20–25% above CCA** and sits right next to it in similar type; accepting it silently would inflate the denominator of your SoH and make every battery read healthier than it is.
- **EN is a different test standard (EN 50342), not SAE CCA.** European-market and H-series labels frequently print an EN figure, sometimes as the *only* cranking number, sometimes alongside SAE CCA. Capture it into a separate field. If you have EN but no CCA, say so on the confirm screen — do not silently substitute.
- **PHCA (pulse hot cranking amps) is not CCA and is much larger** — the Odyssey 35-PC1400T prints 1400 PHCA against 850 CCA. A greedy 4-digit match will grab it.
- **Sanity-bound CCA to 150–1500**, not 200–1200. *(The earlier 200–1200 bound contradicted this document's own Group 31 row at 750–1150 typical and would reject commercial and marine units outright.)* Soft-warn outside 300–1000; hard-reject outside 150–1500.
- **If both CCA and CA/MCA are found, prefer CCA, and flag when their ratio falls outside ~1.15–1.35.** A ratio near 1.0 usually means you matched the same number twice.
- **If OCR yields a part number, prefer the catalog row over the OCR'd CCA** — but show both when they disagree, because a disagreement is exactly the signal that someone fitted a different battery than the case says.

---

## 8. The recommended flow

Your suspicion was right. Here it is concretely, with the failure paths as first-class citizens.

```
COMMISSION A BATTERY
│
├─ [Scan the label]  ── barcode scanner live in the preview ────────────────┐
│   ├─ barcode hit → store {raw, symbology} ALWAYS                          │
│   │   ├─ upc_a OR ean13 (iOS reports UPC-A as ean13 — one branch!)        │
│   │   │      → local catalog?  ── hit ──→ prefill (source: CATALOG)       │
│   │   │                        └ miss ──→ UPC API (server proxy, cached)  │
│   │   │                                   → brand + MPN  (trusted)        │
│   │   │                                   → desc regex   (UNTRUSTED —     │
│   │   │                                      shown greyed, never default) │
│   │   └─ code128 → keep as serial (warranty). Do NOT parse.               │
│   └─ [Capture still] → OCR the SAVED IMAGE (file URI, not the preview     │
│         frame) → CCA / CA / EN / group / RC / Ah → prefill (source: OCR)  │
│                                                                            │
├─ [Confirm screen]  ← EVERY path lands here. Never auto-commit. ───────────┘
│   Group size    [ 35  ▾]     ← BCI picker, always editable
│   Rated CCA     [ 650   ]  ⓘ "read from label"   ← provenance shown
│   Chemistry     [ AGM ▾]     ← affects SoC curve + IR baseline
│   Ah / RC       [ 55 ][100]  ← prefilled from group table if unknown
│   Manufactured  [ 2026-03-27 ] ⓘ "decoded from Optima date code — confirm"
│   Installed     [ 2026-08-20 ] ⓘ "today — change if fitted earlier"
│
└─ [Save] → commission device
```

> **Corrected internal contradiction:** the previous draft put "decoded from Optima date code" against an **Installed** field. A date code is a *manufacture* (or, for Interstate, *shipping*) date. These are two different facts with two different provenances and two different uses — manufacture date feeds calendar-ageing models, install date feeds your service-life and warranty logic. Keep them separate and default `installedAt` to today, not to the decoded date.

**The fallback chain, in strict order:**

1. Local catalog hit on part number (seeded from **manufacturer spec sheets**) → best.
2. UPC API → **brand + MPN** (reliable). Description-regex specs → *suggestion only, visually distinct, never a silent default* — see the 820-vs-850 Odyssey case in §3.
3. OCR of printed CCA → **often better than both**, since it reads the actual battery in front of you.
4. **BCI group picker → typical defaults from the shipped table.**
5. Manual entry.

**Design rules that make this honest:**

- **The confirm screen is never skipped.** Not even on a perfect catalog hit. Users fit batteries that don't match the label on the box, and a wrong rated CCA silently corrupts every future SoH reading.
- **The group-size picker is the primary path, not the fallback.** Make it fast and pleasant — search box, recent picks, "what's in my car?" via VIN→YMM suggestion, and a diagram showing terminal orientation (the `R` problem, viewed from the front with terminals toward you). If the scan works, it just pre-selects. **Build this first; ship the scanner second.** The product must be fully usable by someone who never scans anything — which is also your insurance against the expo-camera barcode regression in §7 taking the whole commissioning flow down with it.
- **Never show a spec you didn't verify without saying so.** A CCA guessed from a group default, a CCA scraped from a marketplace description, and a CCA read off the label must all look different in the UI.

### The part that matters most: provenance

Store where every commissioned number came from:

```ts
type Provenance =
  | 'catalog'        // our own, seeded from manufacturer spec sheets
  | 'ocr'            // read off the physical label
  | 'user'           // typed/confirmed by a human
  | 'group_default'  // BCI table typical value — a GUESS
  | 'upc_api'        // brand/MPN from the UPC lookup
  | 'upc_desc';      // regexed out of marketplace description text — LOW TRUST

interface Measured<T> { value: T; source: Provenance; confirmedByUser: boolean }

interface CommissionedBattery {
  ratedCca:       Measured<number>;
  ratedCaMca?:    Measured<number>;   // kept separately — never coerced to CCA
  ratedEn?:       Measured<number>;   // EN 50342 — a DIFFERENT test, not CCA
  ratedAh?:       Measured<number>;
  ratedRcMin?:    Measured<number>;
  bciGroup:       Measured<string>;
  chemistry:      Measured<'flooded' | 'agm' | 'efb'>;
  manufacturedAt?: Measured<string>;  // from date code — scheme name recorded
  dateCodeScheme?: string;            // e.g. 'enersys_skipEI' | 'deka_skipI' | 'interstate_noskip'
  installedAt:    Measured<string>;   // usually 'user'
  rawBarcode?:    { data: string; symbology: string };  // always keep
}
```

**Why this is load-bearing for your hardware.** The **TI ADS131M02** — verified: 2-channel, simultaneously-sampling, 24-bit delta-sigma, **up to 64 kSPS**, with a 1–128 PGA — measures voltage and current *at the same instant*. That is what makes a real dV/dI internal-resistance measurement during a crank event possible, and it is the genuine technical advantage of this design over every cheap battery monitor. But SoH is reported as a fraction of **rated** CCA. If rated CCA came from a group-size default, it could be off by ±20% — and that error passes straight through to the headline number, unattenuated by however good your ADC is. Worse, if it came from a marketplace description it could be confidently, precisely wrong by 4% (the Odyssey case) with no visible signal that anything is off.

So:

- **`source: 'group_default' | 'upc_desc'` → show SoH as a band, not a number** ("Good — 70–85%"), and prompt the user to confirm the label rating to sharpen it. A 24-bit simultaneous-sampling front end deserves better than a guessed denominator.
- **`source: 'ocr' | 'user' | 'catalog'` → show a point estimate.**
- **Track `confirmedByUser` independently of `source`.** A catalog value the user glanced past is weaker evidence than an OCR value they actively corrected.
- You can also **cross-check**: measured internal resistance implies a rough CCA. If the measured IR is wildly inconsistent with the entered rating, flag it — that catches typos, an EN figure mistakenly entered as CCA, *and* a user who fitted a different battery than they told you.

This turns the barcode limitation from a defect into a feature: the app is explicit about what it knows, and it gets more confident as the user gives it better information. That's a much more trustworthy product than one that prints a confident `SoH: 87%` derived from a number it guessed.

---

## What to ship

**In the app bundle (offline, no network needed):**

1. The **BCI group table** above — the single highest-value asset here.
2. **Group aliases**: `H4↔140R`, `H5↔47`, `H6↔48`, `H7↔94R`, `H8↔49`, `T5↔96R`, plus `R`-suffix terminal rules and the front-facing viewing convention.
3. **Per-brand date-code decoders** with the **scheme explicitly named per brand** — `enersys_skipEI` (Odyssey/NorthStar), `deka_skipI` (East Penn), `interstate_noskip`, `optima_julian`. **Refuse to guess for unknown brands, and refuse for rebranders (EverStart, NAPA, DieHard) where the plant, not the badge, determines the scheme.** Do not ship an Exide or ACDelco decoder until you have a manufacturer-published table.
4. **A seed catalog** of the ~200 highest-volume `(part number → group, CCA, Ah, RC, chemistry)` rows, **hand-built from manufacturer spec sheets, not from marketplace listings.** Include superseded part numbers as aliases (`35-PC1400T` → `ODP-AGM35`), because part numbers migrate and your catalog key will otherwise miss. Grows from confirmed user scans.
5. A static **YMM list** for the offline vehicle picker, built from the **union of `car` + `truck` + `mpv`**.

**Server-side:**

6. A **cached UPC-lookup proxy** — rate limits and API keys must not live in the client; back off on `X-RateLimit-Remaining`, not on a hardcoded sleep; and be ready for the `/prod/trial` → `/prod/v1` path change on upgrade.
7. A **vPIC proxy with permanent per-VIN caching** (the origin sends `no-cache`, so this is entirely on you), with client-side check-digit validation before the call and `ErrorCode` parsed as a set.
8. An endpoint that accepts **confirmed** commissioning data to grow the shared catalog — with the user's consent, and only for `source: 'ocr' | 'user' | 'catalog'` rows with `confirmedByUser: true`. **Never `group_default` or `upc_desc`** — feeding guesses back into the catalog is how a seed database quietly poisons itself.

**Do not build:** a battery-spec API integration. It does not exist at a price or licence an MVP can carry. ACES/PIES is the correct answer later — realistically **$2,500/yr for the entry-level member bundle, or $3,150–$8,625/yr member (up to $12,075 non-member) for standalone light-duty VCdb**, plus PIES/PAdb, plus the brands' own PIES files — once volume justifies it.

---

**Verification status of sources used**

*Verified live during this review:* NHTSA vPIC (`DecodeVinValues`, `DecodeVINValuesBatch`, `GetAllMakes`, `GetMakesForVehicleType`, `GetModelsForMakeYear`, response headers) · npm registry entries for all eight OCR/camera packages · expo/expo issue #44491 and PR #44635 · Optima's own date-code page · UPCitemdb developer docs · Auto Care subscription pricing page · Expo camera SDK docs.

*Consulted and cross-checked, aggregated sources:* [BCI group size chart](https://www.batteryequivalents.com/bci-battery-group-size-chart.html) · [BCI official group sizes PDF](https://batterycouncil.org/wp-content/uploads/2023/10/BCI-Group-Sizes.pdf) · [Battery date code reference](https://www.batteriesinaflash.com/how-to-read-battery-manufacturer-date-codes) · [EnerSys/Odyssey serial & date codes (PDF)](https://www.odysseybattery.com/wp-content/uploads/sites/2/Battery-Date-Codes-and-Serial-Numbers-010521.pdf) · Odyssey 35-PC1400T manufacturer spec sheet · [Apple TN2325 (UPC-A reported as EAN-13)](https://developer.apple.com/library/archive/technotes/tn2325/_index.html) · [Margelo React Native barcode scanning guide](https://margelo.com/blog/react-native-barcode-scanner) · [TI ADS131M02 datasheet](https://www.ti.com/lit/ds/symlink/ads131m02.pdf) · [Auto Care ACES/PIES API release](https://www.autocare.org/news/latest-news/details/2025/01/07/auto-care-association-releases-api-for-aces-pies-ipo-reference-databases).

*Explicitly UNVERIFIED and flagged inline:* the 50–70% barcode hit-rate estimate · Motorcraft/ACDelco/Exide/DieHard/NAPA date-code schemes · npm weekly-download figures and two publish dates · CarQuery's current status · any EN equivalent for BCI Group 41 · the AGM `+50–150 CCA` rule of thumb.
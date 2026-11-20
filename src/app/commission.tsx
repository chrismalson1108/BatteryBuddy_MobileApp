import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View, Text, TextInput, Pressable, Alert, KeyboardAvoidingView, Platform } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useRouter } from '../ui/nav';
import { useShallow } from 'zustand/react/shallow';

import * as DB from '../db';
import { supabase } from '../lib/supabase';
import { useApp } from '../state/store';
import { commissionDeviceId } from '../domain/transport';
import { CHEMISTRY_LABEL, Chemistry, type DeviceConfig } from '../device/contract';
import {
  ccaForSave, ccaSourceText, dateCodeToEpoch, fillCca, findGroup, groupCca, groupDefaults, relabelTyped, searchGroups, typedCca,
  RATING_STANDARD_CHOICES, type BarcodeReading, type CcaField, type CcaSource, type GroupSpec, type RatingStandard,
} from '../domain/batteryCatalog';
import { awaitScan, cancelScan } from '../lib/scanBus';
import { lookupBarcode } from '../lib/barcodeLookup';
import { factsSummary, listingCcaSource } from '../domain/productLookup';
import { SAME_RATING_TEXT, commissionInstalledAt, sameRatingAsOutgoing } from '../domain/configWriteBack';
import { commissionOfferPath, wifiSetupOffer } from '../domain/wifiUplink';
import { dismissWifiPrompt, rememberBoardWifi } from '../state/boardWifi';
import type { WifiLink } from '../device/contract';
import { Body, Button, Caption, Card, Divider, Heading, Pill, Row, Screen, SectionHeader, Title } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';

type Step = 'vehicle' | 'battery' | 'details' | 'confirm';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const THIS_YEAR = new Date().getFullYear();
const THIS_MONTH = new Date().getMonth();
/** Lead-acid rarely lasts beyond a decade; twelve years back covers any real battery. */
const YEAR_CHOICES = Array.from({ length: 13 }, (_, i) => THIS_YEAR - i);

/** Which fields a catalog hit actually carried, for copy that does not overstate it. */
function specNames(h: { groupSize: unknown; cca: unknown; ah: unknown; chemistry: unknown }): string[] {
  const n: string[] = [];
  if (h.groupSize) n.push('group size');
  if (h.cca) n.push('CCA');
  if (h.ah) n.push('Ah');
  if (h.chemistry != null) n.push('chemistry');
  return n;
}

export default function CommissionScreen() {
  const t = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ vehicleId?: string; deviceId?: string; replace?: string }>();
  // ⚠️ A SELECTOR, NOT A BARE CALL. The bare form subscribes to the whole
  // store, and while connected the store changes twice a second (telemetry,
  // liveSoc) - so every frame re-rendered a form the user is typing into
  // (appA:APP-09 item 3). useShallow re-renders only when one of these four
  // actually changes.
  const { fleet, transport, activeDeviceId, refreshFleet } = useApp(useShallow((s) => ({
    fleet: s.fleet, transport: s.transport, activeDeviceId: s.activeDeviceId, refreshFleet: s.refreshFleet,
  })));

  const existing = fleet.find((f) => f.vehicle.id === params.vehicleId);
  const isReplacing = params.replace === '1';
  const isEditing = !!existing && !isReplacing;

  const [step, setStep] = useState<Step>(existing ? 'battery' : 'vehicle');
  const [saving, setSaving] = useState(false);
  // Set once the save has landed and the connected board can take WiFi: the
  // optional last step (domain/wifiUplink.wifiSetupOffer). null = no offer.
  const [wifiOffer, setWifiOffer] = useState<{ vehicleId: string; deviceId: string; configured: boolean; ssid: string } | null>(null);
  // ⚠️ OPEN BY DEFAULT WHEN THERE IS SOMETHING TO SEE. Collapsing a section that
  // already holds the user's own typed values hides them behind a control they
  // have no reason to press, and "the app lost my brand" is the report that
  // follows. Only a fresh, empty battery starts collapsed.
  const [showMore, setShowMore] = useState(false);

  // vehicle
  const [name, setName] = useState(existing?.vehicle.name ?? '');
  const [make, setMake] = useState(existing?.vehicle.make ?? '');
  const [model, setModel] = useState(existing?.vehicle.model ?? '');
  const [year, setYear] = useState(existing?.vehicle.year ? String(existing.vehicle.year) : '');

  // battery
  const b = isReplacing ? null : existing?.battery;
  // Opened once, when there is something to see. Not a plain initialiser
  // because `b` is derived further down than the state hooks.
  useEffect(() => {
    if (b?.rated_ah || b?.brand) setShowMore(true);
  }, [b?.rated_ah, b?.brand]);
  const [groupQuery, setGroupQuery] = useState('');
  const [group, setGroup] = useState<GroupSpec | null>(b?.group_size ? findGroup(b.group_size) : null);
  const [chemistry, setChemistry] = useState<Chemistry>((b?.chemistry ?? Chemistry.Flooded) as Chemistry);
  // ⚠️ THE RATING AND WHERE IT CAME FROM TRAVEL TOGETHER (plan B4.3, SOH-9).
  // Health widens its band for a catalogue midpoint or a listing's title
  // (bands.ts sohTerms), so every write to the field says which it was:
  // typed ('label' or 'user'), a barcode that encodes it ('label'), a battery
  // entered before (its own source), a listing ('barcode-title') or a group
  // default ('catalog-midpoint'). An unedited stored value keeps its source.
  const [ccaField, setCcaField] = useState<CcaField>({
    text: b?.rated_cca ? String(b.rated_cca) : '',
    source: b?.rated_cca ? (b.rated_cca_source ?? null) : null,
  });
  const cca = ccaField.text;
  const [fromLabel, setFromLabel] = useState(b?.rated_cca_source === 'label');
  const [standard, setStandard] = useState<RatingStandard | null>(b?.rating_standard ?? null);
  const [ah, setAh] = useState(b?.rated_ah ? String(b.rated_ah) : '');
  const [brand, setBrand] = useState(b?.brand ?? '');
  const [installedAt, setInstalledAt] = useState<number>(b?.installed_at ?? Math.floor(Date.now() / 1000));
  const [scan, setScan] = useState<BarcodeReading | null>(null);
  const [recalled, setRecalled] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [lookupNote, setLookupNote] = useState<string | null>(null);

  const installedDate = new Date(installedAt * 1000);
  const selMonth = installedDate.getMonth();
  const selYear = installedDate.getFullYear();
  /**
   * ⚠️ LOCAL TIME, AND MIDDAY RATHER THAN MIDNIGHT. Building the instant from
   * a UTC slice puts a January date into the previous December for anybody
   * west of Greenwich, which is the same class of bug that once filed a
   * 31 December expense into the next tax year. Midday additionally survives
   * the one-hour shove a daylight-saving transition gives midnight, which can
   * otherwise land the date on the last day of the previous month.
   */
  const setMonthYear = (m: number, y: number) =>
    setInstalledAt(Math.floor(new Date(y, m, 1, 12, 0, 0).getTime() / 1000));

  useEffect(() => () => cancelScan(), []);

  const openScanner = () => {
    awaitScan(async (r) => {
      setScan(r);
      if (r.groupSize) {
        const g = findGroup(r.groupSize);
        if (g) { setGroup(g); applyGroup(g); }
      }
      // A rating the label's own code encodes ("650CCA", Motorcraft's
      // BXT-<group>-<CCA>) is read off the label: it overrides, as before.
      if (r.cca) setCcaField({ text: String(r.cca), source: 'label' });
      // ⚠️ NOT WHILE EDITING THIS BATTERY. The label's date code is when it was
      // MADE, usually months before it went in, and firmware 0.31.1 reads a new
      // install date as a battery swap - re-scanning to fill in the brand would
      // wipe the board's Rin baseline and a real "sharp rise" warning. It is
      // still one tap away on the "use this" row below.
      if (r.dateCodes.length && !b) setInstalledAt(dateCodeToEpoch(r.dateCodes[0]));

      // ⚠️ THE SCAN CANNOT LOOK SPECS UP, SO IT REMEMBERS THEM INSTEAD. No
      // public database maps a car-battery barcode to its CCA and Ah - the
      // codes are manufacturer or retailer internal - and interpretBarcode()
      // only recovers what happens to be encoded in the string itself, which
      // for most labels is nothing. What IS reliable is that the same SKU scans
      // the same code, so the ratings typed for the first battery of a type
      // fill in the second, and a replacement of the same part fills itself in.
      //
      // Local first, then the mirror: a battery commissioned on another phone
      // under the same account should count as "entered before".
      try {
        let known = await DB.batteryByBarcode(r.raw);
        if (!known) {
          const sb = supabase();
          if (sb) {
            const { data } = await sb.from('batteries')
              .select('*').eq('barcode_raw', r.raw)
              .order('installed_at', { ascending: false }).limit(1);
            if (data?.length) known = data[0] as any;
          }
        }
        if (known) {
          // Only into fields the user has not already filled, and never over
          // something the barcode itself encoded - a remembered value is weaker
          // evidence than one printed on the label.
          if (known.rated_cca && !r.cca) {
            // ⚠️ AN UNRECORDED SOURCE STAYS UNRECORDED (B4.3 review). A battery
            // saved before the column existed may have had its CCA filled from
            // a group midpoint; calling it 'user' would claim it was typed, and
            // editing the same battery directly keeps NULL - the two must agree.
            const src: CcaSource | null = known.rated_cca_source ?? null;
            setCcaField((f) => fillCca(f, known!.rated_cca, src));
          }
          if (known.rated_ah) setAh((a) => a || String(known!.rated_ah));
          if (known.brand) setBrand((b2) => b2 || known!.brand!);
          if (known.group_size && !r.groupSize) {
            const g = findGroup(known.group_size);
            if (g) setGroup((cur) => cur ?? g);
          }
          // ⚠️ NOT `c ?? x`. Chemistry.Flooded is 0 and `c` is never null - it
          // is seeded from the existing battery or defaults to Flooded - so the
          // nullish coalesce always returned the current value and a remembered
          // chemistry was never applied at all. Only override while the user is
          // still on the default, and never over an explicit choice.
          if (known.chemistry != null && !b?.chemistry) {
            setChemistry(known.chemistry as Chemistry);
          }
          setRecalled(known.brand ?? known.group_size ?? 'a battery you entered before');
        }
      } catch { /* a failed recall must not block commissioning */ }

      // ⚠️ LAST, AND ONLY INTO EMPTY FIELDS — THE EVIDENCE HIERARCHY IS THE
      // WHOLE DESIGN. What the barcode itself encodes beats a battery this
      // person typed in while holding it, which beats a retail listing written
      // by a seller. Filling in that order means a lookup can never quietly
      // overwrite a number somebody read off the label.
      try {
        setLooking(true);
        const hit = await lookupBarcode(r.raw);
        if (hit) {
          if (hit.groupSize) {
            const g = findGroup(hit.groupSize);
            if (g) setGroup((cur) => cur ?? g);
          }
          const listed = listingCcaSource(hit);
          if (listed) setCcaField((f) => fillCca(f, hit.cca, listed));
          if (hit.ah) setAh((a) => a || String(hit.ah));
          if (hit.brand) setBrand((b2) => b2 || hit.brand!);
          // Same nullish trap as the recall above: Chemistry.Flooded is 0.
          if (hit.chemistry != null && !b?.chemistry) setChemistry(hit.chemistry);
          setLookupNote(
            hit.foundSpecs
              ? factsSummary({ ...hit, found: specNames(hit) })
              : 'Looked this code up — it is a real product, but its listing does not state the battery specifications.',
          );
        }
      } catch { /* a failed lookup is not a failed commissioning */ }
      finally { setLooking(false); }
    });
    router.push('/scan');
  };

  // The Ah text a group default last put in the field: a later group pick
  // replaces it (another group's midpoint is not evidence), anything typed stays.
  const groupAh = useRef<string | null>(null);
  const applyGroup = (g: GroupSpec) => {
    const d = groupDefaults(g);
    setCcaField((f) => groupCca(f, g));
    const prev = groupAh.current;
    const next = String(d.ratedAh);
    setAh((a) => (!a || a === prev ? next : a));
    groupAh.current = next;
  };

  const results = useMemo(() => searchGroups(groupQuery).slice(0, 8), [groupQuery]);
  // E45 (f): the replacement as it would be saved, against the battery going out.
  const sameAsOutgoing = isReplacing && sameRatingAsOutgoing({
    ...ccaForSave(ccaField, group),
    rated_ah: ah ? Number(ah) : group ? groupDefaults(group).ratedAh ?? null : null,
    group_size: group?.group ?? null,
  }, existing?.battery ?? null);

  const save = async () => {
    setSaving(true);
    try {
      let vehicleId = existing?.vehicle.id ?? params.vehicleId ?? null;

      if (!vehicleId) {
        vehicleId = await DB.createVehicle({
          name: name.trim() || 'My vehicle',
          make: make.trim() || null, model: model.trim() || null,
          year: year ? Number(year) : null,
        });
      } else if (!isReplacing) {
        await DB.updateVehicle(vehicleId, {
          name: name.trim() || 'My vehicle', make: make.trim() || null,
          model: model.trim() || null, year: year ? Number(year) : null,
        });
      }

      // ⚠️ THE ROUTE PARAM WAS THE SCAN FRAGMENT, AND IT WON. The connect
      // screen passed the 4-hex suffix of the advert name ('96AE'), this line
      // preferred it over the id read from DEVICE_INFO, and the result is in
      // the live database: a ghost device row '96AE' paired to the vehicle
      // beside the real 441d645096ae, and a writeConfig guard below that
      // compared the two shapes and was never true - so the board never
      // received its commissioned CCA (W2-079, W1-088). The connected board's
      // id comes first; a route param counts only when it is a real 12-hex id.
      const deviceId = commissionDeviceId(params.deviceId, activeDeviceId, existing?.device?.device_id);

      // ⚠️ ONE MONITOR, ONE ACTIVE VEHICLE. A board is bolted to a car, and
      // every measurement it takes is keyed by device_id rather than by
      // vehicle - so pairing the same monitor to a second car silently merges
      // two batteries' crank histories under one key, and baselineFromCranks
      // would anchor the new vehicle's lifetime health on a battery that was
      // never in it. Refused, with the way out named: archive the other
      // vehicle, which is exactly what you would do having actually moved the
      // hardware.
      if (deviceId) {
        const clash = await DB.pairingConflict(deviceId, vehicleId);
        if (clash) {
          // setSaving is cleared by the finally below; returning here is enough.
          Alert.alert(
            'That monitor is on another vehicle',
            `${clash.name} is already using this monitor. A monitor stays with the car it is fitted to, and its `
            + 'crank history belongs to that battery.\n\n'
            + `If you have physically moved it, archive ${clash.name} first — its measurements are kept.`,
          );
          return;
        }
        await DB.upsertDevice({ device_id: deviceId, vehicle_id: vehicleId, transport: transport?.kind ?? 'ble' });
      }

      const g = group ? groupDefaults(group) : null;
      const rating = ccaForSave(ccaField, group);
      // The date the board will see - firmware 0.31.1 treats a changed one as a
      // battery swap. See commissionInstalledAt.
      const installedFinal = commissionInstalledAt(installedAt, {
        storedForThisBattery: b?.installed_at ?? null,
        outgoingBattery: isReplacing ? existing?.battery?.installed_at ?? null : null,
      });
      const payload = {
        device_id: deviceId,
        chemistry,
        rated_cca: rating.rated_cca,
        rated_cca_source: rating.rated_cca_source,
        rating_standard: standard,
        rated_ah: ah ? Number(ah) : g?.ratedAh ?? null,
        reserve_capacity_min: g?.reserveCapacityMin ?? null,
        group_size: group?.group ?? null,
        brand: brand.trim() || null,
        // ⚠️ KEEP THE EXISTING CODE WHEN NOTHING WAS SCANNED. `scan` is only
        // set by the scanner in THIS session, so editing a battery for any
        // other reason - correcting the CCA, changing the install date - wrote
        // null over the barcode and destroyed the recall that scan-to-fill
        // depends on. The next scan of that battery then had nothing to match.
        barcode_raw: scan?.raw ?? b?.barcode_raw ?? null,
        installed_at: installedFinal,
      };

      if (isReplacing) {
        // ⚠️ DOWNLOAD THE OLD BATTERY'S LAST STARTS BEFORE RECORDING THE SWAP.
        // replaceBattery stamps every still-unassigned crank with the battery
        // being retired, because they were captured before this moment - but
        // only the cranks the phone HOLDS. A start still on the board is
        // downloaded after the swap, lands after the attribution boundary
        // with no battery, and stays unassigned for ever (appB:APP-BATT item
        // 5, W1-075). One sync first, when the board is here; if it fails the
        // swap still goes ahead and the user is told what stays unassigned.
        if (transport && activeDeviceId === deviceId) {
          try {
            await useApp.getState().sync();
          } catch (e: any) {
            Alert.alert(
              "Could not download the old battery's latest starts",
              `The monitor may still hold starts taken on the battery being replaced: ${e?.message ?? e}. `
              + 'They will stay unassigned to either battery rather than be counted against the new one.',
            );
          }
        }
        // A new battery starts a clean health record — the old one is retired,
        // not overwritten, so its history stays intact and the new one is not
        // judged against a dead battery's baseline.
        await DB.replaceBattery(vehicleId, payload);
      } else if (existing?.battery) {
        await DB.updateBattery(existing.battery.id, payload);
      } else {
        const bid = await DB.createBattery({ ...payload, vehicle_id: vehicleId });
        // ⚠️ ADOPT THE CRANKS TAKEN BEFORE THIS. The usual order is pair, crank,
        // sync, then commission - so the first events carry a NULL battery_id
        // and would never belong to any battery. The health baseline is
        // computed per battery, so without this the very cranks a new battery
        // should be anchored on are the ones excluded from it. No boundary
        // (null): this is the vehicle's first battery, so everything unassigned
        // on its board is its own.
        if (deviceId) await DB.adoptOrphanCranks(deviceId, bid, null);
      }

      // Push the commissioning data to the device so its own estimator uses the
      // real capacity and rating rather than firmware defaults.
      if (transport && activeDeviceId === deviceId) {
        try {
          const current = await transport.readConfig();
          const next: DeviceConfig = {
            ...current,
            chemistry,
            ratedCca: payload.rated_cca ?? current.ratedCca,
            ratedAh: payload.rated_ah ?? current.ratedAh,
            reserveCapacityMin: payload.reserve_capacity_min ?? current.reserveCapacityMin,
            installedAt: installedFinal,
          };
          await transport.writeConfig(next);
        } catch (e: any) {
          Alert.alert('Saved locally', `The battery details were saved on this phone, but writing them to the monitor failed: ${e?.message ?? e}`);
        }
      }

      await refreshFleet();

      /* ---- the optional WiFi step (wifi16 boards only) --------------------- *
       * ⚠️ ASKED OF THE CONNECTED BOARD, AND ONLY WHEN IT IS THE ONE JUST
       * COMMISSIONED. A battery swap or an edit never asks (the monitor did not
       * change), a 4 MB board has no GATT.WIFI and nothing changes for it, and
       * a failed read offers nothing rather than guess. The vehicle screen's
       * prompt card is the second chance. */
      let link: WifiLink | null | undefined;
      if (deviceId && transport && activeDeviceId === deviceId) {
        try {
          link = await transport.readWifiLink();
          rememberBoardWifi(deviceId, link);
        } catch { link = undefined; }
      }
      const offer = wifiSetupOffer({
        path: commissionOfferPath({ existingVehicle: !!existing, hadBattery: !!existing?.battery, replacingBattery: isReplacing }),
        link,
      });
      if (offer.offer && deviceId) {
        setWifiOffer({ vehicleId, deviceId, configured: offer.configured, ssid: offer.ssid });
        return;
      }
      router.replace(`/vehicle/${vehicleId}`);
    } catch (e: any) {
      Alert.alert('Could not save', e?.message ?? String(e));
    } finally { setSaving(false); }
  };

  /**
   * "Set up WiFi": the vehicle screen REPLACES this one and the setup screen
   * goes on top of it, so finishing or backing out of setup lands on the
   * vehicle - never back on a form that has already saved.
   */
  const wifiNow = () => {
    if (!wifiOffer) return;
    router.replace(`/vehicle/${wifiOffer.vehicleId}`);
    router.push({ pathname: '/wifi', params: { deviceId: wifiOffer.deviceId } });
  };
  const wifiLater = async () => {
    if (!wifiOffer) return;
    // Declined here: the vehicle screen's card would only ask again a second
    // later. Written BEFORE navigating, so that screen reads it.
    await dismissWifiPrompt(wifiOffer.deviceId).catch(() => {});
    router.replace(`/vehicle/${wifiOffer.vehicleId}`);
  };

  if (wifiOffer) {
    return (
      <Screen>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 80 }}>
          <Title>Saved</Title>
          <Card>
            <Heading>{wifiOffer.configured ? 'This monitor already reports over WiFi' : 'Report over WiFi too?'}</Heading>
            <Body dim style={{ marginTop: space.sm }}>
              {wifiOffer.configured
                ? `It is set up for ${wifiOffer.ssid || 'a network'}. Check it now, so its readings reach your account when your phone isn't near the car?`
                : "This monitor can report over WiFi when your phone isn't near the car - set it up now?"}
            </Body>
            <Caption style={{ marginTop: space.sm }}>
              Optional, and you can do it later from the vehicle page. It needs a WiFi network the monitor can hear from
              where the car is parked.
            </Caption>
          </Card>
          <Button label="Set up WiFi" onPress={wifiNow} />
          <Button label="Not now" variant="ghost" onPress={() => void wifiLater()} />
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 80 }} keyboardShouldPersistTaps="handled">

          <StepDots step={step} skipVehicle={!!existing} />

          {step === 'vehicle' ? (
            <>
              <Title>Which vehicle?</Title>
              <Card>
                <Field label="Name" value={name} onChange={setName} placeholder="Daily driver" autoFocus />
                <Field label="Make" value={make} onChange={setMake} placeholder="Honda" />
                <Field label="Model" value={model} onChange={setModel} placeholder="Civic" />
                <Field label="Year" value={year} onChange={setYear} placeholder="2019" keyboardType="number-pad" />
              </Card>
              <Button label="Next" onPress={() => setStep('battery')} />
            </>
          ) : null}

          {step === 'battery' ? (
            <>
              <Title>{isReplacing ? 'New battery' : 'Which battery?'}</Title>
              <Body dim>
                The fastest route is the barcode. Be aware that most battery barcodes are retail product codes and
                do not carry the specifications — so whatever it yields, check it against the label.
              </Body>

              <Button label="Scan the battery label" onPress={openScanner} />

              {scan ? (
                <Card>
                  <Caption>Scanned code</Caption>
                  <Text selectable style={[T.mono, { color: t.text, marginTop: 2 }]}>{scan.raw}</Text>
                  <Caption style={{ marginTop: space.sm }}>{scan.note}</Caption>
                  {/* ⚠️ SAY THAT THE VALUES WERE REMEMBERED, NOT READ. A number
                      recovered from a previous entry and a number decoded from
                      the label deserve different trust, and filling fields
                      silently would present the first as the second. */}
                  {recalled ? (
                    <Caption style={{ marginTop: space.sm, color: t.good }}>
                      Filled in from {recalled} — you have scanned this code before. Check the values below; nothing
                      here was read off the label.
                    </Caption>
                  ) : null}
                  {/* ⚠️ THE LOOKUP GETS ITS OWN SENTENCE FOR THE SAME REASON THE
                      RECALL DOES. A figure parsed out of a seller's product
                      title is weaker evidence than one printed on the battery,
                      and the user is the only one who can see the battery. */}
                  {looking ? (
                    <Caption style={{ marginTop: space.sm }}>Looking this code up…</Caption>
                  ) : lookupNote ? (
                    <Caption style={{ marginTop: space.sm, color: t.good }}>{lookupNote}</Caption>
                  ) : null}
                </Card>
              ) : null}

              <SectionHeader title="Or pick the group size" />
              <Card>
                <Body dim style={{ marginBottom: space.sm }}>
                  The group size is printed on the label — a number like 35, 65 or 94R. It sets the physical size and
                  narrows the typical rating.
                </Body>
                <TextInput
                  value={groupQuery}
                  onChangeText={setGroupQuery}
                  placeholder="Search group size or car make"
                  placeholderTextColor={t.textFaint}
                  style={{
                    backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md,
                    color: t.text, fontSize: 15, marginBottom: space.sm,
                  }}
                />
                {results.map((g) => (
                  <Pressable
                    key={g.group}
                    onPress={() => { setGroup(g); applyGroup(g); }}
                    style={{
                      padding: space.md, borderRadius: radius.md, marginBottom: 6,
                      backgroundColor: group?.group === g.group ? t.accent + '22' : 'transparent',
                      borderWidth: 1, borderColor: group?.group === g.group ? t.accent : t.border,
                    }}
                  >
                    <Row style={{ justifyContent: 'space-between' }}>
                      <Text style={[T.heading, { color: t.text }]}>
                        {g.group}{g.aka ? ` · ${g.aka.join('/')}` : ''}
                      </Text>
                      <Caption>{g.ccaMin}–{g.ccaMax} CCA</Caption>
                    </Row>
                    <Caption>{g.common}</Caption>
                  </Pressable>
                ))}
              </Card>

              <Button label="Next" onPress={() => setStep('details')} />
              <Button label="Skip — enter details myself" variant="ghost" onPress={() => setStep('details')} />
            </>
          ) : null}

          {step === 'details' ? (
            <>
              <Title>Battery details</Title>
              <Body dim>
                These come off the label. They matter: the rating is what health is measured against, and the
                capacity is what the charge estimate counts into.
              </Body>

              <Card>
                <Caption>Type</Caption>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6, marginBottom: space.md }}>
                  {[Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel].map((c) => (
                    <Pressable
                      key={c}
                      onPress={() => setChemistry(c)}
                      style={{
                        paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.pill,
                        backgroundColor: chemistry === c ? t.accent : t.surfaceAlt,
                      }}
                    >
                      <Text style={[T.caption, { color: chemistry === c ? '#fff' : t.textDim, fontWeight: '600' }]}>
                        {CHEMISTRY_LABEL[c]}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <Caption style={{ marginBottom: space.md }}>
                  This is not cosmetic — an AGM battery rests about 0.15 V higher than a flooded one at the same
                  charge, so the wrong setting reads roughly 10–15% low all the time.
                </Caption>

                {/* ⚠️ CCA IS THE ONLY FIGURE THIS SCREEN ACTUALLY NEEDS, AND IT
                    IS THE ONE PRINTED LARGEST ON EVERY LABEL. Ah asked for a
                    second number of equal apparent importance, so people either
                    hunted for it or typed a guess - and a guessed capacity is
                    worse than a derived one, because coulomb counting divides
                    by it and a wrong Ah scales every state-of-charge reading.
                    The CDR's own relation is C_Ah ~= CCA / 10, so it is derived
                    unless the label says otherwise. */}
                <Field label="Cold cranking amps (CCA)" value={cca} onChange={(v) => setCcaField(typedCca(v, fromLabel))} placeholder="650" keyboardType="number-pad" />
                <Caption style={{ marginTop: -space.xs, marginBottom: space.sm }}>
                  On the label, usually the biggest number. Everything else can be worked out from it.
                </Caption>
                {/* SOH-9: where the rating came from, said plainly, and the
                    switch that records a typed figure as read off the label. */}
                <Row gap={6} style={{ flexWrap: 'wrap', marginBottom: space.xs }}>
                  {([[true, 'Read off the label'], [false, 'My own figure']] as const).map(([v, label]) => (
                    <Pressable
                      key={label}
                      accessibilityRole="button"
                      accessibilityLabel={label}
                      onPress={() => { setFromLabel(v); setCcaField((f) => relabelTyped(f, v)); }}
                      style={{
                        paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill,
                        backgroundColor: fromLabel === v ? t.accent : t.surfaceAlt,
                      }}
                    >
                      <Text style={[T.caption, { color: fromLabel === v ? '#fff' : t.textDim, fontWeight: '600' }]}>{label}</Text>
                    </Pressable>
                  ))}
                </Row>
                {cca || group ? (
                  <Caption style={{ marginBottom: space.sm }}>
                    {ccaSourceText(cca ? ccaField.source : 'catalog-midpoint', group)}
                  </Caption>
                ) : null}
                {/* E45 (f): a replacement typed with exactly the outgoing battery's rating was probably copied from it
                    (Luke's Camry, 2026-11-16). Said beside the field; the save is not blocked. */}
                {sameAsOutgoing ? (
                  <Caption style={{ marginBottom: space.sm, color: t.watch }}>{SAME_RATING_TEXT}</Caption>
                ) : null}
                <Caption>Rating standard on the label (optional)</Caption>
                <Row gap={6} style={{ flexWrap: 'wrap', marginTop: 4, marginBottom: space.sm }}>
                  {([null, ...RATING_STANDARD_CHOICES] as (RatingStandard | null)[]).map((sd) => (
                    <Pressable
                      key={sd ?? 'none'}
                      accessibilityRole="button"
                      accessibilityLabel={sd ?? 'Not stated'}
                      onPress={() => setStandard(sd)}
                      style={{
                        paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill,
                        backgroundColor: standard === sd ? t.accent : t.surfaceAlt,
                      }}
                    >
                      <Text style={[T.caption, { color: standard === sd ? '#fff' : t.textDim, fontWeight: '600' }]}>{sd ?? 'Not stated'}</Text>
                    </Pressable>
                  ))}
                </Row>
                {standard && standard !== 'SAE' ? (
                  <Caption style={{ marginBottom: space.sm }}>
                    {standard} ratings are measured differently from SAE CCA; health compares them as if SAE, with no
                    conversion, and says so.
                  </Caption>
                ) : null}

                <Pressable onPress={() => setShowMore((v) => !v)} hitSlop={8} accessibilityRole="button">
                  <Body style={{ color: t.accent, fontWeight: '600' }}>
                    {showMore ? 'Hide extra details' : 'Add capacity, brand and more'}
                  </Body>
                </Pressable>

                {showMore ? (
                  <>
                    <Field
                      label="Capacity (Ah)"
                      value={ah}
                      onChange={setAh}
                      placeholder={cca ? String(Math.round(Number(cca) / 10)) : '60'}
                      keyboardType="number-pad"
                    />
                    <Caption style={{ marginTop: -space.xs, marginBottom: space.sm }}>
                      {cca
                        ? `Left blank we use ${Math.round(Number(cca) / 10)} Ah, worked out from the CCA. Only enter it if the label says different.`
                        : 'Worked out from the CCA if you leave it blank.'}
                    </Caption>
                    <Field label="Brand (optional)" value={brand} onChange={setBrand} placeholder="Interstate" />
                  </>
                ) : null}
              </Card>

              <SectionHeader title="When was it installed?" />
              <Card>
                <Body dim style={{ marginBottom: space.md }}>
                  Age is a real input to the health estimate — heat wears lead-acid out whether the car is driven or
                  not. If you do not know, the date code on the label is a good approximation.
                </Body>
                {/* ⚠️ MONTH AND YEAR, BECAUSE THAT IS WHAT A BATTERY LABEL
                    CARRIES. This was six relative chips — "6 mo ago", "1 yr
                    ago" — computed as now minus a 30.44-day average, so the
                    only expressible dates were six points on a sliding scale
                    and none of them was a date anybody could read off the
                    battery. Every date code decoder in this file already
                    yields a month and a year; the picker could not accept one. */}
                <Caption style={{ marginBottom: space.xs }}>Month</Caption>
                <Row gap={space.xs} style={{ flexWrap: 'wrap', marginBottom: space.md }}>
                  {MONTH_LABELS.map((label, m) => {
                    const sel = selMonth === m;
                    // A battery cannot have been installed in the future.
                    const future = selYear === THIS_YEAR && m > THIS_MONTH;
                    return (
                      <Pressable
                        key={label}
                        disabled={future}
                        onPress={() => setMonthYear(m, selYear)}
                        style={{
                          paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.pill,
                          backgroundColor: sel ? t.accent : t.surfaceAlt,
                          opacity: future ? 0.35 : 1,
                        }}
                      >
                        <Text style={[T.caption, { color: sel ? '#fff' : t.textDim, fontWeight: '600' }]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </Row>
                <Caption style={{ marginBottom: space.xs }}>Year</Caption>
                <Row gap={space.xs} style={{ flexWrap: 'wrap' }}>
                  {YEAR_CHOICES.map((y) => {
                    const sel = selYear === y;
                    return (
                      <Pressable
                        key={y}
                        onPress={() => setMonthYear(Math.min(selMonth, y === THIS_YEAR ? THIS_MONTH : 11), y)}
                        style={{
                          paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.pill,
                          backgroundColor: sel ? t.accent : t.surfaceAlt,
                        }}
                      >
                        <Text style={[T.caption, { color: sel ? '#fff' : t.textDim, fontWeight: '600' }]}>
                          {y}
                        </Text>
                      </Pressable>
                    );
                  })}
                </Row>
                {scan?.dateCodes.length ? (
                  <>
                    <Divider />
                    <Caption>From the scanned code</Caption>
                    {scan.dateCodes.slice(0, 2).map((d, i) => (
                      <Pressable key={i} onPress={() => setInstalledAt(dateCodeToEpoch(d))} style={{ paddingVertical: 8 }}>
                        <Body>
                          {new Date(d.year, d.month - 1, 1).toLocaleString('en', { month: 'long', year: 'numeric' })}
                          {' '}<Text style={{ color: t.accent }}>use this</Text>
                        </Body>
                        <Caption>{d.explanation}</Caption>
                      </Pressable>
                    ))}
                  </>
                ) : null}
                <Divider />
                <Caption>
                  Selected: {new Date(installedAt * 1000).toLocaleDateString()} ·{' '}
                  {((Math.floor(Date.now() / 1000) - installedAt) / (365.25 * 86400)).toFixed(1)} years old
                </Caption>
              </Card>

              <Button label={isEditing ? 'Save' : 'Finish setup'} onPress={save} loading={saving} />
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

function Field({
  label, value, onChange, placeholder, keyboardType, autoFocus,
}: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  keyboardType?: 'default' | 'number-pad'; autoFocus?: boolean;
}) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: space.md }}>
      <Caption>{label}</Caption>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={t.textFaint}
        keyboardType={keyboardType}
        autoFocus={autoFocus}
        style={{
          backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md,
          color: t.text, fontSize: 16, marginTop: 4,
        }}
      />
    </View>
  );
}

function StepDots({ step, skipVehicle }: { step: Step; skipVehicle: boolean }) {
  const t = useTheme();
  const steps: Step[] = skipVehicle ? ['battery', 'details'] : ['vehicle', 'battery', 'details'];
  const idx = steps.indexOf(step);
  return (
    <Row gap={6} style={{ marginBottom: space.sm }}>
      {steps.map((s, i) => (
        <View key={s} style={{
          flex: 1, height: 4, borderRadius: 2,
          backgroundColor: i <= idx ? t.accent : t.surfaceAlt,
        }} />
      ))}
    </Row>
  );
}

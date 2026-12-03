import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View, Text, TextInput, Pressable, Alert } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';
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
import {
  Body, Button, Caption, Card, ChoiceChips, Disclosure, Divider, Heading, MAX_FONT_SCALE, Row, Screen, SectionHeader, Title,
} from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';
import { SetupSheet, useSheetColumn } from '../ui/setup/sheet';
import { StepStrip } from '../ui/setup/StepStrip';

type Step = 'vehicle' | 'battery' | 'details' | 'confirm';

/** The step strip's word for each step (spec A.8.11: "Vehicle · Battery · Details"). */
const STEP_LABEL: Record<Step, string> = { vehicle: 'Vehicle', battery: 'Battery', details: 'Details', confirm: 'Confirm' };

const CHEMISTRY_CHOICES = [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel].map((c) => ({ value: c, label: CHEMISTRY_LABEL[c] }));
const STANDARD_CHOICES: readonly { value: RatingStandard | 'none'; label: string }[] = [
  { value: 'none', label: 'Not stated' }, ...RATING_STANDARD_CHOICES.map((sd) => ({ value: sd, label: sd })),
];
const CCA_SOURCE_CHOICES = [{ value: 'label', label: 'Read off the label' }, { value: 'own', label: 'My own figure' }] as const;
/** A typed year, or null: "20l9" is not a year, and NaN must never reach the vehicles table. */
const yearOrNull = (y: string): number | null => {
  const n = Number(y.trim());
  return y.trim() && Number.isInteger(n) ? n : null;
};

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
  // E46 (spec A.8.11): the discard guard sets this sheet's own options; nothing but setOptions is called on it.
  const nav = useNavigation();
  // The wifi step's column (the form's is SetupSheet's): content <= 560, measured from the sheet (spec A.3.1).
  const sheet = useSheetColumn();
  const router = useRouter();
  // `step: 'vehicle'` with an existing vehicle opens its details, pre-filled, to edit (spec A.8.11).
  const params = useLocalSearchParams<{ vehicleId?: string; deviceId?: string; replace?: string; step?: string }>();
  // ⚠️ A SELECTOR, NOT A BARE CALL. The bare form subscribes to the whole
  // store, and while connected the store changes twice a second (telemetry,
  // liveSoc) - so every frame re-rendered a form the user is typing into
  // (appA:APP-09 item 3). useShallow re-renders only when one of these four
  // actually changes.
  const { fleet, transport, activeDeviceId, refreshFleet, pushToCloud } = useApp(useShallow((s) => ({
    fleet: s.fleet, transport: s.transport, activeDeviceId: s.activeDeviceId, refreshFleet: s.refreshFleet,
    pushToCloud: s.pushToCloud,
  })));

  const existing = fleet.find((f) => f.vehicle.id === params.vehicleId);
  const isReplacing = params.replace === '1';
  const isEditing = !!existing && !isReplacing;
  // Edit vehicle details: the vehicle step alone, for a vehicle this device holds. Replacing a battery still starts at
  // Battery whatever the param says.
  const editVehicle = isEditing && params.step === 'vehicle';
  const flow: Step[] = editVehicle ? ['vehicle'] : existing ? ['battery', 'details'] : ['vehicle', 'battery', 'details'];

  const [step, setStep] = useState<Step>(existing && !editVehicle ? 'battery' : 'vehicle');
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
  // ⚠️ EVERY SAVED VALUE THE SECTION HOLDS, not only Ah and brand: the rating standard (and its non-SAE caveat) and a
  // CCA recorded as read off the label live there too, and were always on view before the section existed.
  useEffect(() => {
    if (b?.rated_ah || b?.brand || b?.rating_standard || b?.rated_cca_source === 'label') setShowMore(true);
  }, [b?.rated_ah, b?.brand, b?.rating_standard, b?.rated_cca_source]);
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
          year: yearOrNull(year),
        });
      } else if (!isReplacing) {
        await DB.updateVehicle(vehicleId, {
          name: name.trim() || 'My vehicle', make: make.trim() || null,
          model: model.trim() || null, year: yearOrNull(year),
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
   * E46 (spec A.8.11): Edit vehicle details. The existing DB.updateVehicle (it stamps updated_at, so the next push
   * carries the rename), then refreshFleet and a push, as Archive does. Nothing about the battery or the monitor is
   * touched, and nothing is written to the board.
   */
  const saveVehicle = async () => {
    if (!existing) return;
    setSaving(true);
    try {
      await DB.updateVehicle(existing.vehicle.id, {
        name: name.trim() || 'My vehicle', make: make.trim() || null, model: model.trim() || null, year: yearOrNull(year),
      });
      await refreshFleet();
      void Promise.resolve(pushToCloud?.()).catch(() => {});
      router.back();
    } catch (e: any) {
      Alert.alert('Could not save', e?.message ?? String(e));
    } finally { setSaving(false); }
  };

  // ---- the discard guard (spec A.8.11) ------------------------------------------------------------------------- //
  // "Unsaved input" is any field that differs from what the screen opened with (a scan counts). With none, the sheet
  // swipes down as it always has. With some, the swipe is off and the header's Cancel asks first.
  // ⚠️ setOptions ONLY: NOT usePreventRemove / beforeRemove. Most screen tests mock expo-router with nothing but
  // setOptions on the navigation object, and both commission renderers would crash.
  const [opened] = useState(() => ({
    name, make, model, year, group: group?.group ?? null, chemistry, cca, fromLabel, standard, ah, brand, installedAt,
  }));
  const dirty = !!scan || name !== opened.name || make !== opened.make || model !== opened.model || year !== opened.year
    || (group?.group ?? null) !== opened.group || chemistry !== opened.chemistry || cca !== opened.cca
    || fromLabel !== opened.fromLabel || standard !== opened.standard || ah !== opened.ah || brand !== opened.brand
    || installedAt !== opened.installedAt;
  const guarded = dirty && !wifiOffer;
  useEffect(() => {
    const cancel = () => {
      if (!guarded) { router.back(); return; }
      // Spec A.8.11's title on every path, editing included.
      Alert.alert('Discard setup?', undefined, [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => router.back() },
      ]);
    };
    nav?.setOptions?.({
      gestureEnabled: !guarded,
      ...(editVehicle ? { title: 'Edit vehicle' } : null),
      headerLeft: wifiOffer ? undefined : () => (
        <Pressable testID="commission-cancel" onPress={cancel} accessibilityRole="button" hitSlop={8}
          style={{ minHeight: 44, justifyContent: 'center' }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: t.link, fontSize: 17 }}>Cancel</Text>
        </Pressable>
      ),
    });
  }, [nav, guarded, wifiOffer, editVehicle, router, t]);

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
        <ScrollView onLayout={sheet.onLayout}
          contentContainerStyle={[sheet.style, { paddingTop: space.lg, gap: space.md, paddingBottom: 80 }]}>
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

  // ---- the action row, pinned above the keyboard (spec A.8.11) ---------------------------------------------------- //
  // [Back] on every step after the first of this flow; every value stays in this screen's state, so going back and
  // forward again keeps it all.
  const at = Math.max(0, flow.indexOf(step));
  const back = at > 0 ? flow[at - 1] : null;
  const next = at < flow.length - 1 ? flow[at + 1] : null;
  const footer = (
    <>
      {back ? <Button label="Back" variant="secondary" fullWidth={false} testID="commission-back" onPress={() => setStep(back)} /> : null}
      {editVehicle ? (
        <Button label="Save" testID="commission-save" style={{ flex: 1 }} onPress={() => void saveVehicle()} loading={saving} />
      ) : next ? (
        <Button label="Next" testID="commission-next" style={{ flex: 1 }} onPress={() => setStep(next)} />
      ) : (
        <Button label={isEditing ? 'Save' : 'Finish setup'} testID="commission-finish" style={{ flex: 1 }} onPress={save} loading={saving} />
      )}
    </>
  );

  return (
    <Screen>
      <SetupSheet footer={footer} testID="commission-sheet">

          {flow.length > 1 ? <StepStrip steps={flow.map((s) => STEP_LABEL[s])} current={at} testID="commission-steps" /> : null}

          {step === 'vehicle' ? (
            <>
              <Title>{editVehicle ? 'Vehicle details' : 'Which vehicle?'}</Title>
              <Card>
                <Field label="Name" value={name} onChange={setName} placeholder="Daily driver" autoFocus={!editVehicle} />
                <Field label="Make" value={make} onChange={setMake} placeholder="Honda" />
                <Field label="Model" value={model} onChange={setModel} placeholder="Civic" />
                <Field label="Year" value={year} onChange={setYear} placeholder="2019" keyboardType="number-pad" />
              </Card>
            </>
          ) : null}

          {step === 'battery' ? (
            <>
              <Title>{isReplacing ? 'New battery' : 'Which battery?'}</Title>
              <Button label="Scan the battery label" onPress={openScanner} />
              {/* E46 A.9 row 51. */}
              <Caption>Scanning is quickest. Most barcodes only identify the product, so check what we read against the label.</Caption>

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
                    <Caption style={{ marginTop: space.sm, color: t.goodText }}>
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
                    <Caption style={{ marginTop: space.sm, color: t.goodText }}>{lookupNote}</Caption>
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
                  maxFontSizeMultiplier={MAX_FONT_SCALE}
                  style={{
                    backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, minHeight: 44,
                    color: t.text, fontSize: 16, marginBottom: space.sm,
                  }}
                />
                {results.map((g) => {
                  const sel = group?.group === g.group;
                  return (
                    <Pressable
                      key={g.group}
                      testID={`commission-group-${g.group}`}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: sel }}
                      onPress={() => { setGroup(g); applyGroup(g); }}
                      style={{
                        minHeight: 44, padding: space.md, borderRadius: radius.md, marginBottom: 6,
                        backgroundColor: sel ? t.goodTint : 'transparent',
                        borderWidth: 1, borderColor: sel ? t.goodText : t.border,
                      }}
                    >
                      <Row style={{ justifyContent: 'space-between' }}>
                        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.heading, { color: sel ? t.goodText : t.text }]}>
                          {g.group}{g.aka ? ` · ${g.aka.join('/')}` : ''}
                        </Text>
                        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textDim }]}>{g.ccaMin}–{g.ccaMax} CCA</Text>
                      </Row>
                      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textDim }]}>{g.common}</Text>
                    </Pressable>
                  );
                })}
              </Card>

              {!group && !scan ? (
                <Button label="Enter details myself" variant="ghost" onPress={() => setStep('details')} />
              ) : null}
            </>
          ) : null}

          {step === 'details' ? (
            <>
              <Title>Battery details</Title>
              <Body dim>
                These come off the label. They matter: the rating is what health is measured against, and the
                capacity is what the charge estimate counts into.
              </Body>

              <Card style={{ gap: space.sm }}>
                <Caption>Type</Caption>
                <ChoiceChips testID="commission-chem" accessibilityLabel="Battery type" options={CHEMISTRY_CHOICES}
                  value={chemistry} onChange={(c) => setChemistry(c)} />
                {/* E46 A.9 row 52. ⚠️ "OFF", NOT "LOW": a flooded battery set as AGM reads low, an AGM set as flooded
                    reads HIGH. The original sentence (which says only "low") stays one tap away, verbatim. */}
                <Caption>Pick the type printed on the battery. The wrong type can make the charge read about 10–15% off.</Caption>
                <Disclosure testID="commission-type-why-toggle" title="Why this matters">
                  <Caption>
                    This is not cosmetic — an AGM battery rests about 0.15 V higher than a flooded one at the same
                    charge, so the wrong setting reads roughly 10–15% low all the time.
                  </Caption>
                </Disclosure>

                {/* ⚠️ CCA IS THE ONLY FIGURE THIS SCREEN ACTUALLY NEEDS, AND IT
                    IS THE ONE PRINTED LARGEST ON EVERY LABEL. Ah asked for a
                    second number of equal apparent importance, so people either
                    hunted for it or typed a guess - and a guessed capacity is
                    worse than a derived one, because coulomb counting divides
                    by it and a wrong Ah scales every state-of-charge reading.
                    The CDR's own relation is C_Ah ~= CCA / 10, so it is derived
                    unless the label says otherwise. */}
                <Field label="Cold cranking amps (CCA)" value={cca} onChange={(v) => setCcaField(typedCca(v, fromLabel))} placeholder="650" keyboardType="number-pad" />
                <Caption style={{ marginTop: -space.sm }}>
                  On the label, usually the biggest number. Everything else can be worked out from it.
                </Caption>
                {/* SOH-9: where the rating came from, said plainly, beside the figure (the switch that records a typed
                    figure as read off the label is under More details). */}
                {cca || group ? (
                  <Caption>{ccaSourceText(cca ? ccaField.source : 'catalog-midpoint', group)}</Caption>
                ) : null}
                {/* E45 (f): a replacement typed with exactly the outgoing battery's rating was probably copied from it
                    (Luke's Camry, 2026-11-16). Said beside the field; the save is not blocked. */}
                {sameAsOutgoing ? (
                  <Caption style={{ color: t.watchText }}>{SAME_RATING_TEXT}</Caption>
                ) : null}
              </Card>

              <SectionHeader title="When was it installed?" />
              <Card style={{ gap: space.sm }}>
                <Body dim>
                  Age is a real input to the health estimate — heat wears lead-acid out whether the car is driven or
                  not. If you do not know, the date code on the label is a good approximation.
                </Body>
                {/* ⚠️ MONTH AND YEAR, BECAUSE THAT IS WHAT A BATTERY LABEL
                    CARRIES. This was six relative chips — "6 mo ago", "1 yr
                    ago" — computed as now minus a 30.44-day average, so the
                    only expressible dates were six points on a sliding scale
                    and none of them was a date anybody could read off the
                    battery. Every date code decoder in this file already
                    yields a month and a year; the picker could not accept one.
                    A battery cannot have been installed in the future: this
                    year's later months are not offered. */}
                <Caption>Month</Caption>
                <ChoiceChips testID="commission-month" accessibilityLabel="Month installed"
                  options={MONTH_LABELS.map((label, m) => ({ value: m, label }))
                    .filter((o) => !(selYear === THIS_YEAR && o.value > THIS_MONTH))}
                  value={selMonth} onChange={(m) => setMonthYear(m, selYear)} />
                <Caption>Year</Caption>
                <ChoiceChips testID="commission-year" accessibilityLabel="Year installed"
                  options={YEAR_CHOICES.map((y) => ({ value: y, label: String(y) }))}
                  value={selYear} onChange={(y) => setMonthYear(Math.min(selMonth, y === THIS_YEAR ? THIS_MONTH : 11), y)} />
                {scan?.dateCodes.length ? (
                  <>
                    <Divider />
                    <Caption>From the scanned code</Caption>
                    {scan.dateCodes.slice(0, 2).map((d, i) => (
                      <Pressable key={i} onPress={() => setInstalledAt(dateCodeToEpoch(d))} style={{ paddingVertical: 8, minHeight: 44 }}>
                        <Body>
                          {new Date(d.year, d.month - 1, 1).toLocaleString('en', { month: 'long', year: 'numeric' })}
                          {' '}<Text style={{ color: t.link, fontWeight: '600' }}>use this</Text>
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

              {/* E46 A.8.11: closed for a fresh battery. ⚠️ OPEN WHEN THERE IS SOMETHING TO SEE (the effect above):
                  collapsing a section that already holds the user's own values hides them behind a control they have
                  no reason to press. */}
              <Card>
                <Disclosure testID="commission-more-toggle" title="More details" open={showMore} onToggle={setShowMore}>
                  <View style={{ gap: space.sm, paddingTop: space.xs }}>
                    <Caption>Rating standard on the label (optional)</Caption>
                    <ChoiceChips testID="commission-standard" accessibilityLabel="Rating standard"
                      options={STANDARD_CHOICES} value={standard ?? 'none'}
                      onChange={(sd) => setStandard(sd === 'none' ? null : sd)} />
                    {standard && standard !== 'SAE' ? (
                      <Caption>
                        {standard} ratings are measured differently from SAE CCA; health compares them as if SAE, with no
                        conversion, and says so.
                      </Caption>
                    ) : null}
                    {/* SOH-9: the switch that records a typed figure as read off the label. */}
                    <Caption>Where the CCA figure came from</Caption>
                    <ChoiceChips testID="commission-cca-source" accessibilityLabel="Where the CCA figure came from"
                      options={CCA_SOURCE_CHOICES} value={fromLabel ? 'label' : 'own'}
                      onChange={(v) => { const fl = v === 'label'; setFromLabel(fl); setCcaField((f) => relabelTyped(f, fl)); }} />
                    <Field
                      label="Capacity (Ah)"
                      value={ah}
                      onChange={setAh}
                      placeholder={cca ? String(Math.round(Number(cca) / 10)) : '60'}
                      keyboardType="number-pad"
                    />
                    <Caption style={{ marginTop: -space.sm }}>
                      {cca
                        ? `Left blank we use ${Math.round(Number(cca) / 10)} Ah, worked out from the CCA. Only enter it if the label says different.`
                        : 'Worked out from the CCA if you leave it blank.'}
                    </Caption>
                    <Field label="Brand (optional)" value={brand} onChange={setBrand} placeholder="Interstate" />
                  </View>
                </Disclosure>
              </Card>
            </>
          ) : null}
      </SetupSheet>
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
        accessibilityLabel={label}
        maxFontSizeMultiplier={MAX_FONT_SCALE}
        style={{
          backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, minHeight: 44,
          color: t.text, fontSize: 16, marginTop: 4,
        }}
      />
    </View>
  );
}

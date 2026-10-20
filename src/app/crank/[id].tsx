import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, View, Text, useWindowDimensions, ActivityIndicator, Alert } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import * as DB from '../../db';
import { markFrozenTemps } from '../../lib/tempHealth';
import { fetchCloudWaveform } from '../../lib/sync';
import { resolveCrankTrace } from '../../lib/crankTrace';
import { useApp } from '../../state/store';
import { exportCrank } from '../../lib/export';
import { CFlag, type CrankEvent, type WaveformPoint } from '../../device/contract';
import { CRANK_R_UNCERTAINTY, ccaFromResistance, internalResistance, notAStart, NOT_A_START_TEXT } from '../../domain/estimation';
import { isWeakCrank } from '../../domain/crankQuality';
import { CRANK_FLOOR_V, ccaFactor } from '../../domain/chemistry';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, Pill, Row, Screen, SectionHeader, Stat } from '../../ui/components';
import { CrankWaveformChart } from '../../ui/charts';
import { space, type as T, useTheme } from '../../ui/theme';

export default function CrankDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [deviceId, seqStr] = (id ?? '').split(':');
  const seq = Number(seqStr);
  const t = useTheme();
  const { width } = useWindowDimensions();
  const transport = useApp((s) => s.transport);
  // The exported files name the vehicle, so a CSV that has left the phone still
  // says which car it came from. Falls back to the device id.
  const fleet = useApp((s) => s.fleet);
  const summaryName =
    fleet.find((f) => f.device?.device_id === deviceId)?.vehicle.name ?? deviceId;

  const [event, setEvent] = useState<CrankEvent | null>(null);
  const [wave, setWave] = useState<WaveformPoint[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // ⚠️ WHICH CRANK HAD A MONITOR DOWNLOAD START AND NOT RETURN A TRACE. A
  // link drop cancels the run that was downloading (its error goes with it)
  // and the re-run has no transport, so only something that outlives a run
  // can stop that re-run claiming the trace was never captured (W2-062).
  // Keyed by crank so opening another one does not inherit it; cleared as
  // soon as any run gets the trace.
  const unfinishedFetch = useRef<string | null>(null);

  // ⚠️ `transport` STAYS IN THE DEPS ON PURPOSE: connecting while a trace-less
  // crank is open should fetch it. What it must not do is let an older run
  // finish last. Before the `cancelled` guard, a link drop mid-transfer re-ran
  // this with no transport, which wrote "recorded before the app connected",
  // and then the first run's rejection landed on top - or a late success
  // overwrote a newer screen. Every setState is now gated on the run still
  // being current, the spinner only shows while there is nothing to show (a
  // reconnect no longer blanks a loaded screen), and the note is cleared at
  // the start of each run so a successful refetch does not keep a stale one
  // (W2-062).
  useEffect(() => {
    let cancelled = false;
    const key = `${deviceId}:${seq}`;
    (async () => {
      setNote(null);
      if (!event) setLoading(true);
      try {
        const raw = await DB.getCrank(deviceId, seq);
        // The same frozen-sensor check every other surface applies (tempHealth.ts):
        // no CCA and no "board at N C" from a temperature that was stuck.
        const e = raw ? (await markFrozenTemps(deviceId, [raw]))[0] : raw;
        if (cancelled) return;
        setEvent(e);
        const r = await resolveCrankTrace({
          seq,
          event: e,
          getLocal: () => DB.getWaveform(deviceId, seq),
          fetchCloud: () => fetchCloudWaveform(deviceId, seq),
          saveLocal: (w) => DB.saveWaveform(deviceId, seq, w),
          transport,
          interrupted: unfinishedFetch.current === key,
          onTransportFetch: () => { unfinishedFetch.current = key; },
        });
        // Even a superseded run that got the trace has saved it locally.
        if (r.wave?.length && unfinishedFetch.current === key) unfinishedFetch.current = null;
        if (cancelled) return;
        setWave(r.wave);
        setNote(r.note);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // `event` is read only to decide whether to show the spinner; re-running
    // when it is set would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, seq, transport]);

  if (loading) {
    return <Screen><View style={{ padding: space.xxl, alignItems: 'center' }}><ActivityIndicator /></View></Screen>;
  }
  if (!event) {
    return <Screen><View style={{ padding: space.xl }}><Body dim>Crank event not found.</Body></View></Screen>;
  }

  const doExport = async () => {
    if (!event || !wave?.length) return;
    setExporting(true);
    try {
      await exportCrank(event, wave, summaryName);
    } catch (e: any) {
      Alert.alert('Export failed', e?.message ?? String(e));
    } finally {
      setExporting(false);
    }
  };

  const r = internalResistance(event);

  // ⚠️ THE SUSTAINED CRANKING VOLTAGE, NOT Vmin. The 9.6 V load-test floor is a
  // SUSTAINED criterion, and every healthy vehicle breaches it for a few
  // milliseconds during locked-rotor inrush - one real crank here touched
  // 6.15 V while averaging 9.77 V once the starter was turning. Judging a
  // battery on the instantaneous minimum condemns good ones.
  const cranking = (wave ?? []).filter(
    (p) => p.tMs >= 0 && (event.tCatchMs == null || p.tMs < event.tCatchMs),
  );
  const afterInrush = cranking.filter((p) => p.tMs >= (event.tVminMs ?? 0) + 50);
  const sustained = afterInrush.length
    ? afterInrush.reduce((a, p) => a + p.volts, 0) / afterInrush.length
    : null;
  const crankTrough = afterInrush.length ? Math.min(...afterInrush.map((p) => p.volts)) : null;
  // ⚠️ THE FLOOR IS A SUSTAINED CRITERION AND vMin IS AN INSTANT. Judging on the
  // instantaneous minimum condemns healthy batteries: locked-rotor inrush lasts
  // ~16 ms and takes every vehicle below 9.6 V.
  //
  // ⚠️ AND THE `?? event.vMin` FALLBACK THAT USED TO BE HERE WAS THE EXACT THING
  // isWeakCrank's own header forbids: "callers must not fall back to vMin". With
  // no waveform there is no verdict, and the honest output is silence - not the
  // number we already know is wrong 10 times out of 10. One definition, asked
  // of one function; __tests__/weakVerdictOneDefinition.test.ts holds the line.
  const weak = isWeakCrank(event, wave);
  const noStart = (event.flags & CFlag.NO_START) !== 0;
  const restUncertain = (event.flags & CFlag.REST_UNCERTAIN) !== 0;
  const clipped = (event.flags & CFlag.CURRENT_CLIPPED) !== 0;
  // ⚠️ A FLAGGED CRANK MUST NOT PUBLISH A RESISTANCE OR A CCA. The firmware
  // already knows these readings are unsound - REST_UNCERTAIN means the
  // baseline was not a rest, NO_START means the starter turned and the engine
  // never caught - and `computeSoh` has always excluded them from health
  // (estimation.ts). This screen rendered them anyway, so the other board in
  // the fleet shows CCAs of 100-183 and 32-60 mOhm on ten events the board had
  // already condemned. A CCA of 100 reads as a dead battery to the person
  // holding the phone, and it is not a measurement of anything.
  //
  // The arithmetic still renders, because seeing WHICH input was bad is the
  // useful part; only the result is withheld.
  const sound = !restUncertain && !noStart;
  // ⚠️ NO TEMPERATURE, NO CCA. This used `event.tempC ?? 25`, so a crank the
  // board recorded without a temperature (TEMP_VALID clear - a sensor that
  // never answered this boot) was corrected as if it were 25 C, when the real
  // correction to the -18 C rating point can be 1.55x in the cold. Health
  // grading already refuses such a crank (isMeasurementGrade); this screen now
  // withholds the CCA for the same reason instead of inventing the input
  // (W2-091). The resistance itself is a measurement and still shows.
  const cca = r && sound && event.tempC != null && !event.tempFrozen ? ccaFromResistance(r, event.tempC) : null;
  const chartW = width - space.lg * 4;

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: 60, gap: space.md }}>
        <Card>
          <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: space.sm }} gap={space.sm}>
            <View style={{ flex: 1, flexShrink: 1 }}>
              <Heading>
                {event.epochS ? new Date(event.epochS * 1000).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : `Event #${event.seq}`}
              </Heading>
              <Caption>Event #{event.seq}{event.tempFrozen ? ' · temperature stuck' : event.tempC != null ? ` · ${event.tempC.toFixed(1)} °C` : ''}</Caption>
              {notAStart(event) ? <Caption style={{ marginTop: 4, color: t.bad }}>{NOT_A_START_TEXT}</Caption> : null}
            </View>
            {notAStart(event) ? <Pill label="Not a start" color={t.bad} />
              : noStart ? <Pill label="No start" color={t.bad} />
              : weak == null ? null
              : <Pill label={weak ? 'Weak' : 'Normal'} color={weak ? t.watch : t.good} />}
          </Row>

          <CrankWaveformChart
            points={wave ?? []}
            width={chartW}
            vMin={event.vMin}
            vRest={event.vRest}
            iPeak={event.iPeak}
            floorV={CRANK_FLOOR_V}
          />
          {note ? <Caption style={{ marginTop: space.sm }}>{note}</Caption> : null}

          {/* ⚠️ THE WAVEFORM IS THE ONLY THING HERE THAT CANNOT BE RE-DERIVED,
              and until now it could not leave the phone at all - the whole-app
              CSV carried crank summaries and nothing else. Two files, because
              they answer different questions: the CSV is the data, the SVG is
              the figure. SVG rather than a screenshot because there is no
              rasteriser in this app and a 390 px phone-width PNG of a chart is
              not something you can put in a report. */}
          <Row gap={space.sm} style={{ marginTop: space.md }}>
            <View style={{ flex: 1 }}>
              <Button
                label={exporting ? 'Exporting…' : 'Export CSV + graph'}
                variant="secondary"
                loading={exporting}
                disabled={!wave?.length}
                onPress={doExport}
              />
            </View>
          </Row>
          {!wave?.length ? (
            <Caption style={{ marginTop: space.sm }}>
              The waveform has not been downloaded yet, so there is nothing to export. Connect to the monitor and open
              this event again.
            </Caption>
          ) : null}
        </Card>

        <SectionHeader title="Voltage" />
        <Card>
          <Row gap={space.lg}>
            <Stat label="Rest, before" value={event.vRest.toFixed(3)} unit="V" />
            <Stat label="Lowest" value={event.vMin.toFixed(3)} unit="V" color={weak ? t.watch : t.good} />
            <Stat label="Sag" value={(event.vRest - event.vMin).toFixed(3)} unit="V"
                  hint={`${((event.vRest - event.vMin) / event.vRest * 100).toFixed(0)}%`} />
          </Row>
          <Divider />
          <Row gap={space.lg}>
            {/* ⚠️ null, not 0. A device on contract v1 never measured these, and
                0.000 V would read as a measurement rather than as absent. */}
            <Stat label="Highest" value={event.vMax != null ? event.vMax.toFixed(3) : '—'} unit="V"
                  hint={event.vMax != null && event.vMax > event.vRest + 0.5 ? 'alternator' : undefined} />
            <Stat label="Sustained" value={sustained != null ? sustained.toFixed(2) : '—'} unit="V"
                  hint={sustained != null ? 'mean while cranking' : undefined} />
            <Stat label="Held above" value={crankTrough != null ? crankTrough.toFixed(2) : '—'} unit="V"
                  hint={crankTrough != null ? 'worst compression' : undefined} />
          </Row>
        </Card>

        <SectionHeader title="Current" />
        <Card>
          <Row gap={space.lg}>
            <Stat label="Peak draw" value={Math.abs(event.iPeak).toFixed(0)} unit="A"
                  hint={clipped ? 'clipped — a lower bound' : undefined} />
            <Stat label="At the dip" value={event.iAtVmin != null ? Math.abs(event.iAtVmin).toFixed(0) : '—'} unit="A"
                  hint={event.iAtVmin == null ? undefined
                    : event.iAtVmin > 0 ? 'INTO the battery - a fault, not a draw' : 'same instant as Vmin'} />
            <Stat label="Peak charge" value={event.iMax != null ? event.iMax.toFixed(0) : '—'} unit="A"
                  hint={event.iMax != null ? 'alternator' : undefined} />
          </Row>
        </Card>

        <SectionHeader title="What happened, and when" />
        <Card>
          {event.tVminMs != null ? (
            <>
              <KeyValue k="Voltage bottomed out" v={`${event.tVminMs} ms`} />
              <KeyValue k="Peak draw" v={`${event.tIpeakMs} ms`} />
              <KeyValue
                k="Back near rest"
                v={event.tRecoverMs != null
                  ? `${event.tRecoverMs} ms  (${event.tRecoverMs - (event.tVminMs ?? 0)} ms of recovery)`
                  : 'never, while recording'}
              />
              <KeyValue
                k="Engine caught"
                v={event.tCatchMs != null ? `${event.tCatchMs} ms`
                  : notAStart(event) ? 'not applicable - this was not a start' : 'no catch — the engine did not start'}
              />
              <Divider />
              <KeyValue k="Total recorded" v={`${event.durationMs} ms`} />
              <KeyValue k="Raw samples" v={`${event.sampleCount} at 3906 SPS`} />
              {event.bucketMs != null ? (
                <KeyValue
                  k="Trace resolution"
                  v={`${event.bucketMs.toFixed(3)} ms/point${event.prePoints ? `, ${(event.prePoints * event.bucketMs).toFixed(0)} ms before the trigger` : ''}`}
                />
              ) : null}
              {/* ⚠️ A negative time is correct, not a bug. The detector needs
                  ~80 ms of fall before it fires, so the pre-trigger history can
                  hold the deepest point of a sharp dip. */}
              {(event.tVminMs ?? 0) < 0 ? (
                <Caption style={{ marginTop: space.sm }}>
                  The lowest point came {Math.abs(event.tVminMs!)} ms before the recorder triggered — the board keeps a
                  rolling history because a crank is only recognisable once it is already under way.
                </Caption>
              ) : null}
            </>
          ) : (
            <Caption>
              This monitor is running firmware from before the phase timings were recorded, so only the summary above is
              available for this event.
            </Caption>
          )}
        </Card>

        {/* The measurement, explained. This screen is where a design-review
            panel will ask "how do you actually know that", so it answers. */}
        <SectionHeader title="How this was measured" />
        <Card>
          <Body>
            The board samples terminal voltage and starter current <Text style={{ fontWeight: '700' }}>at the same instant</Text> on
            a two-channel 24-bit ADC. The current below is the one from the very conversion that produced the lowest
            voltage — not the largest draw of the whole crank, which happened at some other moment and would make this a
            ratio of two unrelated numbers. Dividing the voltage collapse by the current that caused it gives the
            battery's internal resistance directly:
          </Body>
          {notAStart(event) ? (
            <Caption style={{ marginVertical: space.md, color: t.bad }}>
              Not applicable here: at the lowest voltage the current was flowing INTO the battery
              ({(event.iAtVmin ?? event.iPeak).toFixed(0)} A), which no starter does. Dividing by it would give a
              resistance a fraction of any real battery's, so none is taken.
            </Caption>
          ) : (
            <View style={{ backgroundColor: t.surfaceAlt, borderRadius: 10, padding: space.md, marginVertical: space.md }}>
              <Text style={[T.mono, { color: t.text, textAlign: 'center' }]}>
                R = ΔV / ΔI = {(event.vRest - event.vMin).toFixed(3)} V ÷{' '}
                {Math.abs(event.iAtVmin ?? event.iPeak).toFixed(0)} A ={' '}
                <Text style={{ fontWeight: '700' }}>
                  {r && sound ? `${(r * 1000).toFixed(2)} ± ${(r * 1000 * CRANK_R_UNCERTAINTY).toFixed(2)} mΩ` : '—'}
                </Text>
              </Text>
            </View>
          )}
          <Caption>
            Sampling the two channels one after the other instead would smear this measurement — the current slews by
            hundreds of amps per millisecond during a crank, so even a small delay between the voltage and current
            samples produces a resistance figure that is mostly timing error.
          </Caption>

          {!sound && !notAStart(event) ? (
            <Caption style={{ marginTop: space.sm, color: t.watch }}>
              No resistance is shown for this start.{' '}
              {restUncertain
                ? 'The voltage it would be measured against was not a rest — the battery was still recovering, or the car was drawing current when the starter engaged.'
                : 'The engine never caught, so this was not a normal start.'}{' '}
              The health estimate already leaves this crank out.
            </Caption>
          ) : null}

          {r && sound ? (
            <>
              <Divider />
              <KeyValue k="Implied cranking ability" v={cca != null ? `≈ ${cca} CCA` : 'not without a temperature'} />
              {event.tempFrozen ? (
                <KeyValue k="Board temperature" v="stuck - the monitor's sensor read one value for hours, so no correction" />
              ) : event.tempC != null ? (
                <KeyValue
                  k={`Board at ${event.tempC.toFixed(0)} °C`}
                  v={`${((ccaFactor(event.tempC) - 1) * 100).toFixed(0)}% easier than the -18 °C rating point`}
                />
              ) : (
                <Caption style={{ marginTop: space.sm, color: t.watch }}>
                  The board recorded no temperature for this start, so the resistance cannot be corrected to the
                  -18 °C rating point and no CCA is implied. Assuming room temperature could be out by half again in
                  the cold.
                </Caption>
              )}
              <Caption style={{ marginTop: space.sm }}>
                Cold cranking amps are rated at -18 °C, so a warm measurement flatters the battery and is corrected
                back to the rating point. The absolute figure carries real uncertainty; the trend across many
                cranks is what the health estimate actually leans on.
              </Caption>
            </>
          ) : null}
        </Card>

        {(restUncertain || noStart || clipped) ? (
          <Card>
            <Heading>Caveats on this reading</Heading>
            <View style={{ marginTop: space.sm, gap: space.sm }}>
              {restUncertain ? <Caption>• The battery had not been at rest long before this start, so the rest voltage — and therefore the resistance — is softer than usual.</Caption> : null}
              {noStart ? <Caption>• The starter turned but the engine did not catch, so this crank ran much longer than a normal start.</Caption> : null}
              {clipped ? <Caption>• Peak current exceeded the recording range and was clipped, so the true peak was higher and the resistance figure is an overestimate.</Caption> : null}
            </View>
          </Card>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

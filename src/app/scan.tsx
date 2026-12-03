import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeType } from 'expo-camera';
import { useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';

import { interpretBarcode, type BarcodeReading } from '../domain/batteryCatalog';
import { deliverScan } from '../lib/scanBus';
import { enablePermission } from '../lib/permissions';
import { useOnResume } from '../lib/clock';
import { Body, Button, Caption, Card, Disclosure, Heading, Screen, Title } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';
import { useSheetColumn } from '../ui/setup/sheet';
import { MODAL_CONTENT_MAX } from '../ui/layout';

/** The reticle is never wider than the panel under it (spec A.3.1, modal 560). */
const MODAL_PANEL_MAX = MODAL_CONTENT_MAX;

/** Symbologies actually seen on automotive battery labels. */
const BARCODE_TYPES: BarcodeType[] = ['qr', 'code128', 'code39', 'code93', 'ean13', 'ean8', 'upc_a', 'upc_e', 'itf14', 'datamatrix', 'pdf417'];

export default function ScanScreen() {
  const t = useTheme();
  // E46 (spec A.8.12): the camera is full-bleed; the words and buttons sit in a column capped at 560, measured from the sheet.
  const sheet = useSheetColumn();
  const router = useRouter();
  const [permission, , getPermission] = useCameraPermissions();
  // Back from iOS Settings with the camera switched on, the scanner opens without a second tap.
  useOnResume(useCallback(() => { void getPermission(); }, [getPermission]));
  const [reading, setReading] = useState<BarcodeReading | null>(null);
  const locked = useRef(false);

  // ⚠️ THE CAMERA-ACCESS SCREENS KEEP THEIR 24-PT GUTTER: they were `padding: space.xl` on every side, and compact
  // keeps today's geometry (§A.3.1). The column's 16 at compact would have narrowed them; wider sheets take their pad.
  const gutter = Math.max(space.xl, sheet.pad);
  const guardPad = { paddingVertical: space.xl, paddingHorizontal: gutter, maxWidth: MODAL_CONTENT_MAX + 2 * gutter };

  if (!permission) {
    return <Screen><View testID="scan-checking" onLayout={sheet.onLayout} style={[sheet.style, guardPad]}><Body dim>Checking camera access…</Body></View></Screen>;
  }

  if (!permission.granted) {
    return (
      <Screen>
        <View testID="scan-permission" onLayout={sheet.onLayout} style={[sheet.style, guardPad, { gap: space.md }]}>
          <Title>Camera access needed</Title>
          <Body dim>
            The scanner reads the barcode on your battery label. The code is decoded on this phone, and if it is
            a retail product code it is sent to a public product database to look the battery's specifications up.
            No photo leaves the phone.
          </Body>
          {/* ⚠️ E41: THROUGH enablePermission. After a refusal iOS never shows the camera prompt again, so a button
              that only requested it did nothing at all; it now opens Settings, where the Camera row is. */}
          <Button label={permission.canAskAgain ? 'Allow camera' : 'Open Settings to allow the camera'}
            onPress={() => { void enablePermission('camera').then(() => getPermission()).catch(() => {}); }} />
          <Button label="Enter details by hand instead" variant="ghost" onPress={() => router.back()} />
        </View>
      </Screen>
    );
  }

  const onScanned = ({ type, data }: { type: string; data: string }) => {
    if (locked.current) return;
    locked.current = true;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setReading(interpretBarcode(data, type));
  };

  const accept = () => {
    if (reading) deliverScan(reading);
    router.back();
  };

  return (
    <Screen>
      <View style={{ flex: 1 }} onLayout={sheet.onLayout}>
        {!reading ? (
          <>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: BARCODE_TYPES }}
              onBarcodeScanned={onScanned}
            />
            {/* Reticle */}
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                <View style={{
                  width: '78%', maxWidth: MODAL_PANEL_MAX, aspectRatio: 1.6, borderRadius: radius.lg,
                  borderWidth: 3, borderColor: '#fff', opacity: 0.9,
                }} />
              </View>
            </View>
            {/* ⚠️ THE PANEL, NOT THE CAMERA, IS CAPPED (spec A.8.12): the camera stays full-bleed behind it. White on a
                55 % black scrim over a live camera picture; the theme's tokens are for the app's own surfaces. */}
            <View testID="scan-panel" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.55)' }}>
              <View style={[sheet.style, { paddingVertical: space.lg, gap: space.sm }]}>
                <Text style={[T.heading, { color: '#fff' }]}>Point at the barcode on the battery</Text>
                <Text style={[T.caption, { color: '#ddd' }]}>
                  It is usually on the top label or the side. If there is no barcode, or it will not read, you can
                  enter the details by hand.
                </Text>
                <Button label="Enter by hand" variant="secondary" onPress={() => router.back()} />
              </View>
            </View>
          </>
        ) : (
          <View testID="scan-result" style={[sheet.style, { paddingVertical: space.lg, gap: space.md }]}>
            <Title>Scanned</Title>
            <Card>
              <Body dim>{reading.note}</Body>
              {/* The raw code and its symbology are for checking, not for reading (spec A.8.12): one tap away. */}
              <Disclosure testID="scan-details-toggle" title="Details">
                <Caption>Code ({reading.symbology})</Caption>
                <Text selectable testID="scan-raw-code" style={[T.mono, { color: t.text }]}>{reading.raw}</Text>
              </Disclosure>
            </Card>
            {(reading.groupSize || reading.cca || reading.dateCodes.length) ? (
              <Card>
                <Heading>What we could read</Heading>
                <View style={{ marginTop: space.sm, gap: 6 }}>
                  {reading.groupSize ? <Body>Group size <Text style={{ fontWeight: '700' }}>{reading.groupSize}</Text></Body> : null}
                  {reading.cca ? <Body>Rated <Text style={{ fontWeight: '700' }}>{reading.cca} CCA</Text></Body> : null}
                  {reading.dateCodes.slice(0, 2).map((d, i) => (
                    <View key={i}>
                      <Body>
                        Possible date code:{' '}
                        <Text style={{ fontWeight: '700' }}>
                          {new Date(d.year, d.month - 1, 1).toLocaleString('en', { month: 'long', year: 'numeric' })}
                        </Text>
                      </Body>
                      <Caption>{d.explanation}</Caption>
                    </View>
                  ))}
                </View>
              </Card>
            ) : null}

            <Button label="Use this" onPress={accept} />
            <Button label="Scan again" variant="secondary" onPress={() => { locked.current = false; setReading(null); }} />
            <Button label="Cancel" variant="ghost" onPress={() => router.back()} />
          </View>
        )}
      </View>
    </Screen>
  );
}

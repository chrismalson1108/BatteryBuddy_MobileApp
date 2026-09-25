#!/usr/bin/env node
/**
 * Refuse an EAS build or OTA while a LOCAL iOS BUILD has rewritten a file
 * inside node_modules/react-native-maps.
 *
 * !! THIS IS A ONE-BYTE DIFFERENCE THAT COSTS A WHOLE BUILD, AND THE ERROR
 * NAMES NOTHING USEFUL. `react-native-maps.podspec` declares a script phase
 * that writes `ios/AirMaps/RNMapsDefines.h` INSIDE ITS OWN PACKAGE DIRECTORY
 * every time Xcode builds it:
 *
 *     if [ -d "$PODS_ROOT/GoogleMaps" ] && [ -d "$PODS_ROOT/Google-Maps-iOS-Utils" ]
 *     then echo "#define HAVE_GOOGLE_MAPS 1" > "$DEFINES_FILE"
 *     else echo "#define HAVE_GOOGLE_MAPS 0" > "$DEFINES_FILE"
 *
 * On iOS with Apple Maps there are no Google pods, so a local build writes 0.
 * The PUBLISHED TARBALL ships 1. node_modules is a fingerprint input
 * (`rncoreAutolinkingIos`), EAS installs clean and never runs that phase before
 * hashing - so after any local `xcodebuild`, the local fingerprint and EAS's
 * disagree by this single byte.
 *
 * What that looks like: `Build failed - Unknown error. See logs of the
 * Configure expo-updates build phase`, and `eas build` may exit 0 anyway. An
 * `eas update` is WORSE - it publishes happily to a runtime no installed build
 * has, and reaches nobody.
 *
 * Measured 2026-09-25 on BatteryBuddy build 7: local 2f21a192..., EAS
 * bd7bcd0a..., exactly one file differing out of 388, restoring the byte made
 * the local fingerprint equal EAS's to the character. The same two hashes had
 * appeared three times in the GoHustlr project with the mechanism recorded as
 * unknown and two guesses recorded as wrong.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const FILE = 'node_modules/react-native-maps/ios/AirMaps/RNMapsDefines.h';
const WANT = '#define HAVE_GOOGLE_MAPS 1';

if (!existsSync(FILE)) {
  // Not installed, or the layout changed. Either way this check cannot speak,
  // and a check that shrugs must say so rather than pass.
  console.error(`check-rnmaps-defines: ${FILE} is missing.`);
  console.error('react-native-maps may have been removed, or its layout changed.');
  console.error('Verify by hand, then update or delete this check - do not ignore it.');
  process.exit(2);
}

const got = readFileSync(FILE, 'utf8').trim();
if (got === WANT) {
  console.log('check-rnmaps-defines: OK (matches the published tarball).');
  process.exit(0);
}

console.error('');
console.error('REFUSING: a local iOS build has rewritten react-native-maps.');
console.error('');
console.error(`  ${FILE}`);
console.error(`  is:     ${got}`);
console.error(`  should: ${WANT}`);
console.error('');
console.error('This moves the Expo fingerprint, so an EAS build fails in the');
console.error('"Configure expo-updates" phase and an OTA publishes to a runtime');
console.error('no installed build has - reaching nobody, while reporting success.');
console.error('');
console.error('Fix (restores the published byte; takes a second):');
console.error(`  echo '${WANT}' > ${FILE}`);
console.error('');
console.error('It comes back after every local xcodebuild. Run this check');
console.error('immediately before each eas build and each eas update.');

if (process.argv.includes('--fix')) {
  writeFileSync(FILE, WANT + '\n');
  console.error('\n--fix given: restored. Re-run without --fix to confirm.');
}
process.exit(1);

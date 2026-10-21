/**
 * The app entry points the B4.8 perturbation suite calls directly (see perturb.ts, last section). Static
 * imports here, so a mutation run that re-requires this module under jest.isolateModules gets the mutated
 * modules too.
 */
import { CFlag, Chemistry } from '../../src/device/contract';
import { OCV_TABLE, socFromOcv } from '../../src/domain/chemistry';
import { COUNTER_OUTSIDE_FRACTION, beyond12hTerm, settlingBoundV, settlingTerm, socFromVoltsBand, tempcoTerm, voltsTerms } from '../../src/domain/bands';
import { OCV_BOX, OFFSET_BOX, SOH_BOX } from '../../src/domain/provenance';
import { CAP_CEILING, LINEAR_FALLBACK, TIER_ORDER, qualify } from '../../src/domain/qualifier';
import { phoneCountQualified, restingVoltsQualified } from '../../src/domain/socCharge';
import { chargeFigure, initialSocState, stepSoc } from '../../src/domain/socEstimation';
import { computeSoh, expectedNewResistance, internalResistance } from '../../src/domain/sohEstimation';
import { eolMethods } from '../../src/domain/methodsSoh';
import { wearTrend } from '../../src/domain/wearTrend';
import { restedStart } from '../../src/domain/restClass';

export const APP = Object.freeze({
  CFlag, Chemistry, OCV_TABLE, socFromOcv, beyond12hTerm, settlingBoundV, settlingTerm, socFromVoltsBand, tempcoTerm, voltsTerms,
  OCV_BOX, OFFSET_BOX, SOH_BOX, COUNTER_OUTSIDE_FRACTION, CAP_CEILING, LINEAR_FALLBACK, TIER_ORDER, qualify, phoneCountQualified, restingVoltsQualified,
  chargeFigure, initialSocState, stepSoc, computeSoh, expectedNewResistance, internalResistance, eolMethods, wearTrend, restedStart,
});

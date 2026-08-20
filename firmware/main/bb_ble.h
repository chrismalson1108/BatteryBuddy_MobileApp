#pragma once
#include "bb_contract.h"

/** Start the NimBLE stack, register the BatteryBuddy service and advertise. */
void bb_ble_start(void);

/** Push a telemetry frame to a subscribed central. No-op when nobody listens. */
void bb_ble_notify_telemetry(void);

/** True while a central is connected. */
bool bb_ble_connected(void);

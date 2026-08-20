#pragma once
#include "bb_contract.h"

/* Pin map — traced from the BatteryBuddy V1 netlist, not assumed. */
#define BB_PIN_ADC_MOSI  23
#define BB_PIN_ADC_MISO  19
#define BB_PIN_ADC_SCLK  18
#define BB_PIN_ADC_CS     5
#define BB_PIN_ADC_DRDY   4
#define BB_PIN_ADC_CLKIN 25   /* LEDC output -> R13 -> ADS131M02 CLKIN */
#define BB_PIN_I2C_SDA   21
#define BB_PIN_I2C_SCL   22
#define BB_P3T1755_ADDR  0x48 /* A0/A1/A2 all strapped to GND */

/** Bring up SPI, I2C, CLKIN and start the sampling task. Safe to call when no
 *  sensor board is attached — see BB_SIMULATE_SENSORS in Kconfig. */
void bb_sensors_start(void);

/** True when the ADS131M02 answered on SPI (false in simulate mode). */
bool bb_sensors_hardware_present(void);

/** Force the next OCV anchor at the next rest opportunity. */
void bb_sensors_force_ocv(void);

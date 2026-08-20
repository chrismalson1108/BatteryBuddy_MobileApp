/*
 * BatteryBuddy device contract — C side.
 *
 * This file is the firmware half of the SAME normative spec as the app's
 * src/device/contract.ts. Every struct here is byte-identical to the layout the
 * app decodes; __tests__/contractVectors.test.ts pins the two together with
 * golden byte vectors, so a change on either side that is not mirrored fails a
 * test rather than producing garbage on a phone screen.
 *
 * Everything is little-endian (ESP32 and every phone we target are LE, so no
 * byte swapping happens on either side).
 *
 * Hardware (BatteryBuddy V1, traced from the KiCad netlist):
 *   ESP32-WROOM-32D on a DevKitC
 *   ADS131M02  VSPI: MOSI 23, MISO 19, SCLK 18, CS 5, DRDY 4
 *              AIN0 = current (MAX40056 across the shunt), AIN1 = battery volts
 *   P3T1755    I2C: SDA 21, SCL 22, address 0x48
 */

#pragma once

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

#define BB_CONTRACT_VERSION 1

/* ------------------------------------------------------------------ *
 * GATT UUIDs. Must match GATT in contract.ts exactly.
 * Base: b0a7XXXX-9e1f-4b3a-8c2d-1f4e5a6b7c8d
 * ------------------------------------------------------------------ */

/*
 * 128-bit UUIDs travel little-endian on air, and NimBLE's value[16] is stored in
 * that same order — so this is the string b0a7XXXX-9e1f-4b3a-8c2d-1f4e5a6b7c8d
 * written backwards. Expands to a bare comma list so it can be handed straight
 * to the variadic BLE_UUID128_INIT.
 */
#define BB_UUID128_BYTES(w)                                                  \
    0x8d, 0x7c, 0x6b, 0x5a, 0x4e, 0x1f, 0x2d, 0x8c,                          \
    0x3a, 0x4b, 0x1f, 0x9e, (uint8_t)((w) & 0xff), (uint8_t)((w) >> 8), 0xa7, 0xb0

#define BB_SVC_UUID16          0x0001
#define BB_CHR_DEVICE_INFO     0x0002
#define BB_CHR_TELEMETRY       0x0003
#define BB_CHR_CONFIG          0x0004
#define BB_CHR_COMMAND         0x0005
#define BB_CHR_BULK_CTRL       0x0006
#define BB_CHR_BULK_DATA       0x0007
#define BB_CHR_STATUS          0x0008

/* Advertised name prefix; the app falls back to this when iOS has cached a
 * peripheral without our service UUID in the advertisement. */
#define BB_ADV_NAME_PREFIX "BBUD-"

/* The telemetry frame is 28 bytes, so the link must negotiate an ATT MTU of at
 * least 31. iOS does this on its own; Android is asked explicitly by the app. */
#define BB_MIN_MTU        31
#define BB_PREFERRED_MTU  247

/* ------------------------------------------------------------------ *
 * Enumerations — wire values. Never renumber.
 * ------------------------------------------------------------------ */

typedef enum {
    BB_CHEM_FLOODED = 0,
    BB_CHEM_AGM     = 1,
    BB_CHEM_EFB     = 2,
    BB_CHEM_GEL     = 3,
} bb_chemistry_t;

/* Telemetry flags */
#define BB_TF_ENGINE_RUNNING    (1u << 0)
#define BB_TF_AT_REST           (1u << 1)
#define BB_TF_CHARGING          (1u << 2)
#define BB_TF_CRANK_IN_PROGRESS (1u << 3)
#define BB_TF_SOC_VALID         (1u << 4)
#define BB_TF_SOH_VALID         (1u << 5)
#define BB_TF_TIME_SYNCED       (1u << 6)
#define BB_TF_CONFIG_VALID      (1u << 7)

/* Crank record flags */
#define BB_CF_CURRENT_CLIPPED   (1u << 0)
#define BB_CF_WAVEFORM_STORED   (1u << 1)
#define BB_CF_TEMP_VALID        (1u << 2)
#define BB_CF_REST_UNCERTAIN    (1u << 3)
#define BB_CF_NO_START          (1u << 4)

typedef enum {
    BB_CMD_SET_TIME        = 0x01,  /* u32 epoch_s */
    BB_CMD_ZERO_COULOMB    = 0x02,  /* u16 soc_permille */
    BB_CMD_FORCE_OCV       = 0x03,
    BB_CMD_REBOOT          = 0x04,
    BB_CMD_FACTORY_RESET   = 0x05,
    BB_CMD_START_WIFI_PROV = 0x06,
    BB_CMD_SET_WIFI        = 0x07,  /* u8 ssid_len, ssid[], u8 psk_len, psk[] */
    BB_CMD_CLEAR_CRANKS    = 0x08,
    BB_CMD_SET_STREAM_RATE = 0x09,  /* u16 ms, 0 = stop */
    BB_CMD_FORGET_WIFI     = 0x0a,
} bb_command_t;

typedef enum {
    BB_BULK_LIST_CRANKS   = 0x01,  /* u32 since_seq */
    BB_BULK_CRANK_WAVEFORM= 0x02,  /* u32 seq */
    BB_BULK_SAMPLES       = 0x03,  /* u32 since_epoch, u32 until_epoch */
    BB_BULK_ACK           = 0x10,  /* u16 chunk_index */
    BB_BULK_ABORT         = 0x1f,
} bb_bulk_op_t;

typedef enum {
    BB_BULK_FRAME_HEADER = 0x01,
    BB_BULK_FRAME_CHUNK  = 0x02,
    BB_BULK_FRAME_END    = 0x03,
    BB_BULK_FRAME_ERROR  = 0xff,
} bb_bulk_frame_type_t;

typedef enum {
    BB_WIFI_DISABLED     = 0,
    BB_WIFI_PROVISIONING = 1,
    BB_WIFI_CONNECTING   = 2,
    BB_WIFI_CONNECTED    = 3,
    BB_WIFI_FAILED       = 4,
} bb_wifi_state_t;

/* ------------------------------------------------------------------ *
 * Wire structs.
 *
 * These are PACKED and their field offsets do not follow natural alignment
 * (u32 at offset 2 in telemetry, for example). That is deliberate — the layout
 * is the contract, and the compiler is told to honour it rather than insert
 * padding. Xtensa handles the unaligned access the packed attribute implies.
 * ------------------------------------------------------------------ */

typedef struct __attribute__((packed)) {
    uint8_t  contract_version;
    uint8_t  hw_major;
    uint8_t  fw_major;
    uint8_t  fw_minor;
    uint8_t  fw_patch;
    uint8_t  reserved0;
    uint8_t  device_id[6];
    uint16_t sample_rate_hz;
    uint16_t crank_capacity;
    uint8_t  reserved1[14];
    uint16_t crc16;
} bb_device_info_t;

typedef struct __attribute__((packed)) {
    uint8_t  version;
    uint8_t  flags;
    uint32_t uptime_ms;
    int32_t  voltage_uv;
    int32_t  current_ua;      /* signed: + = INTO the battery (charging) */
    int16_t  temp_centi_c;
    uint16_t soc_permille;
    uint16_t soh_permille;
    int32_t  charge_mah;
    uint16_t crank_count;
    uint16_t crc16;
} bb_telemetry_t;

typedef struct __attribute__((packed)) {
    uint8_t  version;
    uint8_t  chemistry;
    uint16_t rated_cca;
    uint16_t rated_ah;
    uint16_t reserve_capacity_min;
    uint32_t installed_at;    /* epoch seconds, 0 = uncommissioned */
    uint32_t shunt_micro_ohm;
    int32_t  v_gain_ppm;
    int32_t  v_offset_uv;
    int32_t  i_gain_ppm;
    int32_t  i_offset_ua;     /* the CSA zero trim — see docs/HARDWARE_FINDINGS.md */
    uint16_t flags;
    uint8_t  reserved[4];
    uint16_t crc16;
} bb_config_t;

typedef struct __attribute__((packed)) {
    uint8_t  version;
    uint8_t  wifi_state;
    int8_t   rssi;
    uint8_t  ssid_len;
    uint8_t  ssid[20];
    uint32_t ipv4;
    uint16_t last_error_code;
    uint32_t uptime_ms;
    uint32_t free_heap;
    uint16_t crc16;
} bb_status_t;

typedef struct __attribute__((packed)) {
    uint32_t seq;
    uint32_t uptime_ms;
    uint32_t epoch_s;         /* 0 when the device had no time sync at capture */
    int32_t  v_rest_uv;
    int32_t  v_min_uv;
    int32_t  i_peak_ua;
    uint32_t duration_ms;
    uint32_t r_int_micro_ohm;
    uint16_t cca_est;
    int16_t  temp_centi_c;
    uint16_t sample_count;
    uint16_t flags;
    uint16_t reserved;
    uint16_t crc16;
} bb_crank_record_t;

typedef struct __attribute__((packed)) {
    uint16_t v_mv;
    int16_t  i_da;            /* deci-amps: +/- 3276.7 A */
} bb_waveform_sample_t;

typedef struct __attribute__((packed)) {
    uint32_t epoch_s;
    uint16_t v_mv;
    int16_t  i_da;
    int16_t  temp_centi_c;
    uint16_t soc_permille;    /* 0xffff = unknown */
} bb_log_sample_t;

/* Bulk transfer framing. Payload is variable, so the header is a struct and the
 * CRC trails the payload. */
typedef struct __attribute__((packed)) {
    uint8_t  type;
    uint16_t xfer_id;
    uint16_t chunk_index;
    uint16_t total_chunks;
    uint8_t  len;
    /* uint8_t payload[len]; uint16_t crc16; */
} bb_bulk_header_t;

#define BB_BULK_HEADER_BYTES 8

/* Waveform points stored per crank event. The device samples at full rate and
 * decimates to this many, preserving the voltage MINIMUM in each bucket — a
 * naive every-Nth decimation routinely drops the dip, which is the one number
 * the whole measurement depends on. */
#define BB_WAVEFORM_POINTS 256

/* ------------------------------------------------------------------ *
 * Size assertions. If one of these fires, the app and the firmware have
 * drifted and nothing below this line is trustworthy.
 * ------------------------------------------------------------------ */

_Static_assert(sizeof(bb_device_info_t)     == 32, "device_info must be 32 bytes");
_Static_assert(sizeof(bb_telemetry_t)       == 28, "telemetry must be 28 bytes");
_Static_assert(sizeof(bb_config_t)          == 40, "config must be 40 bytes");
_Static_assert(sizeof(bb_status_t)          == 40, "status must be 40 bytes");
_Static_assert(sizeof(bb_crank_record_t)    == 44, "crank_record must be 44 bytes");
_Static_assert(sizeof(bb_waveform_sample_t) ==  4, "waveform_sample must be 4 bytes");
_Static_assert(sizeof(bb_log_sample_t)      == 12, "log_sample must be 12 bytes");
_Static_assert(sizeof(bb_bulk_header_t)     ==  8, "bulk header must be 8 bytes");

/* Offsets, asserted individually so a mismatch names the field rather than just
 * the struct. These are the numbers the app's DataView reads at. */
_Static_assert(offsetof(bb_telemetry_t, uptime_ms)    ==  2, "telemetry.uptime_ms @2");
_Static_assert(offsetof(bb_telemetry_t, voltage_uv)   ==  6, "telemetry.voltage_uv @6");
_Static_assert(offsetof(bb_telemetry_t, current_ua)   == 10, "telemetry.current_ua @10");
_Static_assert(offsetof(bb_telemetry_t, temp_centi_c) == 14, "telemetry.temp_centi_c @14");
_Static_assert(offsetof(bb_telemetry_t, charge_mah)   == 20, "telemetry.charge_mah @20");
_Static_assert(offsetof(bb_telemetry_t, crc16)        == 26, "telemetry.crc16 @26");
_Static_assert(offsetof(bb_config_t, installed_at)    ==  8, "config.installed_at @8");
_Static_assert(offsetof(bb_config_t, i_offset_ua)     == 28, "config.i_offset_ua @28");
_Static_assert(offsetof(bb_config_t, crc16)           == 38, "config.crc16 @38");
_Static_assert(offsetof(bb_crank_record_t, r_int_micro_ohm) == 28, "crank.r_int @28");
_Static_assert(offsetof(bb_crank_record_t, crc16)     == 42, "crank.crc16 @42");
_Static_assert(offsetof(bb_status_t, ipv4)            == 24, "status.ipv4 @24");
_Static_assert(offsetof(bb_status_t, crc16)           == 38, "status.crc16 @38");

/* ------------------------------------------------------------------ *
 * CRC-16/CCITT (poly 0x1021, init 0xFFFF) over every byte before the CRC.
 * ------------------------------------------------------------------ */

uint16_t bb_crc16(const uint8_t *data, size_t len);

/** Compute and write the trailing CRC of a fixed-size frame. */
static inline void bb_seal(void *frame, size_t total_len)
{
    uint8_t *p = (uint8_t *)frame;
    uint16_t c = bb_crc16(p, total_len - 2);
    p[total_len - 2] = (uint8_t)(c & 0xff);
    p[total_len - 1] = (uint8_t)(c >> 8);
}

/** Verify the trailing CRC of a received fixed-size frame. */
static inline bool bb_verify(const void *frame, size_t total_len)
{
    const uint8_t *p = (const uint8_t *)frame;
    uint16_t want = bb_crc16(p, total_len - 2);
    uint16_t got  = (uint16_t)p[total_len - 2] | ((uint16_t)p[total_len - 1] << 8);
    return want == got;
}

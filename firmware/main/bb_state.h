#pragma once
#include "bb_contract.h"

/* Device state: configuration in NVS, the crank ring buffer, the slow log, and
 * the live telemetry snapshot. Everything the BLE layer serves comes from here,
 * so the radio code never touches a sensor and the sampling code never touches
 * a characteristic. */

#define BB_CRANK_CAPACITY 200
#define BB_LOG_CAPACITY   2880   /* 48 h at one sample/minute */

typedef struct {
    float    volts;
    float    amps;              /* + = into the battery */
    float    temp_c;
    float    soc;               /* 0..1, -1 if not yet valid */
    float    net_ah;
    uint8_t  flags;
    uint32_t uptime_ms;
} bb_live_t;

void bb_state_init(void);

/* --- config (persisted in NVS) --- */
const bb_config_t *bb_config_get(void);
bool bb_config_set(const bb_config_t *cfg);   /* validates CRC, persists */
void bb_config_factory_reset(void);

/* --- live telemetry --- */
void bb_live_update(const bb_live_t *live);
void bb_telemetry_build(bb_telemetry_t *out);
bb_live_t bb_live_get(void);

/* --- time --- */
void     bb_time_set(uint32_t epoch_s);
uint32_t bb_time_now(void);                   /* 0 if never synced */
bool     bb_time_synced(void);

/* --- crank ring buffer --- */
void     bb_crank_push(const bb_crank_record_t *rec, const bb_waveform_sample_t *wf, size_t wf_len);
uint16_t bb_crank_count(void);
uint32_t bb_crank_next_seq(void);
/** Copy records with seq > since_seq into out, newest last. Returns count. */
size_t   bb_crank_list(uint32_t since_seq, bb_crank_record_t *out, size_t max);
/** Copy the stored waveform for a seq. Returns sample count, 0 if not held. */
size_t   bb_crank_waveform(uint32_t seq, bb_waveform_sample_t *out, size_t max);
void     bb_crank_clear(void);

/* --- slow log --- */
void   bb_log_push(const bb_log_sample_t *s);
size_t bb_log_range(uint32_t since_epoch, uint32_t until_epoch, bb_log_sample_t *out, size_t max);

/* --- status --- */
void bb_status_build(bb_status_t *out);
void bb_status_set_wifi(bb_wifi_state_t st, const char *ssid, int8_t rssi, uint32_t ipv4);
void bb_device_info_build(bb_device_info_t *out);
const char *bb_device_name(void);   /* "BBUD-xxxx" for advertising */

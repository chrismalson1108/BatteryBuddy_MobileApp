#include <string.h>
#include <stdio.h>
#include "bb_state.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "bb_state";
#define NVS_NS  "batterybuddy"
#define NVS_CFG "config"

/* Only the most recent few cranks keep a full waveform: flash is finite, and a
 * summary record is 44 bytes against ~1 KB for a capture. The app is written to
 * expect "summary only" on older events. */
#define BB_WAVEFORM_SLOTS 8

static struct {
    bb_config_t cfg;
    bb_live_t   live;
    uint8_t     mac[6];
    char        name[16];

    bb_crank_record_t cranks[BB_CRANK_CAPACITY];
    uint16_t          crank_count;
    uint16_t          crank_head;        /* next write index */
    uint32_t          next_seq;

    struct {
        uint32_t seq;
        uint16_t len;
        bb_waveform_sample_t pts[BB_WAVEFORM_POINTS];
    } wf[BB_WAVEFORM_SLOTS];
    uint8_t wf_head;

    bb_log_sample_t log[BB_LOG_CAPACITY];
    uint16_t        log_count;
    uint16_t        log_head;

    /* Wall clock is derived, never stored: the ESP32 has no battery-backed RTC,
     * so we keep the phone's epoch paired with the uptime at which it arrived. */
    uint32_t epoch_at_sync;
    int64_t  us_at_sync;
    bool     time_synced;

    bb_wifi_state_t wifi;
    char            ssid[21];
    int8_t          rssi;
    uint32_t        ipv4;
    uint16_t        last_error;

    SemaphoreHandle_t lock;
} S;

#define LOCK()   xSemaphoreTakeRecursive(S.lock, portMAX_DELAY)
#define UNLOCK() xSemaphoreGiveRecursive(S.lock)

static void config_defaults(bb_config_t *c)
{
    memset(c, 0, sizeof *c);
    c->version = BB_CONTRACT_VERSION;
    c->chemistry = BB_CHEM_FLOODED;
    c->rated_cca = 600;
    c->rated_ah = 60;
    c->reserve_capacity_min = 100;
    c->installed_at = 0;
    c->shunt_micro_ohm = 100;
    /* Calibration trims start at zero and are written by the app. The current
     * zero in particular MUST come from here and never be hardcoded — see
     * docs/HARDWARE_FINDINGS.md on the MAX40056 REF pin. */
    bb_seal(c, sizeof *c);
}

static void config_load(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READONLY, &h) == ESP_OK) {
        size_t len = sizeof S.cfg;
        if (nvs_get_blob(h, NVS_CFG, &S.cfg, &len) == ESP_OK &&
            len == sizeof S.cfg && bb_verify(&S.cfg, sizeof S.cfg)) {
            nvs_close(h);
            ESP_LOGI(TAG, "config loaded: %u CCA, %u Ah, chem %u, i_offset %ld uA",
                     S.cfg.rated_cca, S.cfg.rated_ah, S.cfg.chemistry, (long)S.cfg.i_offset_ua);
            return;
        }
        nvs_close(h);
    }
    ESP_LOGW(TAG, "no valid stored config, using defaults");
    config_defaults(&S.cfg);
}

void bb_state_init(void)
{
    memset(&S, 0, sizeof S);
    S.lock = xSemaphoreCreateRecursiveMutex();
    S.next_seq = 1;
    S.live.soc = -1.0f;

    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ESP_ERROR_CHECK(nvs_flash_init());
    }
    config_load();

    esp_read_mac(S.mac, ESP_MAC_WIFI_STA);
    snprintf(S.name, sizeof S.name, BB_ADV_NAME_PREFIX "%02x%02x", S.mac[4], S.mac[5]);
    ESP_LOGI(TAG, "device %s (%02x%02x%02x%02x%02x%02x)", S.name,
             S.mac[0], S.mac[1], S.mac[2], S.mac[3], S.mac[4], S.mac[5]);
}

/* --------------------------- config ------------------------------ */

const bb_config_t *bb_config_get(void) { return &S.cfg; }

bool bb_config_set(const bb_config_t *cfg)
{
    if (!bb_verify(cfg, sizeof *cfg)) {
        ESP_LOGW(TAG, "rejected config write: bad CRC");
        return false;
    }
    if (cfg->version != BB_CONTRACT_VERSION) {
        ESP_LOGW(TAG, "rejected config write: contract v%u", cfg->version);
        return false;
    }
    LOCK();
    memcpy(&S.cfg, cfg, sizeof S.cfg);
    UNLOCK();

    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_blob(h, NVS_CFG, &S.cfg, sizeof S.cfg);
        nvs_commit(h);
        nvs_close(h);
    }
    ESP_LOGI(TAG, "config updated: %u CCA, %u Ah, installed %lu",
             S.cfg.rated_cca, S.cfg.rated_ah, (unsigned long)S.cfg.installed_at);
    return true;
}

void bb_config_factory_reset(void)
{
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_all(h); nvs_commit(h); nvs_close(h);
    }
    LOCK(); config_defaults(&S.cfg); UNLOCK();
}

/* --------------------------- time -------------------------------- */

void bb_time_set(uint32_t epoch_s)
{
    LOCK();
    S.epoch_at_sync = epoch_s;
    S.us_at_sync = esp_timer_get_time();
    S.time_synced = true;
    UNLOCK();
    ESP_LOGI(TAG, "time synced to %lu", (unsigned long)epoch_s);
}

uint32_t bb_time_now(void)
{
    if (!S.time_synced) return 0;
    int64_t dt_us = esp_timer_get_time() - S.us_at_sync;
    return S.epoch_at_sync + (uint32_t)(dt_us / 1000000);
}

bool bb_time_synced(void) { return S.time_synced; }

/* --------------------------- live -------------------------------- */

void bb_live_update(const bb_live_t *live)
{
    LOCK(); S.live = *live; UNLOCK();
}

bb_live_t bb_live_get(void)
{
    LOCK(); bb_live_t l = S.live; UNLOCK(); return l;
}

void bb_telemetry_build(bb_telemetry_t *out)
{
    LOCK();
    memset(out, 0, sizeof *out);
    out->version      = BB_CONTRACT_VERSION;
    out->flags        = S.live.flags;
    out->uptime_ms    = (uint32_t)(esp_timer_get_time() / 1000);
    out->voltage_uv   = (int32_t)(S.live.volts * 1e6f);
    out->current_ua   = (int32_t)(S.live.amps * 1e6f);
    out->temp_centi_c = (int16_t)(S.live.temp_c * 100.0f);
    out->soc_permille = S.live.soc >= 0 ? (uint16_t)(S.live.soc * 1000.0f) : 0;
    out->soh_permille = 0;   /* the app owns SoH; the device does not guess */
    out->charge_mah   = (int32_t)(S.live.net_ah * 1000.0f);
    out->crank_count  = S.crank_count;
    if (S.live.soc >= 0) out->flags |= BB_TF_SOC_VALID;
    if (S.time_synced)   out->flags |= BB_TF_TIME_SYNCED;
    out->flags |= BB_TF_CONFIG_VALID;
    UNLOCK();
    bb_seal(out, sizeof *out);
}

/* ------------------------ crank ring ----------------------------- */

void bb_crank_push(const bb_crank_record_t *rec, const bb_waveform_sample_t *wf, size_t wf_len)
{
    LOCK();
    S.cranks[S.crank_head] = *rec;
    S.crank_head = (uint16_t)((S.crank_head + 1) % BB_CRANK_CAPACITY);
    if (S.crank_count < BB_CRANK_CAPACITY) S.crank_count++;
    if (S.next_seq <= rec->seq) S.next_seq = rec->seq + 1;

    if (wf && wf_len) {
        size_t n = wf_len > BB_WAVEFORM_POINTS ? BB_WAVEFORM_POINTS : wf_len;
        S.wf[S.wf_head].seq = rec->seq;
        S.wf[S.wf_head].len = (uint16_t)n;
        memcpy(S.wf[S.wf_head].pts, wf, n * sizeof(bb_waveform_sample_t));
        S.wf_head = (uint8_t)((S.wf_head + 1) % BB_WAVEFORM_SLOTS);
    }
    UNLOCK();
}

uint16_t bb_crank_count(void)   { return S.crank_count; }
uint32_t bb_crank_next_seq(void){ return S.next_seq; }

size_t bb_crank_list(uint32_t since_seq, bb_crank_record_t *out, size_t max)
{
    size_t n = 0;
    LOCK();
    /* Walk oldest -> newest so the app receives them in ascending seq order. */
    uint16_t start = (uint16_t)((S.crank_head + BB_CRANK_CAPACITY - S.crank_count) % BB_CRANK_CAPACITY);
    for (uint16_t i = 0; i < S.crank_count && n < max; i++) {
        const bb_crank_record_t *r = &S.cranks[(start + i) % BB_CRANK_CAPACITY];
        if (r->seq > since_seq) out[n++] = *r;
    }
    UNLOCK();
    return n;
}

size_t bb_crank_waveform(uint32_t seq, bb_waveform_sample_t *out, size_t max)
{
    size_t n = 0;
    LOCK();
    for (int i = 0; i < BB_WAVEFORM_SLOTS; i++) {
        if (S.wf[i].seq == seq && S.wf[i].len) {
            n = S.wf[i].len > max ? max : S.wf[i].len;
            memcpy(out, S.wf[i].pts, n * sizeof(bb_waveform_sample_t));
            break;
        }
    }
    UNLOCK();
    return n;
}

void bb_crank_clear(void)
{
    LOCK();
    S.crank_count = 0; S.crank_head = 0;
    memset(S.wf, 0, sizeof S.wf); S.wf_head = 0;
    UNLOCK();
}

/* --------------------------- log --------------------------------- */

void bb_log_push(const bb_log_sample_t *s)
{
    LOCK();
    S.log[S.log_head] = *s;
    S.log_head = (uint16_t)((S.log_head + 1) % BB_LOG_CAPACITY);
    if (S.log_count < BB_LOG_CAPACITY) S.log_count++;
    UNLOCK();
}

size_t bb_log_range(uint32_t since_epoch, uint32_t until_epoch, bb_log_sample_t *out, size_t max)
{
    size_t n = 0;
    LOCK();
    uint16_t start = (uint16_t)((S.log_head + BB_LOG_CAPACITY - S.log_count) % BB_LOG_CAPACITY);
    for (uint16_t i = 0; i < S.log_count && n < max; i++) {
        const bb_log_sample_t *s = &S.log[(start + i) % BB_LOG_CAPACITY];
        if (s->epoch_s >= since_epoch && s->epoch_s <= until_epoch) out[n++] = *s;
    }
    UNLOCK();
    return n;
}

/* -------------------------- status ------------------------------- */

void bb_status_set_wifi(bb_wifi_state_t st, const char *ssid, int8_t rssi, uint32_t ipv4)
{
    LOCK();
    S.wifi = st; S.rssi = rssi; S.ipv4 = ipv4;
    memset(S.ssid, 0, sizeof S.ssid);
    if (ssid) strncpy(S.ssid, ssid, sizeof S.ssid - 1);
    UNLOCK();
}

void bb_status_build(bb_status_t *out)
{
    LOCK();
    memset(out, 0, sizeof *out);
    out->version = BB_CONTRACT_VERSION;
    out->wifi_state = (uint8_t)S.wifi;
    out->rssi = S.rssi;
    size_t len = strlen(S.ssid);
    if (len > sizeof out->ssid) len = sizeof out->ssid;
    out->ssid_len = (uint8_t)len;
    memcpy(out->ssid, S.ssid, len);
    out->ipv4 = S.ipv4;
    out->last_error_code = S.last_error;
    out->uptime_ms = (uint32_t)(esp_timer_get_time() / 1000);
    out->free_heap = esp_get_free_heap_size();
    UNLOCK();
    bb_seal(out, sizeof *out);
}

void bb_device_info_build(bb_device_info_t *out)
{
    memset(out, 0, sizeof *out);
    out->contract_version = BB_CONTRACT_VERSION;
    out->hw_major = 1;
    out->fw_major = 0; out->fw_minor = 9; out->fw_patch = 0;
    memcpy(out->device_id, S.mac, 6);
    out->sample_rate_hz = 4000;
    out->crank_capacity = BB_CRANK_CAPACITY;
    bb_seal(out, sizeof *out);
}

const char *bb_device_name(void) { return S.name; }

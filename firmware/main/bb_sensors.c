/*
 * Sensing: ADS131M02 over VSPI, P3T1755 over I2C, and the sampling loop that
 * turns them into telemetry, crank records and the slow log.
 *
 * BUILD WITHOUT THE SENSOR BOARD: CONFIG_BB_SIMULATE_SENSORS makes this module
 * synthesise a plausible battery instead of talking to silicon, so the firmware
 * can be flashed to a bare DevKitC and the whole phone<->device link proven
 * before the PCB is populated. It is ON by default for exactly that reason.
 *
 * ⚠️ Two hardware caveats live here, both from docs/HARDWARE_FINDINGS.md:
 *   1. The current ZERO comes from config.i_offset_ua and is never hardcoded.
 *      The MAX40056's REF divider sits on the 1.65-1.75 V switching threshold,
 *      so which reference a given unit picks is a per-unit, per-temperature
 *      accident worth ~75 A of apparent offset. Trim it, do not assume it.
 *   2. CLKIN here is LEDC at 8.000 MHz, NOT the 8.192 MHz the datasheet
 *      assumes, because LEDC cannot synthesise 8.192 cleanly from an 80 MHz
 *      APB and its fractional divider dithers. Every derived rate is scaled
 *      accordingly. Replace with a MEMS oscillator before trusting amp-hours.
 */

#include <math.h>
#include <string.h>
#include "bb_sensors.h"
#include "bb_state.h"

#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "driver/ledc.h"
#include "driver/spi_master.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sdkconfig.h"

static const char *TAG = "bb_sense";

#ifndef CONFIG_BB_SIMULATE_SENSORS
#define CONFIG_BB_SIMULATE_SENSORS 1
#endif

#define ADC_CLKIN_HZ   8000000       /* see caveat 2 above */
#define SAMPLE_HZ      1000          /* rest/idle rate; crank capture bursts higher */
#define LOG_INTERVAL_S 60

/* Crank detection. A start pulls hundreds of amps within milliseconds; nothing
 * else on a parked car comes close, so the current threshold alone is a
 * reliable trigger and does not false-fire on headlights or a door. */
#define CRANK_TRIGGER_A     -50.0f
#define CRANK_RELEASE_A     -20.0f
#define CRANK_MIN_MS         120
#define CRANK_MAX_MS        4000
#define PRETRIGGER_SAMPLES   120     /* ~120 ms at 1 kSPS held before the trigger */

static spi_device_handle_t s_adc;
static i2c_master_dev_handle_t s_temp;
static bool s_hw_present = false;
static volatile bool s_force_ocv = false;

/* ---------------------- ADS131M02 (SPI) --------------------------- */

#define ADS_CMD_NULL   0x0000
#define ADS_CMD_RESET  0x0011
#define ADS_CMD_RREG   0xA000
#define ADS_CMD_WREG   0x6000
#define ADS_REG_ID     0x00
#define ADS_REG_MODE   0x02
#define ADS_REG_CLOCK  0x03

/* The part talks in 24-bit words: [response][ch0][ch1][crc] = 12 bytes/frame. */
#define ADS_WORDS 4
#define ADS_FRAME (ADS_WORDS * 3)

static void ads_clkin_start(void)
{
    ledc_timer_config_t t = {
        .speed_mode = LEDC_HIGH_SPEED_MODE,
        .duty_resolution = LEDC_TIMER_2_BIT,   /* 80 MHz / 8 MHz leaves ~3 bits */
        .timer_num = LEDC_TIMER_0,
        .freq_hz = ADC_CLKIN_HZ,
        .clk_cfg = LEDC_USE_APB_CLK,
    };
    if (ledc_timer_config(&t) != ESP_OK) { ESP_LOGE(TAG, "CLKIN timer config failed"); return; }
    ledc_channel_config_t c = {
        .gpio_num = BB_PIN_ADC_CLKIN,
        .speed_mode = LEDC_HIGH_SPEED_MODE,
        .channel = LEDC_CHANNEL_0,
        .timer_sel = LEDC_TIMER_0,
        .duty = 2,                              /* 50% at 2-bit resolution */
        .hpoint = 0,
    };
    if (ledc_channel_config(&c) != ESP_OK) ESP_LOGE(TAG, "CLKIN channel config failed");
    else ESP_LOGI(TAG, "CLKIN %d Hz on GPIO%d", ADC_CLKIN_HZ, BB_PIN_ADC_CLKIN);
}

static esp_err_t ads_xfer(const uint8_t *tx, uint8_t *rx, size_t len)
{
    spi_transaction_t t = { .length = len * 8, .tx_buffer = tx, .rx_buffer = rx };
    return spi_device_polling_transmit(s_adc, &t);
}

static esp_err_t ads_command(uint16_t cmd, uint8_t *rx)
{
    uint8_t tx[ADS_FRAME] = {0};
    tx[0] = (uint8_t)(cmd >> 8);
    tx[1] = (uint8_t)(cmd & 0xff);
    return ads_xfer(tx, rx, ADS_FRAME);
}

static int32_t ads_word24(const uint8_t *p)
{
    int32_t v = ((int32_t)p[0] << 16) | ((int32_t)p[1] << 8) | p[2];
    if (v & 0x800000) v -= 0x1000000;    /* sign-extend 24-bit two's complement */
    return v;
}

static bool ads_init(void)
{
    spi_bus_config_t bus = {
        .mosi_io_num = BB_PIN_ADC_MOSI,
        .miso_io_num = BB_PIN_ADC_MISO,
        .sclk_io_num = BB_PIN_ADC_SCLK,
        .quadwp_io_num = -1, .quadhd_io_num = -1,
        .max_transfer_sz = 64,
    };
    if (spi_bus_initialize(SPI3_HOST, &bus, SPI_DMA_CH_AUTO) != ESP_OK) return false;

    spi_device_interface_config_t dev = {
        .clock_speed_hz = 2 * 1000 * 1000,
        .mode = 1,                 /* ADS131M02 is CPOL=0, CPHA=1 */
        .spics_io_num = BB_PIN_ADC_CS,
        .queue_size = 4,
    };
    if (spi_bus_add_device(SPI3_HOST, &dev, &s_adc) != ESP_OK) return false;

    gpio_config_t drdy = {
        .pin_bit_mask = 1ULL << BB_PIN_ADC_DRDY,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
    };
    gpio_config(&drdy);

    uint8_t rx[ADS_FRAME];
    ads_command(ADS_CMD_RESET, rx);
    vTaskDelay(pdMS_TO_TICKS(10));
    ads_command(ADS_CMD_RREG | (ADS_REG_ID << 7) | 0, rx);
    ads_command(ADS_CMD_NULL, rx);
    uint16_t id = ((uint16_t)rx[0] << 8) | rx[1];
    ESP_LOGI(TAG, "ADS131M02 ID register = 0x%04x", id);
    /* 0xffff / 0x0000 means nothing is driving MISO — no board attached. */
    return id != 0xffff && id != 0x0000;
}

/** Read one simultaneous V/I pair. Returns false if DRDY never asserted. */
static bool ads_read(int32_t *ch0_current, int32_t *ch1_voltage)
{
    int guard = 0;
    while (gpio_get_level(BB_PIN_ADC_DRDY) && guard++ < 10000) { /* spin */ }
    if (guard >= 10000) return false;
    uint8_t tx[ADS_FRAME] = {0}, rx[ADS_FRAME] = {0};
    if (ads_xfer(tx, rx, ADS_FRAME) != ESP_OK) return false;
    *ch0_current = ads_word24(&rx[3]);
    *ch1_voltage = ads_word24(&rx[6]);
    return true;
}

/* ----------------------- P3T1755 (I2C) ---------------------------- */

static bool temp_init(void)
{
    i2c_master_bus_config_t bus = {
        .i2c_port = I2C_NUM_0,
        .sda_io_num = BB_PIN_I2C_SDA,
        .scl_io_num = BB_PIN_I2C_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };
    i2c_master_bus_handle_t h;
    if (i2c_new_master_bus(&bus, &h) != ESP_OK) return false;
    i2c_device_config_t dev = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = BB_P3T1755_ADDR,
        .scl_speed_hz = 100000,
    };
    return i2c_master_bus_add_device(h, &dev, &s_temp) == ESP_OK;
}

static bool temp_read(float *out)
{
    uint8_t reg = 0x00, rx[2];
    if (i2c_master_transmit_receive(s_temp, &reg, 1, rx, 2, pdMS_TO_TICKS(50)) != ESP_OK) return false;
    int16_t raw = (int16_t)(((uint16_t)rx[0] << 8) | rx[1]);
    *out = (raw >> 4) * 0.0625f;    /* 12-bit, 0.0625 C/LSB */
    return true;
}

/* --------------------- engineering units -------------------------- */

/* ADS131M02 full-scale is +/-1.2 V at gain 1 over a 24-bit signed range. */
#define ADS_LSB_V (1.2f / 8388608.0f)

/* Divider: R4 14.3k over R6 931 => the node sees ~0.0611 of the battery.
 * Bench-calibrate this; the app writes the correction into v_gain_ppm. */
#define DIVIDER_RATIO 0.061125f

static float volts_from_raw(int32_t raw)
{
    const bb_config_t *c = bb_config_get();
    float v = (raw * ADS_LSB_V) / DIVIDER_RATIO;
    v = v * (1.0f + c->v_gain_ppm * 1e-6f) + c->v_offset_uv * 1e-6f;
    return v;
}

static float amps_from_raw(int32_t raw)
{
    const bb_config_t *c = bb_config_get();
    /* MAX40056 gain is 20 V/V for the -U variant across the shunt. */
    const float csa_gain = 20.0f;
    float shunt_ohm = (c->shunt_micro_ohm ? c->shunt_micro_ohm : 100) * 1e-6f;
    float v_shunt = (raw * ADS_LSB_V) / csa_gain;
    float a = v_shunt / shunt_ohm;
    a = a * (1.0f + c->i_gain_ppm * 1e-6f) + c->i_offset_ua * 1e-6f;
    return a;
}

/* ------------------------- simulation ----------------------------- */
#if CONFIG_BB_SIMULATE_SENSORS
static float sim_soc = 0.86f, sim_t = 0;
static int   sim_mode = 0;              /* 0 parked, 1 cranking, 2 running */
static float sim_crank_t = 0;

static void sim_step(float dt, float *volts, float *amps, float *temp_c)
{
    sim_t += dt;
    *temp_c = 21.0f + 3.0f * sinf(sim_t / 600.0f);
    const float r_int = 0.0045f;
    float ocv = 11.7f + 1.0f * sim_soc;

    /* Start the engine every two minutes so a bare board still produces crank
     * events to look at on the phone. */
    if (sim_mode == 0 && sim_t > 20.0f && fmodf(sim_t, 120.0f) < dt) {
        sim_mode = 1; sim_crank_t = 0;
    }

    if (sim_mode == 1) {
        sim_crank_t += dt;
        float steady = 190.0f, inrush = 150.0f * expf(-sim_crank_t / 0.035f);
        *amps = -(steady + inrush) * (1.0f + 0.10f * sinf(sim_crank_t * 44.0f));
        *volts = ocv + *amps * r_int;
        if (sim_crank_t > 0.62f) { sim_mode = 2; }
    } else if (sim_mode == 2) {
        *amps = 14.0f * (1.0f - sim_soc) + 0.5f;
        *volts = 14.2f;
        sim_soc += (*amps * dt / 3600.0f) / 60.0f;
        if (sim_soc > 0.99f) sim_soc = 0.99f;
        if (fmodf(sim_t, 120.0f) > 40.0f) sim_mode = 0;
    } else {
        *amps = -0.032f;
        *volts = ocv + *amps * r_int;
        sim_soc -= (0.032f * dt / 3600.0f) / 60.0f;
        if (sim_soc < 0.2f) sim_soc = 0.86f;
    }
}
#endif

/* ------------------------- sampling task -------------------------- */

typedef struct { float v, a; } vi_t;

static void sampling_task(void *arg)
{
    (void)arg;
    static vi_t pre[PRETRIGGER_SAMPLES];
    static bb_waveform_sample_t wf[BB_WAVEFORM_POINTS];
    size_t pre_head = 0, pre_fill = 0;

    bool in_crank = false;
    int64_t crank_start_us = 0;
    float crank_v_rest = 0, crank_v_min = 99, crank_i_peak = 0;
    size_t wf_n = 0;
    float temp_c = 20.0f;

    float net_ah = 0;
    float rest_s = 0;
    uint32_t last_log = 0;
    int64_t last_us = esp_timer_get_time();
    int temp_div = 0;

    const TickType_t period = pdMS_TO_TICKS(1000 / SAMPLE_HZ);
    TickType_t next = xTaskGetTickCount();

    for (;;) {
        vTaskDelayUntil(&next, period ? period : 1);
        int64_t now_us = esp_timer_get_time();
        float dt = (float)(now_us - last_us) / 1e6f;
        last_us = now_us;
        if (dt <= 0 || dt > 1.0f) dt = 1.0f / SAMPLE_HZ;

        float volts, amps;
        if (s_hw_present) {
            int32_t c0, c1;
            if (!ads_read(&c0, &c1)) continue;
            amps  = amps_from_raw(c0);
            volts = volts_from_raw(c1);
            if (++temp_div >= SAMPLE_HZ) { temp_div = 0; temp_read(&temp_c); }
        } else {
#if CONFIG_BB_SIMULATE_SENSORS
            sim_step(dt, &volts, &amps, &temp_c);
#else
            continue;
#endif
        }

        /* pre-trigger ring: the samples BEFORE a crank are what the dip is
         * measured against, so they must already be in hand when it fires */
        pre[pre_head] = (vi_t){ volts, amps };
        pre_head = (pre_head + 1) % PRETRIGGER_SAMPLES;
        if (pre_fill < PRETRIGGER_SAMPLES) pre_fill++;

        net_ah += (amps * dt) / 3600.0f;
        if (fabsf(amps) < 0.5f) rest_s += dt; else rest_s = 0;

        /* ---- crank state machine ---- */
        if (!in_crank && amps < CRANK_TRIGGER_A) {
            in_crank = true;
            crank_start_us = now_us;
            /* rest voltage = the oldest sample still in the pre-trigger ring */
            size_t oldest = (pre_head + PRETRIGGER_SAMPLES - pre_fill) % PRETRIGGER_SAMPLES;
            crank_v_rest = pre[oldest].v;
            crank_v_min = volts; crank_i_peak = amps; wf_n = 0;
        }
        if (in_crank) {
            if (volts < crank_v_min) crank_v_min = volts;
            if (amps < crank_i_peak) crank_i_peak = amps;
            if (wf_n < BB_WAVEFORM_POINTS) {
                wf[wf_n].v_mv = (uint16_t)(volts * 1000.0f);
                float da = amps * 10.0f;
                if (da < -32768.0f) da = -32768.0f;
                wf[wf_n].i_da = (int16_t)da;
                wf_n++;
            }
            uint32_t ms = (uint32_t)((now_us - crank_start_us) / 1000);
            if ((amps > CRANK_RELEASE_A && ms > CRANK_MIN_MS) || ms > CRANK_MAX_MS) {
                in_crank = false;
                float dv = crank_v_rest - crank_v_min;
                float di = fabsf(crank_i_peak);
                bb_crank_record_t rec;
                memset(&rec, 0, sizeof rec);
                rec.seq = bb_crank_next_seq();
                rec.uptime_ms = (uint32_t)(now_us / 1000);
                rec.epoch_s = bb_time_now();
                rec.v_rest_uv = (int32_t)(crank_v_rest * 1e6f);
                rec.v_min_uv  = (int32_t)(crank_v_min * 1e6f);
                rec.i_peak_ua = (int32_t)(crank_i_peak * 1e6f);
                rec.duration_ms = ms;
                rec.r_int_micro_ohm = (di > 1.0f && dv > 0) ? (uint32_t)((dv / di) * 1e6f) : 0;
                rec.cca_est = 0;                 /* the app derives CCA, not us */
                rec.temp_centi_c = (int16_t)(temp_c * 100.0f);
                rec.sample_count = (uint16_t)wf_n;
                rec.flags = BB_CF_TEMP_VALID | (wf_n ? BB_CF_WAVEFORM_STORED : 0);
                if (rest_s < 1800) rec.flags |= BB_CF_REST_UNCERTAIN;
                if (ms >= CRANK_MAX_MS) rec.flags |= BB_CF_NO_START;
                bb_seal(&rec, sizeof rec);
                bb_crank_push(&rec, wf, wf_n);
                ESP_LOGI(TAG, "crank #%lu: %.2fV -> %.2fV, %.0fA, %lums, %.2f mOhm",
                         (unsigned long)rec.seq, crank_v_rest, crank_v_min,
                         crank_i_peak, (unsigned long)ms, rec.r_int_micro_ohm / 1000.0f);
                rest_s = 0;
            }
        }

        /* ---- publish live state ---- */
        bb_live_t live = {
            .volts = volts, .amps = amps, .temp_c = temp_c,
            .soc = -1.0f, .net_ah = net_ah, .flags = 0,
            .uptime_ms = (uint32_t)(now_us / 1000),
        };
        if (in_crank)          live.flags |= BB_TF_CRANK_IN_PROGRESS;
        if (volts > 13.3f)     live.flags |= BB_TF_CHARGING | BB_TF_ENGINE_RUNNING;
        if (fabsf(amps) < 0.5f) live.flags |= BB_TF_AT_REST;
        bb_live_update(&live);

        /* ---- slow log ---- */
        uint32_t now_s = bb_time_now();
        if (now_s && (now_s - last_log >= LOG_INTERVAL_S)) {
            last_log = now_s;
            bb_log_sample_t s = {
                .epoch_s = now_s,
                .v_mv = (uint16_t)(volts * 1000.0f),
                .i_da = (int16_t)(amps * 10.0f),
                .temp_centi_c = (int16_t)(temp_c * 100.0f),
                .soc_permille = 0xffff,
            };
            bb_log_push(&s);
        }
    }
}

/* ---------------------------- API --------------------------------- */

bool bb_sensors_hardware_present(void) { return s_hw_present; }
void bb_sensors_force_ocv(void) { s_force_ocv = true; }

void bb_sensors_start(void)
{
    ads_clkin_start();
    bool spi_ok = ads_init();
    bool i2c_ok = temp_init();
    s_hw_present = spi_ok && i2c_ok;

    if (s_hw_present) {
        ESP_LOGI(TAG, "sensor board detected (ADS131M02 + P3T1755)");
    } else {
#if CONFIG_BB_SIMULATE_SENSORS
        ESP_LOGW(TAG, "no sensor board (spi=%d i2c=%d) — SIMULATING a battery so "
                      "the BLE link can be exercised on a bare DevKitC",
                 spi_ok, i2c_ok);
#else
        ESP_LOGE(TAG, "no sensor board and simulation is disabled — no data will be produced");
#endif
    }
    xTaskCreate(sampling_task, "bb_sample", 6144, NULL, 6, NULL);
}

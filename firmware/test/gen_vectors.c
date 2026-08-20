/*
 * Emits golden byte vectors for every wire struct, from the FIRMWARE's own
 * struct definitions. __tests__/contractVectors.test.ts encodes the same values
 * with the app's codec and asserts identical bytes.
 *
 * Compiling this at all also runs every _Static_assert in bb_contract.h, so a
 * size or offset drift fails here before it can reach a phone.
 *
 * Build:  cc -I../main -o gen_vectors gen_vectors.c ../main/bb_crc.c
 */

#include <stdio.h>
#include <string.h>
#include "bb_contract.h"

static void emit(const char *name, const void *p, size_t n)
{
    const uint8_t *b = (const uint8_t *)p;
    printf("  \"%s\": \"", name);
    for (size_t i = 0; i < n; i++) printf("%02x", b[i]);
    printf("\",\n");
}

int main(void)
{
    printf("{\n");

    bb_device_info_t info;
    memset(&info, 0, sizeof info);
    info.contract_version = BB_CONTRACT_VERSION;
    info.hw_major = 1;
    info.fw_major = 0; info.fw_minor = 9; info.fw_patch = 0;
    const uint8_t id[6] = { 0xaa, 0xbb, 0xcc, 0x01, 0x02, 0x03 };
    memcpy(info.device_id, id, 6);
    info.sample_rate_hz = 4000;
    info.crank_capacity = 200;
    bb_seal(&info, sizeof info);
    emit("deviceInfo", &info, sizeof info);

    bb_telemetry_t t;
    memset(&t, 0, sizeof t);
    t.version = BB_CONTRACT_VERSION;
    t.flags = BB_TF_AT_REST | BB_TF_SOC_VALID | BB_TF_SOH_VALID | BB_TF_CONFIG_VALID;
    t.uptime_ms = 1234567;
    t.voltage_uv = 12456789;      /* 12.456789 V */
    t.current_ua = -41250;        /* -41.25 mA, i.e. discharging */
    t.temp_centi_c = -1234;       /* -12.34 C, exercises the sign */
    t.soc_permille = 837;
    t.soh_permille = 651;
    t.charge_mah = -2750;         /* -2.75 Ah */
    t.crank_count = 200;
    bb_seal(&t, sizeof t);
    emit("telemetry", &t, sizeof t);

    bb_config_t c;
    memset(&c, 0, sizeof c);
    c.version = BB_CONTRACT_VERSION;
    c.chemistry = BB_CHEM_AGM;
    c.rated_cca = 750;
    c.rated_ah = 72;
    c.reserve_capacity_min = 140;
    c.installed_at = 1660000000u;
    c.shunt_micro_ohm = 100;
    c.v_gain_ppm = -1500;
    c.v_offset_uv = 2300;
    c.i_gain_ppm = 800;
    c.i_offset_ua = -125000;      /* the CSA zero trim, negative */
    c.flags = 0x0001;
    bb_seal(&c, sizeof c);
    emit("config", &c, sizeof c);

    bb_status_t s;
    memset(&s, 0, sizeof s);
    s.version = BB_CONTRACT_VERSION;
    s.wifi_state = BB_WIFI_CONNECTED;
    s.rssi = -52;
    const char *ssid = "ImpulseLab";
    s.ssid_len = (uint8_t)strlen(ssid);
    memcpy(s.ssid, ssid, s.ssid_len);
    /* 192.168.1.87 packed little-endian: octet0 in the low byte */
    s.ipv4 = (uint32_t)192 | ((uint32_t)168 << 8) | ((uint32_t)1 << 16) | ((uint32_t)87 << 24);
    s.last_error_code = 0;
    s.uptime_ms = 987654;
    s.free_heap = 210000;
    bb_seal(&s, sizeof s);
    emit("status", &s, sizeof s);

    bb_crank_record_t k;
    memset(&k, 0, sizeof k);
    k.seq = 244;
    k.uptime_ms = 55000;
    k.epoch_s = 1660000123u;
    k.v_rest_uv = 12580000;       /* 12.58 V */
    k.v_min_uv  = 11030000;       /* 11.03 V */
    k.i_peak_ua = -196000000;     /* -196 A */
    k.duration_ms = 709;
    k.r_int_micro_ohm = 7908;     /* 7.908 mOhm */
    k.cca_est = 408;
    k.temp_centi_c = 550;         /* 5.50 C */
    k.sample_count = BB_WAVEFORM_POINTS;
    k.flags = BB_CF_WAVEFORM_STORED | BB_CF_TEMP_VALID;
    bb_seal(&k, sizeof k);
    emit("crankRecord", &k, sizeof k);

    bb_waveform_sample_t w[3] = {
        { .v_mv = 12580, .i_da = -30 },
        { .v_mv = 11030, .i_da = -1960 },
        { .v_mv = 14200, .i_da =  300 },
    };
    emit("waveform3", w, sizeof w);

    bb_log_sample_t g[2] = {
        { .epoch_s = 1660000000u, .v_mv = 12610, .i_da = -1,   .temp_centi_c = 2210, .soc_permille = 830 },
        { .epoch_s = 1660003600u, .v_mv = 12480, .i_da = -420, .temp_centi_c = -510, .soc_permille = 0xffff },
    };
    emit("logSamples2", g, sizeof g);

    /* Command frame: SET_TIME with a u32 argument. */
    uint8_t cmd[2 + 4 + 2];
    cmd[0] = BB_CMD_SET_TIME;
    cmd[1] = 4;
    uint32_t epoch = 1660000000u;
    memcpy(&cmd[2], &epoch, 4);
    bb_seal(cmd, sizeof cmd);
    emit("cmdSetTime", cmd, sizeof cmd);

    /* Bulk request: LIST_CRANKS since seq 240. */
    uint8_t req[1 + 4 + 2];
    req[0] = BB_BULK_LIST_CRANKS;
    uint32_t since = 240;
    memcpy(&req[1], &since, 4);
    bb_seal(req, sizeof req);
    emit("bulkReqListCranks", req, sizeof req);

    /* Bulk data frame carrying a 5-byte payload. */
    uint8_t frame[BB_BULK_HEADER_BYTES + 5 + 2];
    bb_bulk_header_t *h = (bb_bulk_header_t *)frame;
    h->type = BB_BULK_FRAME_CHUNK;
    h->xfer_id = 7;
    h->chunk_index = 3;
    h->total_chunks = 12;
    h->len = 5;
    const uint8_t payload[5] = { 0xde, 0xad, 0xbe, 0xef, 0x01 };
    memcpy(frame + BB_BULK_HEADER_BYTES, payload, 5);
    bb_seal(frame, sizeof frame);
    emit("bulkFrameChunk", frame, sizeof frame);

    /* CRC of a known string, to pin the polynomial and init value. */
    printf("  \"crcOf123456789\": \"%04x\"\n", bb_crc16((const uint8_t *)"123456789", 9));
    printf("}\n");
    return 0;
}

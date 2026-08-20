/*
 * BLE GATT server.
 *
 * NimBLE rather than Bluedroid: roughly 30 kB less RAM, which matters on a
 * WROOM-32D that also has to hold a crank ring buffer and a 48 h log.
 *
 * The whole device contract is served from here, but no sensor code lives in
 * this file — everything is read out of bb_state, so the radio and the sampling
 * loop never block each other.
 */

#include <string.h>
#include "bb_ble.h"
#include "bb_state.h"

#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"

#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "host/ble_hs.h"
#include "host/util/util.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"

static const char *TAG = "bb_ble";

static uint8_t  s_addr_type;
static uint16_t s_conn = BLE_HS_CONN_HANDLE_NONE;
static uint16_t s_mtu = 23;

static uint16_t h_telemetry, h_bulk_data, h_status;

/* Bulk transfer request, handed from the GATT write callback to the streaming
 * task. Streaming from the callback would block the NimBLE host task. */
typedef struct { uint8_t op; uint32_t a0, a1; } bulk_req_t;
static QueueHandle_t s_bulk_q;
static volatile uint16_t s_xfer_id = 1;
static volatile bool s_abort = false;

/* ---------------------------- UUIDs ------------------------------- */

static const ble_uuid128_t uuid_svc     = BLE_UUID128_INIT(BB_UUID128_BYTES(BB_SVC_UUID16));
static const ble_uuid128_t uuid_info    = BLE_UUID128_INIT(BB_UUID128_BYTES(BB_CHR_DEVICE_INFO));
static const ble_uuid128_t uuid_telem   = BLE_UUID128_INIT(BB_UUID128_BYTES(BB_CHR_TELEMETRY));
static const ble_uuid128_t uuid_config  = BLE_UUID128_INIT(BB_UUID128_BYTES(BB_CHR_CONFIG));
static const ble_uuid128_t uuid_cmd     = BLE_UUID128_INIT(BB_UUID128_BYTES(BB_CHR_COMMAND));
static const ble_uuid128_t uuid_bulkctl = BLE_UUID128_INIT(BB_UUID128_BYTES(BB_CHR_BULK_CTRL));
static const ble_uuid128_t uuid_bulkdat = BLE_UUID128_INIT(BB_UUID128_BYTES(BB_CHR_BULK_DATA));
static const ble_uuid128_t uuid_status  = BLE_UUID128_INIT(BB_UUID128_BYTES(BB_CHR_STATUS));

/* --------------------------- helpers ------------------------------ */

static int reply(struct os_mbuf *om, const void *data, size_t len)
{
    return os_mbuf_append(om, data, len) == 0 ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
}

static void handle_command(const uint8_t *buf, size_t len);

/* ------------------------ access callbacks ------------------------ */

static int chr_access(uint16_t conn, uint16_t attr, struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    (void)conn; (void)attr; (void)arg;

    switch (ctxt->op) {
    case BLE_GATT_ACCESS_OP_READ_CHR: {
        if (ble_uuid_cmp(ctxt->chr->uuid, &uuid_info.u) == 0) {
            bb_device_info_t d; bb_device_info_build(&d);
            return reply(ctxt->om, &d, sizeof d);
        }
        if (ble_uuid_cmp(ctxt->chr->uuid, &uuid_config.u) == 0) {
            return reply(ctxt->om, bb_config_get(), sizeof(bb_config_t));
        }
        if (ble_uuid_cmp(ctxt->chr->uuid, &uuid_status.u) == 0) {
            bb_status_t s; bb_status_build(&s);
            return reply(ctxt->om, &s, sizeof s);
        }
        if (ble_uuid_cmp(ctxt->chr->uuid, &uuid_telem.u) == 0) {
            bb_telemetry_t t; bb_telemetry_build(&t);
            return reply(ctxt->om, &t, sizeof t);
        }
        return BLE_ATT_ERR_UNLIKELY;
    }

    case BLE_GATT_ACCESS_OP_WRITE_CHR: {
        uint16_t len = OS_MBUF_PKTLEN(ctxt->om);
        uint8_t buf[64];
        if (len > sizeof buf) return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
        uint16_t got = 0;
        if (ble_hs_mbuf_to_flat(ctxt->om, buf, sizeof buf, &got) != 0) {
            return BLE_ATT_ERR_UNLIKELY;
        }

        if (ble_uuid_cmp(ctxt->chr->uuid, &uuid_config.u) == 0) {
            if (got != sizeof(bb_config_t)) return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            return bb_config_set((const bb_config_t *)buf) ? 0 : BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
        }

        if (ble_uuid_cmp(ctxt->chr->uuid, &uuid_cmd.u) == 0) {
            if (got < 4) return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            if (!bb_verify(buf, got)) {
                ESP_LOGW(TAG, "command rejected: bad CRC");
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            handle_command(buf, got);
            return 0;
        }

        if (ble_uuid_cmp(ctxt->chr->uuid, &uuid_bulkctl.u) == 0) {
            if (got < 3 || !bb_verify(buf, got)) return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            bulk_req_t req = { .op = buf[0] };
            if (got >= 7) memcpy(&req.a0, &buf[1], 4);
            if (got >= 11) memcpy(&req.a1, &buf[5], 4);
            if (req.op == BB_BULK_ABORT) { s_abort = true; return 0; }
            if (req.op == BB_BULK_ACK)   { return 0; }  /* flow control only */
            s_abort = false;
            xQueueSend(s_bulk_q, &req, 0);
            return 0;
        }
        return BLE_ATT_ERR_UNLIKELY;
    }

    default:
        return BLE_ATT_ERR_UNLIKELY;
    }
}

/* --------------------------- service ------------------------------ */

static const struct ble_gatt_chr_def chrs[] = {
    { .uuid = &uuid_info.u,    .access_cb = chr_access, .flags = BLE_GATT_CHR_F_READ },
    { .uuid = &uuid_telem.u,   .access_cb = chr_access, .val_handle = &h_telemetry,
      .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_NOTIFY },
    { .uuid = &uuid_config.u,  .access_cb = chr_access,
      .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_WRITE },
    { .uuid = &uuid_cmd.u,     .access_cb = chr_access, .flags = BLE_GATT_CHR_F_WRITE },
    { .uuid = &uuid_bulkctl.u, .access_cb = chr_access, .flags = BLE_GATT_CHR_F_WRITE },
    { .uuid = &uuid_bulkdat.u, .access_cb = chr_access, .val_handle = &h_bulk_data,
      .flags = BLE_GATT_CHR_F_NOTIFY },
    { .uuid = &uuid_status.u,  .access_cb = chr_access, .val_handle = &h_status,
      .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_NOTIFY },
    { 0 },
};

static const struct ble_gatt_svc_def svcs[] = {
    { .type = BLE_GATT_SVC_TYPE_PRIMARY, .uuid = &uuid_svc.u, .characteristics = chrs },
    { 0 },
};

/* -------------------------- commands ------------------------------ */

static void handle_command(const uint8_t *buf, size_t len)
{
    uint8_t cmd = buf[0];
    uint8_t alen = buf[1];
    const uint8_t *arg = &buf[2];
    if ((size_t)alen + 4 > len) { ESP_LOGW(TAG, "command arg overruns frame"); return; }

    switch (cmd) {
    case BB_CMD_SET_TIME:
        if (alen >= 4) { uint32_t e; memcpy(&e, arg, 4); bb_time_set(e); }
        break;
    case BB_CMD_ZERO_COULOMB: {
        uint16_t permille = 1000;
        if (alen >= 2) memcpy(&permille, arg, 2);
        bb_live_t l = bb_live_get();
        l.net_ah = 0; l.soc = permille / 1000.0f;
        bb_live_update(&l);
        ESP_LOGI(TAG, "coulomb counter re-anchored at %u permille", permille);
        break;
    }
    case BB_CMD_CLEAR_CRANKS:  bb_crank_clear(); break;
    case BB_CMD_FORGET_WIFI:   bb_status_set_wifi(BB_WIFI_DISABLED, NULL, 0, 0); break;
    case BB_CMD_FACTORY_RESET: bb_config_factory_reset(); /* fallthrough */
    case BB_CMD_REBOOT:
        ESP_LOGW(TAG, "rebooting on request");
        vTaskDelay(pdMS_TO_TICKS(200));
        esp_restart();
        break;
    case BB_CMD_FORCE_OCV:
        ESP_LOGI(TAG, "forced OCV reading requested");
        break;
    case BB_CMD_SET_WIFI:
        /* Provisioning is not implemented yet; acknowledged and logged so the
         * app's flow can be exercised end to end before the WiFi path exists. */
        ESP_LOGW(TAG, "SET_WIFI received (%u byte arg) — provisioning not yet implemented", alen);
        bb_status_set_wifi(BB_WIFI_FAILED, NULL, 0, 0);
        break;
    default:
        ESP_LOGW(TAG, "unknown command 0x%02x", cmd);
        break;
    }
}

/* ------------------------ bulk transfer --------------------------- */

static int notify_bulk(const uint8_t *frame, size_t len)
{
    if (s_conn == BLE_HS_CONN_HANDLE_NONE) return -1;
    struct os_mbuf *om = ble_hs_mbuf_from_flat(frame, len);
    if (!om) return -1;
    return ble_gatts_notify_custom(s_conn, h_bulk_data, om);
}

/** Stream a blob as Header / Chunk* / End, sized to the negotiated MTU. */
static void bulk_send(const uint8_t *data, size_t total)
{
    /* ATT overhead is 3 bytes; our own framing is 8 + a 2-byte CRC. */
    size_t max_payload = (s_mtu > 3 + BB_BULK_HEADER_BYTES + 2)
                       ? (size_t)(s_mtu - 3 - BB_BULK_HEADER_BYTES - 2) : 16;
    if (max_payload > 200) max_payload = 200;   /* len field is a byte */
    uint16_t chunks = (uint16_t)((total + max_payload - 1) / max_payload);
    if (chunks == 0) chunks = 0;
    uint16_t xid = s_xfer_id++;

    uint8_t frame[256];
    bb_bulk_header_t *h = (bb_bulk_header_t *)frame;

    h->type = BB_BULK_FRAME_HEADER; h->xfer_id = xid;
    h->chunk_index = 0; h->total_chunks = chunks; h->len = 0;
    bb_seal(frame, BB_BULK_HEADER_BYTES + 2);
    if (notify_bulk(frame, BB_BULK_HEADER_BYTES + 2) != 0) return;

    for (uint16_t i = 0; i < chunks && !s_abort; i++) {
        size_t off = (size_t)i * max_payload;
        size_t n = total - off; if (n > max_payload) n = max_payload;
        h->type = BB_BULK_FRAME_CHUNK; h->xfer_id = xid;
        h->chunk_index = i; h->total_chunks = chunks; h->len = (uint8_t)n;
        memcpy(frame + BB_BULK_HEADER_BYTES, data + off, n);
        bb_seal(frame, BB_BULK_HEADER_BYTES + n + 2);
        while (notify_bulk(frame, BB_BULK_HEADER_BYTES + n + 2) != 0) {
            /* The controller's buffers are full; back off rather than drop the
             * chunk, because a gap is unrecoverable for the receiver. */
            vTaskDelay(pdMS_TO_TICKS(15));
            if (s_conn == BLE_HS_CONN_HANDLE_NONE || s_abort) return;
        }
        vTaskDelay(pdMS_TO_TICKS(6));
    }
    if (s_abort) return;

    h->type = BB_BULK_FRAME_END; h->xfer_id = xid;
    h->chunk_index = chunks; h->total_chunks = chunks; h->len = 0;
    bb_seal(frame, BB_BULK_HEADER_BYTES + 2);
    notify_bulk(frame, BB_BULK_HEADER_BYTES + 2);
}

static void bulk_task(void *arg)
{
    (void)arg;
    /* Sized for the largest response: 200 crank records at 44 bytes. */
    static uint8_t blob[BB_CRANK_CAPACITY * sizeof(bb_crank_record_t)];
    bulk_req_t req;

    for (;;) {
        if (xQueueReceive(s_bulk_q, &req, portMAX_DELAY) != pdTRUE) continue;
        size_t total = 0;

        switch (req.op) {
        case BB_BULK_LIST_CRANKS: {
            size_t n = bb_crank_list(req.a0, (bb_crank_record_t *)blob,
                                     sizeof(blob) / sizeof(bb_crank_record_t));
            total = n * sizeof(bb_crank_record_t);
            ESP_LOGI(TAG, "bulk: %u crank records since seq %lu", (unsigned)n, (unsigned long)req.a0);
            break;
        }
        case BB_BULK_CRANK_WAVEFORM: {
            size_t n = bb_crank_waveform(req.a0, (bb_waveform_sample_t *)blob, BB_WAVEFORM_POINTS);
            total = n * sizeof(bb_waveform_sample_t);
            ESP_LOGI(TAG, "bulk: waveform seq %lu, %u points", (unsigned long)req.a0, (unsigned)n);
            break;
        }
        case BB_BULK_SAMPLES: {
            uint32_t until = req.a1 ? req.a1 : 0xffffffffu;
            size_t cap = sizeof(blob) / sizeof(bb_log_sample_t);
            size_t n = bb_log_range(req.a0, until, (bb_log_sample_t *)blob, cap);
            total = n * sizeof(bb_log_sample_t);
            ESP_LOGI(TAG, "bulk: %u log samples", (unsigned)n);
            break;
        }
        default:
            continue;
        }
        bulk_send(blob, total);
    }
}

/* ---------------------------- GAP --------------------------------- */

static void advertise(void);

static int gap_event(struct ble_gap_event *ev, void *arg)
{
    (void)arg;
    switch (ev->type) {
    case BLE_GAP_EVENT_CONNECT:
        if (ev->connect.status == 0) {
            s_conn = ev->connect.conn_handle;
            s_mtu = ble_att_mtu(s_conn);
            ESP_LOGI(TAG, "connected, handle %u, mtu %u", s_conn, s_mtu);
        } else {
            ESP_LOGW(TAG, "connect failed (%d), advertising again", ev->connect.status);
            advertise();
        }
        break;

    case BLE_GAP_EVENT_DISCONNECT:
        ESP_LOGI(TAG, "disconnected (reason %d)", ev->disconnect.reason);
        s_conn = BLE_HS_CONN_HANDLE_NONE;
        s_mtu = 23;
        s_abort = true;
        advertise();
        break;

    case BLE_GAP_EVENT_MTU:
        s_mtu = ev->mtu.value;
        ESP_LOGI(TAG, "mtu now %u", s_mtu);
        if (s_mtu < BB_MIN_MTU) {
            /* The 28-byte telemetry frame will not fit in a 23-byte MTU. Say so
             * loudly — the alternative is silently truncated notifications. */
            ESP_LOGE(TAG, "MTU %u is below the %u the contract requires", s_mtu, BB_MIN_MTU);
        }
        break;

    case BLE_GAP_EVENT_ADV_COMPLETE:
        advertise();
        break;

    default: break;
    }
    return 0;
}

static void advertise(void)
{
    struct ble_hs_adv_fields fields;
    memset(&fields, 0, sizeof fields);
    fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    fields.tx_pwr_lvl_is_present = 1;
    fields.tx_pwr_lvl = BLE_HS_ADV_TX_PWR_LVL_AUTO;
    /* The service UUID goes in the advertisement so the app can scan filtered —
     * iOS requires a service filter for background scanning to work at all. */
    fields.uuids128 = (ble_uuid128_t *)&uuid_svc;
    fields.num_uuids128 = 1;
    fields.uuids128_is_complete = 1;
    if (ble_gap_adv_set_fields(&fields) != 0) ESP_LOGE(TAG, "adv_set_fields failed");

    /* Name goes in the scan response: a 128-bit UUID plus a name does not fit
     * in one 31-byte advertising payload. */
    struct ble_hs_adv_fields rsp;
    memset(&rsp, 0, sizeof rsp);
    const char *name = bb_device_name();
    rsp.name = (uint8_t *)name;
    rsp.name_len = strlen(name);
    rsp.name_is_complete = 1;
    if (ble_gap_adv_rsp_set_fields(&rsp) != 0) ESP_LOGE(TAG, "adv_rsp_set_fields failed");

    struct ble_gap_adv_params p;
    memset(&p, 0, sizeof p);
    p.conn_mode = BLE_GAP_CONN_MODE_UND;
    p.disc_mode = BLE_GAP_DISC_MODE_GEN;
    int rc = ble_gap_adv_start(s_addr_type, NULL, BLE_HS_FOREVER, &p, gap_event, NULL);
    if (rc != 0) ESP_LOGE(TAG, "adv_start failed: %d", rc);
    else ESP_LOGI(TAG, "advertising as %s", name);
}

static void on_sync(void)
{
    ble_hs_util_ensure_addr(0);
    ble_hs_id_infer_auto(0, &s_addr_type);
    advertise();
}

static void on_reset(int reason) { ESP_LOGE(TAG, "nimble reset, reason %d", reason); }

static void host_task(void *param) { (void)param; nimble_port_run(); nimble_port_freertos_deinit(); }

/* ---------------------------- API --------------------------------- */

void bb_ble_notify_telemetry(void)
{
    if (s_conn == BLE_HS_CONN_HANDLE_NONE) return;
    bb_telemetry_t t; bb_telemetry_build(&t);
    struct os_mbuf *om = ble_hs_mbuf_from_flat(&t, sizeof t);
    if (om) ble_gatts_notify_custom(s_conn, h_telemetry, om);
}

bool bb_ble_connected(void) { return s_conn != BLE_HS_CONN_HANDLE_NONE; }

void bb_ble_start(void)
{
    s_bulk_q = xQueueCreate(4, sizeof(bulk_req_t));

    ESP_ERROR_CHECK(nimble_port_init());
    ble_hs_cfg.sync_cb = on_sync;
    ble_hs_cfg.reset_cb = on_reset;
    ble_hs_cfg.gatts_register_cb = NULL;
    ble_hs_cfg.store_status_cb = ble_store_util_status_rr;

    ble_svc_gap_init();
    ble_svc_gatt_init();
    ESP_ERROR_CHECK(ble_gatts_count_cfg(svcs));
    ESP_ERROR_CHECK(ble_gatts_add_svcs(svcs));
    ESP_ERROR_CHECK(ble_svc_gap_device_name_set(bb_device_name()));

    xTaskCreate(bulk_task, "bb_bulk", 4096, NULL, 5, NULL);
    nimble_port_freertos_init(host_task);
    ESP_LOGI(TAG, "BLE started");
}

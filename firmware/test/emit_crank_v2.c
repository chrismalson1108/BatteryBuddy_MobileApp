/*
 * Emits the golden crank-record vector used by __tests__/firmwareRoundTrip.test.ts.
 *
 * ⚠️ THE PACKING BELOW IS COPIED VERBATIM FROM THE FIRMWARE - put_u32, put_i16,
 * micros_of, crc16_ccitt and seal are the real functions from
 * Senior-Design-2336-BatteryBuddy/lib/Ble/src/Ble.cpp, with the same offsets in
 * the same order. That is the whole point: every other test checks one side
 * against its own idea of the format, and this one checks that the two repos
 * agree about actual bytes.
 *
 * The values are crank #1 captured off the vehicle, not invented.
 *
 *   cc -std=c11 -o emit emit_crank_v2.c -lm && ./emit
 *
 * Paste the hex into FROM_FIRMWARE in the test. Regenerate after ANY change to
 * packCrank; a diff there that this does not follow is exactly the silent
 * wire-format drift the test exists to catch.
 */
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include <math.h>

static void put_u8 (uint8_t*b,size_t o,uint8_t v){b[o]=v;}
static void put_u16(uint8_t*b,size_t o,uint16_t v){memcpy(b+o,&v,2);}
static void put_i16(uint8_t*b,size_t o,int16_t v){memcpy(b+o,&v,2);}
static void put_u32(uint8_t*b,size_t o,uint32_t v){memcpy(b+o,&v,4);}
static void put_i32(uint8_t*b,size_t o,int32_t v){memcpy(b+o,&v,4);}

static uint16_t crc16_ccitt(const uint8_t*d,size_t n){
  uint16_t c=0xFFFF;
  for(size_t i=0;i<n;i++){c^=(uint16_t)d[i]<<8;
    for(uint8_t b=0;b<8;b++) c=(c&0x8000)?(uint16_t)((c<<1)^0x1021):(uint16_t)(c<<1);}
  return c;
}
static void seal(uint8_t*b,size_t len){uint16_t c=crc16_ccitt(b,len-2);memcpy(b+len-2,&c,2);}
static int32_t micros_of(float v){
  if(!isfinite(v)) return 0;
  double u=(double)v*1e6;
  if(u> 2147483000.0) return  2147483000;
  if(u<-2147483000.0) return -2147483000;
  return (int32_t)llround(u);
}
#define SIZE_CRANK_RECORD 64
#define kCflagTempValid (1<<2)

int main(void){
  /* Chris's real crank #1 from the board, with v2 fields filled in. */
  uint32_t seq=1, uptime_ms=60437, epoch_s=1790293006, duration_ms=1347;
  float v_rest=12.330f, v_min=6.971f, v_max=14.144f;
  float i_peak=-592.60f, i_max=79.84f, i_at_vmin=-592.60f;
  float r_int=0.009043f, temp_c=37.75f;
  uint16_t cca_est=567, sample_count=5253, flags=kCflagTempValid;
  uint32_t bucket_us=256, pre_points=977;
  int32_t t_vmin=-251, t_ipeak=-251, t_recover=797, t_catch=880;

  uint8_t b[SIZE_CRANK_RECORD]; memset(b,0,sizeof b);
  put_u32(b,0,seq);
  put_u32(b,4,uptime_ms);
  put_u32(b,8,epoch_s);
  put_i32(b,12,micros_of(v_rest));
  put_i32(b,16,micros_of(v_min));
  put_i32(b,20,micros_of(i_peak));
  put_u32(b,24,duration_ms);
  put_u32(b,28,isfinite(r_int)?(uint32_t)llround((double)r_int*1e6):0);
  put_u16(b,32,cca_est);
  put_i16(b,34,(flags&kCflagTempValid)?(int16_t)lroundf(temp_c*100.0f):0);
  put_u16(b,36,sample_count);
  put_u16(b,38,flags);
  uint32_t bw64 = bucket_us/64u;
  put_u8(b,40,(uint8_t)(bw64>255?255:bw64));
  put_u8(b,41,(uint8_t)((pre_points/4)>255?255:(pre_points/4)));
  put_i32(b,42,isfinite(v_max)?micros_of(v_max):INT32_MIN);
  put_i32(b,46,isfinite(i_max)?micros_of(i_max):INT32_MIN);
  put_i32(b,50,isfinite(i_at_vmin)?micros_of(i_at_vmin):INT32_MIN);
  put_i16(b,54,(int16_t)t_vmin);
  put_i16(b,56,(int16_t)t_ipeak);
  put_i16(b,58,(int16_t)t_recover);
  put_i16(b,60,(int16_t)t_catch);
  seal(b,SIZE_CRANK_RECORD);

  for(size_t i=0;i<SIZE_CRANK_RECORD;i++) printf("%02x",b[i]);
  printf("\n");
  return 0;
}

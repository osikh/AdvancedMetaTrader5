// All settings come from environment variables (see README.md).
const env = process.env;
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export const config = {
  host: env.HOST || '127.0.0.1',          // interface for both listeners
  eaPort: num(env.EA_PORT, 5555),          // TCP port the MT5 EA connects to
  httpPort: num(env.PORT, 8787),           // HTTP + WebSocket port for browsers
  token: env.MT5_TOKEN || '',              // shared secret the EA must present (empty = none)
  // How MT5 server time is converted to UTC:
  //   auto    - EA offset of +2h/+3h => New York close rule (+2 winter / +3 US summer), otherwise the EA's offset
  //   nyclose - always the New York close rule
  //   fixed   - MT5_TZ_OFFSET hours (or the EA's reported offset when unset)
  //   none    - treat server time as UTC
  tzMode: (env.MT5_TZ_MODE || 'auto').toLowerCase(),
  tzOffsetHours: env.MT5_TZ_OFFSET === undefined || env.MT5_TZ_OFFSET === '' ? null : Number(env.MT5_TZ_OFFSET),
  requestTimeoutMs: num(env.REQUEST_TIMEOUT_MS, 30000),
  maxHistory: num(env.MAX_HISTORY, 5000),  // per request; the EA has its own cap too
  allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean), // empty = any
  verbose: env.VERBOSE === '1',
};

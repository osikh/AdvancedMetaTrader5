// MT5 reports bar times in the broker's server time. The web app works in UTC.
import { config } from './config.js';

// US daylight saving: second Sunday of March 07:00 UTC .. first Sunday of November 06:00 UTC.
function nthSunday(year, month, n) {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + (n - 1) * 7;
}
export function isUsDst(utcSec) {
  const y = new Date(utcSec * 1000).getUTCFullYear();
  const start = Date.UTC(y, 2, nthSunday(y, 2, 2), 7) / 1000;
  const end = Date.UTC(y, 10, nthSunday(y, 10, 1), 6) / 1000;
  return utcSec >= start && utcSec < end;
}

export class TimeMap {
  constructor() { this.eaOffset = 0; }
  setEaOffset(sec) { if (Number.isFinite(sec)) this.eaOffset = sec; }

  get mode() {
    const m = config.tzMode;
    if (m === 'auto') return this.eaOffset === 7200 || this.eaOffset === 10800 ? 'nyclose' : 'fixed';
    return m;
  }
  // server time minus UTC at a UTC instant
  offsetAt(utcSec) {
    switch (this.mode) {
      case 'none': return 0;
      case 'nyclose': return isUsDst(utcSec) ? 10800 : 7200;
      default: return config.tzOffsetHours != null ? config.tzOffsetHours * 3600 : this.eaOffset;
    }
  }
  toUtc(serverSec) {
    const guess = serverSec - this.offsetAt(serverSec);
    return serverSec - this.offsetAt(guess);
  }
  toServer(utcSec) { return utcSec + this.offsetAt(utcSec); }
  describe() { return { mode: this.mode, eaOffset: this.eaOffset, offsetNow: this.offsetAt(Date.now() / 1000) }; }
}

// Daily and longer bars are dated by the trading day: keep the date, drop the zone.
export const isDateTf = (mt5tf) => mt5tf === 'D1' || mt5tf === 'W1' || mt5tf === 'MN1';

//+------------------------------------------------------------------+
//| TVBridge.mq5                                                      |
//| Streams MT5 market data to the FreeTradingView bridge server.     |
//|                                                                   |
//|  * symbol list       (all symbols the broker offers)              |
//|  * live data         (bar updates per subscribed symbol/timeframe |
//|                       + bid/ask quotes per watched symbol)        |
//|  * historical data   (any symbol, any timeframe, paged backwards) |
//|                                                                   |
//| Transport: the EA is a TCP *client* that connects to the bridge   |
//| server (default 127.0.0.1:5555) and speaks newline-delimited JSON. |
//| Add the server address to Tools > Options > Expert Advisors >     |
//| "Allow WebRequest for listed URL" or SocketConnect is refused.    |
//+------------------------------------------------------------------+
#property copyright "FreeTradingView"
#property version   "1.00"
#property description "MT5 data bridge for the FreeTradingView web app"

input string InpHost       = "127.0.0.1"; // Bridge server host
input int    InpPort       = 5555;        // Bridge server port (EA side)
input string InpToken      = "";          // Shared token (must match MT5_TOKEN on the server, empty = none)
input int    InpTimerMs    = 50;          // Poll interval (ms)
input int    InpQuoteMs    = 200;         // Min interval between quotes of one symbol (ms)
input int    InpMaxHistory = 5000;        // Max bars per history request
input bool   InpVerbose    = false;       // Log every command

#define PROTOCOL_VERSION 1
#define RECONNECT_MS     3000
#define SYMBOL_CHUNK     250

//--- connection state
int    g_sock        = INVALID_HANDLE;
string g_inbuf       = "";
ulong  g_lastTry     = 0;
ulong  g_lastRecv    = 0;

//--- bar subscriptions (symbol + timeframe)
string           g_subSym[];
ENUM_TIMEFRAMES  g_subTf[];
string           g_subTfName[];
datetime         g_subT[];      // last pushed bar time
double           g_subC[];      // last pushed close
double           g_subH[];
double           g_subL[];
long             g_subV[];

//--- quote watch list
string  g_wSym[];
long    g_wMsc[];   // last pushed tick time_msc
ulong   g_wSent[];  // GetTickCount64 of the last push

//+------------------------------------------------------------------+
int OnInit()
  {
   EventSetMillisecondTimer(MathMax(10, InpTimerMs));
   PrintFormat("TVBridge: connecting to %s:%d", InpHost, InpPort);
   TryConnect();
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   Disconnect("deinit");
  }

void OnTick() { }   // all work happens on the timer (symbol independent)

void OnTimer()
  {
   if(g_sock == INVALID_HANDLE || !SocketIsConnected(g_sock))
     {
      if(g_sock != INVALID_HANDLE) Disconnect("connection lost");
      if(GetTickCount64() - g_lastTry >= RECONNECT_MS) TryConnect();
      return;
     }
   ReadSocket();
   if(g_sock == INVALID_HANDLE) return;
   PushBars();
   PushQuotes();
  }

//+------------------------------------------------------------------+
//| Connection                                                        |
//+------------------------------------------------------------------+
void TryConnect()
  {
   g_lastTry = GetTickCount64();
   g_sock = SocketCreate();
   if(g_sock == INVALID_HANDLE)
     {
      PrintFormat("TVBridge: SocketCreate failed (%d)", GetLastError());
      return;
     }
   if(!SocketConnect(g_sock, InpHost, InpPort, 2000))
     {
      int err = GetLastError();
      if(err == 4014)
         Print("TVBridge: socket functions are not allowed. Add ", InpHost,
               " to Tools > Options > Expert Advisors > 'Allow WebRequest for listed URL'.");
      else if(InpVerbose)
         PrintFormat("TVBridge: connect failed (%d), retrying", err);
      SocketClose(g_sock);
      g_sock = INVALID_HANDLE;
      return;
     }
   g_inbuf = "";
   g_lastRecv = GetTickCount64();
   PrintFormat("TVBridge: connected to %s:%d", InpHost, InpPort);
   SendHello();
  }

void Disconnect(string why)
  {
   if(g_sock != INVALID_HANDLE)
     {
      SocketClose(g_sock);
      g_sock = INVALID_HANDLE;
      PrintFormat("TVBridge: disconnected (%s)", why);
     }
   g_inbuf = "";
   // Subscriptions are owned by the server and re-sent after reconnect.
   ArrayResize(g_subSym, 0); ArrayResize(g_subTf, 0); ArrayResize(g_subTfName, 0);
   ArrayResize(g_subT, 0); ArrayResize(g_subC, 0); ArrayResize(g_subH, 0); ArrayResize(g_subL, 0); ArrayResize(g_subV, 0);
   ArrayResize(g_wSym, 0); ArrayResize(g_wMsc, 0); ArrayResize(g_wSent, 0);
  }

bool SendLine(string msg)
  {
   if(g_sock == INVALID_HANDLE) return(false);
   uchar data[];
   int n = StringToCharArray(msg + "\n", data, 0, WHOLE_ARRAY, CP_UTF8) - 1; // drop the terminating 0
   int off = 0;
   while(off < n)
     {
      int sent;
      if(off == 0) sent = SocketSend(g_sock, data, (uint)n);
      else
        {
         uchar rest[];
         ArrayCopy(rest, data, 0, off, n - off);
         sent = SocketSend(g_sock, rest, (uint)(n - off));
        }
      if(sent <= 0) { Disconnect("send failed"); return(false); }
      off += sent;
     }
   return(true);
  }

void ReadSocket()
  {
   uint avail = SocketIsReadable(g_sock);
   while(avail > 0)
     {
      uchar buf[];
      int got = SocketRead(g_sock, buf, avail, 100);
      if(got <= 0) break;
      g_inbuf += CharArrayToString(buf, 0, got, CP_UTF8);
      g_lastRecv = GetTickCount64();
      avail = SocketIsReadable(g_sock);
     }
   int nl;
   while(g_sock != INVALID_HANDLE && (nl = StringFind(g_inbuf, "\n")) >= 0)
     {
      string line = StringSubstr(g_inbuf, 0, nl);
      g_inbuf = StringSubstr(g_inbuf, nl + 1);
      StringTrimRight(line); StringTrimLeft(line);
      if(StringLen(line) > 0) HandleCommand(line);
     }
   if(StringLen(g_inbuf) > 1048576) { g_inbuf = ""; Print("TVBridge: input overflow, buffer cleared"); }
  }

//+------------------------------------------------------------------+
//| Commands (server -> EA)                                           |
//+------------------------------------------------------------------+
void HandleCommand(const string &line)
  {
   string type = JsonStr(line, "type");
   if(InpVerbose) Print("TVBridge <- ", StringSubstr(line, 0, 200));
   if(type == "ping")         { SendLine("{\"type\":\"pong\",\"id\":" + IntegerToString((long)JsonNum(line, "id")) + ",\"tzOffset\":" + IntegerToString(ServerOffset()) + ",\"serverTime\":" + IntegerToString((long)TimeTradeServer()) + "}"); }
   else if(type == "symbols") { CmdSymbols(line); }
   else if(type == "history") { CmdHistory(line); }
   else if(type == "subs")    { CmdSubs(JsonStr(line, "list")); }
   else if(type == "watch")   { CmdWatch(JsonStr(line, "symbols")); }
   else if(type == "symbol")  { CmdSymbolInfo(line); }
   else if(type == "error")   { Print("TVBridge: server error: ", JsonStr(line, "message")); }
  }

void SendHello()
  {
   string s = "{\"type\":\"hello\",\"version\":" + IntegerToString(PROTOCOL_VERSION);
   s += ",\"token\":\"" + JsonEscape(InpToken) + "\"";
   s += ",\"company\":\"" + JsonEscape(AccountInfoString(ACCOUNT_COMPANY)) + "\"";
   s += ",\"server\":\"" + JsonEscape(AccountInfoString(ACCOUNT_SERVER)) + "\"";
   s += ",\"login\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   s += ",\"build\":" + IntegerToString(TerminalInfoInteger(TERMINAL_BUILD));
   s += ",\"tzOffset\":" + IntegerToString(ServerOffset());
   s += ",\"serverTime\":" + IntegerToString((long)TimeTradeServer());
   s += ",\"maxBars\":" + IntegerToString(TerminalInfoInteger(TERMINAL_MAXBARS));
   s += "}";
   SendLine(s);
  }

// Server time minus UTC in seconds, rounded to 15 minutes.
int ServerOffset()
  {
   long d = (long)TimeTradeServer() - (long)TimeGMT();
   return((int)(MathRound(d / 900.0) * 900));
  }

//--- symbols ------------------------------------------------------
string SymbolJson(const string name)
  {
   string s = "{\"name\":\"" + JsonEscape(name) + "\"";
   s += ",\"desc\":\"" + JsonEscape(SymbolInfoString(name, SYMBOL_DESCRIPTION)) + "\"";
   s += ",\"path\":\"" + JsonEscape(SymbolInfoString(name, SYMBOL_PATH)) + "\"";
   s += ",\"exchange\":\"" + JsonEscape(SymbolInfoString(name, SYMBOL_EXCHANGE)) + "\"";
   s += ",\"base\":\"" + JsonEscape(SymbolInfoString(name, SYMBOL_CURRENCY_BASE)) + "\"";
   s += ",\"quote\":\"" + JsonEscape(SymbolInfoString(name, SYMBOL_CURRENCY_PROFIT)) + "\"";
   s += ",\"digits\":" + IntegerToString(SymbolInfoInteger(name, SYMBOL_DIGITS));
   s += ",\"point\":" + DoubleToString(SymbolInfoDouble(name, SYMBOL_POINT), 10);
   s += ",\"tick\":" + DoubleToString(SymbolInfoDouble(name, SYMBOL_TRADE_TICK_SIZE), 10);
   s += ",\"spread\":" + IntegerToString(SymbolInfoInteger(name, SYMBOL_SPREAD));
   s += ",\"calc\":" + IntegerToString(SymbolInfoInteger(name, SYMBOL_TRADE_CALC_MODE));
   s += ",\"sector\":" + IntegerToString(SymbolInfoInteger(name, SYMBOL_SECTOR));
   s += ",\"trade\":" + IntegerToString(SymbolInfoInteger(name, SYMBOL_TRADE_MODE));
   s += ",\"visible\":" + (SymbolInfoInteger(name, SYMBOL_SELECT) ? "true" : "false");
   s += ",\"custom\":" + (SymbolInfoInteger(name, SYMBOL_CUSTOM) ? "true" : "false");
   s += "}";
   return(s);
  }

void CmdSymbols(const string &line)
  {
   long id = (long)JsonNum(line, "id");
   int total = SymbolsTotal(false);
   int part = 0;
   string chunk = "";
   int inChunk = 0;
   for(int i = 0; i < total; i++)
     {
      string name = SymbolName(i, false);
      if(name == "") continue;
      if(inChunk > 0) StringAdd(chunk, ",");
      StringAdd(chunk, SymbolJson(name));
      inChunk++;
      if(inChunk >= SYMBOL_CHUNK)
        {
         SendLine("{\"type\":\"symbols\",\"id\":" + IntegerToString(id) + ",\"part\":" + IntegerToString(part) + ",\"total\":" + IntegerToString(total) + ",\"done\":false,\"list\":[" + chunk + "]}");
         part++; chunk = ""; inChunk = 0;
         if(g_sock == INVALID_HANDLE) return;
        }
     }
   SendLine("{\"type\":\"symbols\",\"id\":" + IntegerToString(id) + ",\"part\":" + IntegerToString(part) + ",\"total\":" + IntegerToString(total) + ",\"done\":true,\"list\":[" + chunk + "]}");
  }

void CmdSymbolInfo(const string &line)
  {
   long id = (long)JsonNum(line, "id");
   string sym = JsonStr(line, "symbol");
   bool custom;
   if(!SymbolExist(sym, custom)) { SendError(id, "unknown symbol " + sym); return; }
   SendLine("{\"type\":\"symbol\",\"id\":" + IntegerToString(id) + ",\"info\":" + SymbolJson(sym) + "}");
  }

//--- history ------------------------------------------------------
void CmdHistory(const string &line)
  {
   long id = (long)JsonNum(line, "id");
   string sym = JsonStr(line, "symbol");
   string tfs = JsonStr(line, "tf");
   long   to  = (long)JsonNum(line, "to");          // server time, exclusive; 0 = up to now
   int    cnt = (int)JsonNum(line, "count");
   if(cnt <= 0) cnt = 1000;
   if(cnt > InpMaxHistory) cnt = InpMaxHistory;

   ENUM_TIMEFRAMES tf;
   if(!TfFromString(tfs, tf)) { SendError(id, "bad timeframe " + tfs); return; }
   bool custom;
   if(!SymbolExist(sym, custom)) { SendError(id, "unknown symbol " + sym); return; }
   SymbolSelect(sym, true);

   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int got = -1;
   for(int attempt = 0; attempt < 15; attempt++)   // the terminal may still be downloading history
     {
      ResetLastError();
      if(to > 0) got = CopyRates(sym, tf, (datetime)(to - 1), cnt, rates);
      else       got = CopyRates(sym, tf, 0, cnt, rates);
      if(got >= cnt) break;
      int err = GetLastError();
      bool syncing = (err == 4401 || err == 4066 || !SeriesInfoInteger(sym, tf, SERIES_SYNCHRONIZED));
      if(!syncing && got >= 0) break;
      Sleep(200);
     }
   if(got < 0) got = 0;

   string s = "{\"type\":\"history\",\"id\":" + IntegerToString(id);
   s += ",\"symbol\":\"" + JsonEscape(sym) + "\",\"tf\":\"" + tfs + "\"";
   s += ",\"done\":" + (got < cnt ? "true" : "false");
   s += ",\"bars\":[";
   int written = 0;
   for(int i = 0; i < got; i++)
     {
      if(to > 0 && (long)rates[i].time >= to) continue;
      if(written++ > 0) StringAdd(s, ",");
      StringAdd(s, RateJson(sym, rates[i]));
     }
   StringAdd(s, "]}");
   SendLine(s);
  }

string RateJson(const string sym, const MqlRates &r)
  {
   int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   long v = r.real_volume > 0 ? r.real_volume : r.tick_volume;
   return("[" + IntegerToString((long)r.time) + "," + DoubleToString(r.open, dg) + "," + DoubleToString(r.high, dg) + ","
          + DoubleToString(r.low, dg) + "," + DoubleToString(r.close, dg) + "," + IntegerToString(v) + "]");
  }

//--- live bars ----------------------------------------------------
// list = "EURUSD|M1,XAUUSD|H1"  (the complete set; replaces the previous one)
void CmdSubs(const string list)
  {
   string items[];
   int n = StringSplit(list, ',', items);
   string nSym[]; ENUM_TIMEFRAMES nTf[]; string nName[]; datetime nT[]; double nC[], nH[], nL[]; long nV[];
   int k = 0;
   for(int i = 0; i < n; i++)
     {
      int bar = StringFind(items[i], "|");
      if(bar <= 0) continue;
      string sym = StringSubstr(items[i], 0, bar);
      string tfs = StringSubstr(items[i], bar + 1);
      ENUM_TIMEFRAMES tf;
      if(!TfFromString(tfs, tf)) continue;
      SymbolSelect(sym, true);
      ArrayResize(nSym, k + 1); ArrayResize(nTf, k + 1); ArrayResize(nName, k + 1); ArrayResize(nT, k + 1);
      ArrayResize(nC, k + 1); ArrayResize(nH, k + 1); ArrayResize(nL, k + 1); ArrayResize(nV, k + 1);
      nSym[k] = sym; nTf[k] = tf; nName[k] = tfs; nT[k] = 0; nC[k] = 0; nH[k] = 0; nL[k] = 0; nV[k] = -1;
      for(int j = 0; j < ArraySize(g_subSym); j++)          // keep state of existing subscriptions
         if(g_subSym[j] == sym && g_subTf[j] == tf) { nT[k] = g_subT[j]; nC[k] = g_subC[j]; nH[k] = g_subH[j]; nL[k] = g_subL[j]; nV[k] = g_subV[j]; break; }
      k++;
     }
   ArraySwap(g_subSym, nSym); ArraySwap(g_subTf, nTf); ArraySwap(g_subTfName, nName); ArraySwap(g_subT, nT);
   ArraySwap(g_subC, nC); ArraySwap(g_subH, nH); ArraySwap(g_subL, nL); ArraySwap(g_subV, nV);
   if(InpVerbose) PrintFormat("TVBridge: %d bar subscriptions", k);
  }

void PushBars()
  {
   int n = ArraySize(g_subSym);
   for(int i = 0; i < n && g_sock != INVALID_HANDLE; i++)
     {
      MqlRates r[];
      ArraySetAsSeries(r, false);
      if(CopyRates(g_subSym[i], g_subTf[i], 0, 2, r) < 1) continue;
      int last = ArraySize(r) - 1;
      long v = r[last].real_volume > 0 ? r[last].real_volume : r[last].tick_volume;
      if(r[last].time == g_subT[i] && r[last].close == g_subC[i] && r[last].high == g_subH[i] && r[last].low == g_subL[i] && v == g_subV[i])
         continue;
      bool newBar = (r[last].time != g_subT[i]);
      g_subT[i] = r[last].time; g_subC[i] = r[last].close; g_subH[i] = r[last].high; g_subL[i] = r[last].low; g_subV[i] = v;
      string s = "{\"type\":\"bar\",\"symbol\":\"" + JsonEscape(g_subSym[i]) + "\",\"tf\":\"" + g_subTfName[i] + "\",\"bars\":[";
      // on a new bar also resend the previous (now final) bar
      if(newBar && last > 0) s += RateJson(g_subSym[i], r[last - 1]) + ",";
      s += RateJson(g_subSym[i], r[last]) + "]}";
      SendLine(s);
     }
  }

//--- quotes -------------------------------------------------------
void CmdWatch(const string list)
  {
   string items[];
   int n = StringSplit(list, ',', items);
   string nSym[]; long nMsc[]; ulong nSent[];
   int k = 0;
   for(int i = 0; i < n; i++)
     {
      string sym = items[i];
      StringTrimLeft(sym); StringTrimRight(sym);
      if(sym == "") continue;
      bool custom;
      if(!SymbolExist(sym, custom)) continue;
      SymbolSelect(sym, true);
      ArrayResize(nSym, k + 1); ArrayResize(nMsc, k + 1); ArrayResize(nSent, k + 1);
      nSym[k] = sym; nMsc[k] = 0; nSent[k] = 0;
      k++;
     }
   ArraySwap(g_wSym, nSym); ArraySwap(g_wMsc, nMsc); ArraySwap(g_wSent, nSent);
  }

void PushQuotes()
  {
   ulong now = GetTickCount64();
   int n = ArraySize(g_wSym);
   for(int i = 0; i < n && g_sock != INVALID_HANDLE; i++)
     {
      if(now - g_wSent[i] < (ulong)InpQuoteMs) continue;
      MqlTick t;
      if(!SymbolInfoTick(g_wSym[i], t)) continue;
      if(t.time_msc == g_wMsc[i]) continue;
      g_wMsc[i] = t.time_msc; g_wSent[i] = now;
      string sym = g_wSym[i];
      int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      string s = "{\"type\":\"quote\",\"symbol\":\"" + JsonEscape(sym) + "\"";
      s += ",\"time\":" + IntegerToString(t.time_msc);
      s += ",\"bid\":" + DoubleToString(t.bid, dg);
      s += ",\"ask\":" + DoubleToString(t.ask, dg);
      s += ",\"last\":" + DoubleToString(t.last, dg);
      s += ",\"dayO\":" + DoubleToString(iOpen(sym, PERIOD_D1, 0), dg);
      s += ",\"dayH\":" + DoubleToString(iHigh(sym, PERIOD_D1, 0), dg);
      s += ",\"dayL\":" + DoubleToString(iLow(sym, PERIOD_D1, 0), dg);
      s += ",\"prev\":" + DoubleToString(iClose(sym, PERIOD_D1, 1), dg);
      s += ",\"vol\":" + IntegerToString(iVolume(sym, PERIOD_D1, 0));
      s += "}";
      SendLine(s);
     }
  }

void SendError(long id, string msg)
  {
   SendLine("{\"type\":\"error\",\"id\":" + IntegerToString(id) + ",\"message\":\"" + JsonEscape(msg) + "\"}");
  }

//+------------------------------------------------------------------+
//| Helpers                                                           |
//+------------------------------------------------------------------+
bool TfFromString(const string s, ENUM_TIMEFRAMES &tf)
  {
   if(s == "M1")  { tf = PERIOD_M1;  return(true); }
   if(s == "M2")  { tf = PERIOD_M2;  return(true); }
   if(s == "M3")  { tf = PERIOD_M3;  return(true); }
   if(s == "M4")  { tf = PERIOD_M4;  return(true); }
   if(s == "M5")  { tf = PERIOD_M5;  return(true); }
   if(s == "M6")  { tf = PERIOD_M6;  return(true); }
   if(s == "M10") { tf = PERIOD_M10; return(true); }
   if(s == "M12") { tf = PERIOD_M12; return(true); }
   if(s == "M15") { tf = PERIOD_M15; return(true); }
   if(s == "M20") { tf = PERIOD_M20; return(true); }
   if(s == "M30") { tf = PERIOD_M30; return(true); }
   if(s == "H1")  { tf = PERIOD_H1;  return(true); }
   if(s == "H2")  { tf = PERIOD_H2;  return(true); }
   if(s == "H3")  { tf = PERIOD_H3;  return(true); }
   if(s == "H4")  { tf = PERIOD_H4;  return(true); }
   if(s == "H6")  { tf = PERIOD_H6;  return(true); }
   if(s == "H8")  { tf = PERIOD_H8;  return(true); }
   if(s == "H12") { tf = PERIOD_H12; return(true); }
   if(s == "D1")  { tf = PERIOD_D1;  return(true); }
   if(s == "W1")  { tf = PERIOD_W1;  return(true); }
   if(s == "MN1") { tf = PERIOD_MN1; return(true); }
   return(false);
  }

string JsonEscape(const string s)
  {
   string r = "";
   int n = StringLen(s);
   for(int i = 0; i < n; i++)
     {
      ushort c = StringGetCharacter(s, i);
      if(c == '"')       r += "\\\"";
      else if(c == '\\') r += "\\\\";
      else if(c == '\n') r += "\\n";
      else if(c == '\r') r += "\\r";
      else if(c == '\t') r += "\\t";
      else if(c < 32)    r += StringFormat("\\u%04x", c);
      else               r += ShortToString(c);
     }
   return(r);
  }

// Minimal readers for the flat JSON objects the server sends.
int JsonValueStart(const string &json, const string key)
  {
   int p = StringFind(json, "\"" + key + "\"");
   if(p < 0) return(-1);
   p = StringFind(json, ":", p + StringLen(key) + 2);
   if(p < 0) return(-1);
   p++;
   int n = StringLen(json);
   while(p < n)
     {
      ushort c = StringGetCharacter(json, p);
      if(c != ' ' && c != '\t') break;
      p++;
     }
   return(p);
  }

string JsonStr(const string &json, const string key)
  {
   int p = JsonValueStart(json, key);
   if(p < 0 || StringGetCharacter(json, p) != '"') return("");
   string r = "";
   int n = StringLen(json);
   for(int i = p + 1; i < n; i++)
     {
      ushort c = StringGetCharacter(json, i);
      if(c == '"') break;
      if(c == '\\' && i + 1 < n)
        {
         i++;
         ushort e = StringGetCharacter(json, i);
         if(e == 'n') r += "\n";
         else if(e == 't') r += "\t";
         else if(e == 'r') r += "\r";
         else if(e == 'u' && i + 4 < n) { r += ShortToString((ushort)StringToInteger("0x" + StringSubstr(json, i + 1, 4))); i += 4; }
         else r += ShortToString(e);
        }
      else r += ShortToString(c);
     }
   return(r);
  }

double JsonNum(const string &json, const string key)
  {
   int p = JsonValueStart(json, key);
   if(p < 0) return(0);
   int n = StringLen(json), e = p;
   while(e < n)
     {
      ushort c = StringGetCharacter(json, e);
      if(!((c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E')) break;
      e++;
     }
   return(StringToDouble(StringSubstr(json, p, e - p)));
  }
//+------------------------------------------------------------------+

"use strict";

const axios = require("axios");
const { symbol } = require("./normalize");

const NIFTY500_URL = "https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv";
const NIFTY500_FALLBACK_URL = "https://raw.githubusercontent.com/BKKB20/nse-index-history/main/current_members/NIFTY_500.csv";

function isEquity(instrument) {
  return String(instrument?.segment ?? "").toUpperCase() === "NSE_EQ" ||
    (String(instrument?.exchange ?? "").toUpperCase() === "NSE" &&
     String(instrument?.instrument_type ?? "").toUpperCase() === "EQ");
}
function isStockOption(instrument) {
  const segment = String(instrument?.segment ?? "").toUpperCase();
  const exchange = String(instrument?.exchange ?? "").toUpperCase();
  const type = String(instrument?.instrument_type ?? "").toUpperCase();
  const optionType = String(instrument?.option_type ?? "").toUpperCase();
  const underlyingType = String(instrument?.underlying_type ?? "").toUpperCase();
  if (segment !== "NSE_FO" && exchange !== "NSE") return false;
  if (type === "OPTSTK") return !optionType || ["CE", "PE"].includes(optionType);
  if (["CE", "PE"].includes(type)) return !underlyingType || underlyingType === "EQUITY";
  return ["CE", "PE"].includes(optionType) && (!underlyingType || underlyingType === "EQUITY");
}
function parseCsvRows(csv) {
  const lines = String(csv ?? "").replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  if (lines.length < 450) throw new Error(`NIFTY500_CONSTITUENTS_TOO_SHORT:${lines.length}`);
  const headers = lines[0].split(",").map(x => x.trim().replace(/^"|"$/g, "").toUpperCase());
  const symbolIndex = headers.indexOf("SYMBOL") >= 0 ? headers.indexOf("SYMBOL") : 2;
  const industryIndex = headers.indexOf("INDUSTRY") >= 0 ? headers.indexOf("INDUSTRY") : 1;
  const rows = lines.slice(1).map(line => line.split(",").map(x => x.trim().replace(/^"|"$/g, "")));
  const bySymbol = new Map();
  for (const cols of rows) {
    const s = symbol(cols[symbolIndex] || cols[2] || cols[0]);
    if (s && s !== "SYMBOL") bySymbol.set(s, { symbol: s, sector: String(cols[industryIndex] || "UNKNOWN").trim() || "UNKNOWN" });
  }
  if (bySymbol.size < 450) throw new Error(`NIFTY500_INVALID_SYMBOL_COUNT:${bySymbol.size}`);
  return [...bySymbol.values()];
}
function parseCsvSymbols(csv) { return parseCsvRows(csv).map(row => row.symbol); }
async function fetchNifty500(http = axios) {
  const failures = [];
  for (const url of [NIFTY500_URL, NIFTY500_FALLBACK_URL]) {
    try {
      const response = await http.get(url, {
        timeout: 20000, responseType: "text",
        headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/csv,text/plain,*/*", "Referer": "https://www.niftyindices.com/" }
      });
      const rows = parseCsvRows(response.data);
      return { name: "NIFTY_500", source: url, symbols: rows.map(row => row.symbol), sectors: Object.fromEntries(rows.map(row => [row.symbol, row.sector])), count: rows.length };
    } catch (error) { failures.push(`${url}: ${error.message}`); }
  }
  throw new Error(`NIFTY500_FETCH_FAILED: ${failures.join(" | ")}`);
}
function buildFnoUniverse(instruments) {
  if (!Array.isArray(instruments) || !instruments.length) throw new Error("BROKER_INSTRUMENT_MASTER_EMPTY");
  const equities = new Map();
  for (const item of instruments.filter(isEquity)) {
    const s = symbol(item.trading_symbol ?? item.tradingSymbol ?? item.symbol);
    const key = String(item.instrument_key ?? item.instrumentKey ?? "").trim();
    if (s && key && !equities.has(s)) equities.set(s, { symbol: s, instrumentKey: key });
  }
  const foByKey = new Map();
  for (const item of instruments.filter(isStockOption)) {
    const underlyingKey = String(item.underlying_key ?? item.underlyingKey ?? "").trim();
    const underlyingSymbol = symbol(item.underlying_symbol ?? item.underlyingSymbol ?? item.underlying_stock_symbol);
    if (!underlyingKey) continue;
    if (!foByKey.has(underlyingKey)) foByKey.set(underlyingKey, new Set());
    if (underlyingSymbol) foByKey.get(underlyingKey).add(underlyingSymbol);
  }
  const futuresByKey = new Map();
  for (const item of instruments) {
    if (String(item?.segment ?? "").toUpperCase() !== "NSE_FO" || String(item?.instrument_type ?? "").toUpperCase() !== "FUTSTK") continue;
    const underlyingKey = String(item?.underlying_key ?? item?.underlyingKey ?? "").trim();
    const futureKey = String(item?.instrument_key ?? item?.instrumentKey ?? "").trim();
    if (underlyingKey && futureKey && !futuresByKey.has(underlyingKey)) futuresByKey.set(underlyingKey, futureKey);
  }
  const rows = [];
  for (const [stock, equity] of equities) {
    if (!foByKey.has(equity.instrumentKey)) continue;
    rows.push({ ...equity, futuresInstrumentKey: futuresByKey.get(equity.instrumentKey) || "", fnoVerified: true, identitySource: "NSE_EQ_TO_NSE_FO_UNDERLYING_KEY" });
  }
  return rows.sort((a, b) => a.symbol.localeCompare(b.symbol));
}
function buildFnoMovers(quotedRows, limit=100, minimumVolume=0) {
  const valid=(Array.isArray(quotedRows)?quotedRows:[])
    .filter(row=>row.fnoEligible===true&&row.quote?.valid===true&&row.quote.previousClose>0&&row.quote.volume!==null&&row.quote.volume>0&&row.quote.volume>=minimumVolume)
    .map(row=>({...row,changePercent:row.quote.changePercent}));
  const gainers=[...valid].filter(row=>row.changePercent>0).sort((a,b)=>b.changePercent-a.changePercent).slice(0,Math.ceil(limit/2));
  const losers=[...valid].filter(row=>row.changePercent<0).sort((a,b)=>a.changePercent-b.changePercent).slice(0,Math.floor(limit/2));
  return [...new Map([...gainers,...losers].map(row=>[row.symbol,row])).values()];
}
function findNiftyIndex(instruments) {
  const rows = (Array.isArray(instruments) ? instruments : []).filter(item => {
    if (String(item?.segment ?? "").toUpperCase() !== "NSE_INDEX") return false;
    const identity = [item.trading_symbol, item.tradingSymbol, item.name, item.instrument_key, item.instrumentKey].filter(Boolean).join(" ").toUpperCase();
    return /NIFTY\s*50|NIFTY50/.test(identity) && !/BANK|NEXT|FINANCIAL|MIDCAP|IT|AUTO|PHARMA/.test(identity);
  });
  const item = rows.find(x => String(x.instrument_key ?? x.instrumentKey ?? "").trim()) || rows[0];
  if (!item) return null;
  const instrumentKey = String(item.instrument_key ?? item.instrumentKey ?? "").trim();
  if (!instrumentKey) return null;
  return { symbol: "NIFTY", instrumentKey, fnoEligible: true, isNiftyIndex: true, identitySource: "NSE_INDEX_NIFTY_50" };
}
function buildUniverse(nifty500, fnoStocks, niftyIndex = null) {
  const sectors = nifty500?.sectors || {};
  const nifty = new Set((nifty500?.symbols ?? []).map(symbol).filter(Boolean));
  const fno = new Map((fnoStocks ?? []).map(row => [symbol(row.symbol), row]));
  const nifty500Rows = [...nifty].map(s => ({ symbol: s, sector: sectors[s] || "UNKNOWN", inNifty500: true, fnoEligible: fno.has(s), ...(fno.get(s) || {}) }));
  const fnoRows = [...fno.values()].map(row => ({ ...row, sector: sectors[row.symbol] || row.sector || "UNKNOWN", inNifty500: nifty.has(row.symbol), fnoEligible: true }));
  return {
    nifty500: nifty500Rows,
    fnoStocks: fnoRows,
    combined: [...new Map([...nifty500Rows, ...fnoRows, ...(niftyIndex ? [niftyIndex] : [])].map(row => [row.symbol, row])).values()]
  };
}
module.exports = { fetchNifty500, parseCsvSymbols, parseCsvRows, buildFnoUniverse, buildFnoMovers, buildUniverse, findNiftyIndex, isEquity, isStockOption };

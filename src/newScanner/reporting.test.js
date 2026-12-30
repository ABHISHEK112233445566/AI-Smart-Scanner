"use strict";
const assert=require("node:assert/strict");
const {scannerRow,dashboardRow}=require("./reporting");
const {DASHBOARD_HEADERS}=require("./schema");

const scanner=scannerRow({symbol:"IOC",directionalAnalysis:{direction:"BULLISH"},confidence:74,trendConfidence:74,entryConfidence:45});
assert.equal(scanner.confidence,74,"scanner confidence must report directional/trend confidence");
assert.equal(scanner.trendConfidence,74);
assert.equal(scanner.entryConfidence,45,"entry readiness must remain separate from directional confidence");

const dashboard=dashboardRow({
  symbol:"IOC",
  directionalAnalysis:{direction:"BULLISH"},
  quote:{ltp:146.57,volume:12708786},
  underlyingLevels:{entry:146.57,stopLoss:146.54,target:146.62,riskReward:1.67},
  optionContract:{side:"CE",strike:147},
  confidence:78,
  trendConfidence:78,
  entryConfidence:45,
  decision:"WATCH",
  riskValidation:{reasons:["UNDERLYING_QUOTE_STALE_OR_MARKET_CLOSED"]}
});
assert.equal(dashboard[DASHBOARD_HEADERS.indexOf("confidence")],78,
  "Dashboard must show directional confidence, not the 45-point entry-readiness cap");
assert.equal(dashboard[DASHBOARD_HEADERS.indexOf("decision")],"WATCH",
  "confidence display must not promote a blocked setup to TRADE");
console.log("NEW SCANNER REPORTING TESTS PASSED");

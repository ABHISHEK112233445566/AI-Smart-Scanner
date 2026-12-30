"use strict";
const assert=require("node:assert/strict");
const {scannerRow}=require("./reporting");
const row=scannerRow({symbol:"IOC",directionalAnalysis:{direction:"BULLISH"},confidence:74,trendConfidence:74,entryConfidence:45});
assert.equal(row.confidence,74,"confidence must report directional/trend confidence");
assert.equal(row.trendConfidence,74);
assert.equal(row.entryConfidence,45,"entry readiness must remain separate from directional confidence");
console.log("NEW SCANNER REPORTING TESTS PASSED");

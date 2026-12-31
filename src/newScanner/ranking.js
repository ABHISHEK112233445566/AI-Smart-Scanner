"use strict";

const { LIMITS } = require("./schema");

function directionalEdge(row) {
  const a = row?.directionalAnalysis || {};
  const direction = a.direction;
  if (!["BULLISH", "BEARISH"].includes(direction)) return 0;
  const rows = row?.timeframeAnalysis?.rows || [];
  const valid = rows.filter(x => x?.dataStatus === "VALID" && ["BULLISH", "BEARISH"].includes(x.direction));
  if (!valid.length) return direction === "BULLISH"
    ? Number(a.bullScore || 0) - Number(a.bearScore || 0)
    : Number(a.bearScore || 0) - Number(a.bullScore || 0);
  const weights = { daily: 1.5, fourHour: 1.4, oneHour: 1.2, fifteenMinute: 1, fiveMinute: 1 };
  let total = 0, weightTotal = 0;
  for (const frame of valid) {
    const w = weights[frame.timeframe] || 1;
    const bull = Number(frame.bullScore ?? 0), bear = Number(frame.bearScore ?? 0);
    const edge = frame.direction === "BULLISH" ? bull - bear : bear - bull;
    total += (direction === "BULLISH" ? edge : -edge) * w;
    weightTotal += w;
  }
  return weightTotal ? total / weightTotal : 0;
}

function directionalConfidence(row) {
  const analysis = row?.directionalAnalysis || {};
  const direction = analysis.direction;
  if (!["BULLISH", "BEARISH"].includes(direction)) return 0;
  const rows = row?.timeframeAnalysis?.rows || [];
  const valid = rows.filter(x => x?.dataStatus === "VALID" &&
    Number.isFinite(Number(x.bullScore)) && Number.isFinite(Number(x.bearScore)));
  if (!valid.length) {
    const aligned = direction === "BULLISH" ? Number(analysis.bullScore || 0) : Number(analysis.bearScore || 0);
    const opposing = direction === "BULLISH" ? Number(analysis.bearScore || 0) : Number(analysis.bullScore || 0);
    return Math.max(0, Math.min(100, Math.round(50 + (aligned - opposing) / 2)));
  }
  const weights = { daily: 1.5, fourHour: 1.4, oneHour: 1.2, fifteenMinute: 1, fiveMinute: 1 };
  let total = 0, weightTotal = 0;
  for (const frame of valid) {
    const w = weights[frame.timeframe] || 1;
    const bull = Number(frame.bullScore || 0), bear = Number(frame.bearScore || 0);
    const signed = direction === "BULLISH" ? bull - bear : bear - bull;
    total += Math.max(-100, Math.min(100, signed)) * w;
    weightTotal += w;
  }
  let score=Math.max(0,Math.min(100,Math.round(50+(weightTotal?total/weightTotal:0)/2)));
  const patterns=rows.filter(x=>x?.dataStatus==="VALID"&&["BULLISH","BEARISH"].includes(x.patternDirection));
  let adjustment=0;
  for(const frame of patterns){const weight=frame.patternStatus==="CONFIRMED"?8:frame.patternStatus==="BUILDING"?2:0;adjustment+=(frame.patternDirection===direction?weight:-weight);}
  return Math.max(0,Math.min(100,score+Math.max(-16,Math.min(16,adjustment))));
}

function frameFor(row, timeframe) {
  return (row?.timeframeAnalysis?.rows || []).find(x => x?.timeframe === timeframe && x?.dataStatus === "VALID") || null;
}
function directionAligned(direction, frame) {
  return Boolean(frame && frame.direction === direction);
}
function calculatePreMoveScore(row) {
  const direction = row?.directionalAnalysis?.direction;
  const m = row?.smartMoney || {};
  if (!["BULLISH", "BEARISH"].includes(direction)) return 0;
  const smartDirectionMatches = m.direction === direction;
  const raw = Number(m.preMoveScore ?? Math.max(m.accumulationScore || 0, m.distributionScore || 0));
  let score = smartDirectionMatches ? raw * 0.65 : raw * 0.25;
  const relativeVolume = Number(m.relativeVolume);
  if (Number.isFinite(relativeVolume)) score += Math.max(0, Math.min(10, (relativeVolume - 0.8) * 12));
  if (Number(m.rangeContraction) > 0 && Number(m.rangeContraction) < 0.85) score += 8;
  if (Number.isFinite(Number(m.distanceToBreakout)) && direction === "BULLISH" &&
      Number(m.distanceToBreakout) >= 0 && Number(m.distanceToBreakout) <= 2.5) score += 8;
  if (Number.isFinite(Number(m.distanceToBreakdown)) && direction === "BEARISH" &&
      Number(m.distanceToBreakdown) >= 0 && Number(m.distanceToBreakdown) <= 2.5) score += 8;
  if (m.earlyEntryStatus === "ALREADY_MOVED") score -= 25;
  if (m.dataStatus !== "VALID") score = Math.min(score, 35);
  return Math.max(0, Math.min(100, Math.round(score)));
}

function entryReadinessScore(row) {
  const direction = row?.directionalAnalysis?.direction;
  if (!["BULLISH", "BEARISH"].includes(direction)) return 0;
  const five = frameFor(row, "fiveMinute");
  const fifteen = frameFor(row, "fifteenMinute");
  const oneHour = frameFor(row, "oneHour");
  let score = 15;
  if (directionAligned(direction, oneHour)) score += 12;
  if (directionAligned(direction, fifteen)) score += 12;
  if (directionAligned(direction, five)) score += 15;
  const trigger = direction === "BULLISH" ? "BULLISH_BOS" : "BEARISH_BOS";
  if ([five, fifteen].some(f => f?.structure?.structureBreak === trigger)) score += 18;
  const fast = five?.indicators || {};
  const macdAligned = direction === "BULLISH"
    ? Number(fast.macd) > Number(fast.macdSignal)
    : Number(fast.macd) < Number(fast.macdSignal);
  if (Number.isFinite(Number(fast.macd)) && Number.isFinite(Number(fast.macdSignal)) && macdAligned) score += 8;
  const volume = Number(fast.latestVolume), average = Number(fast.averageVolume);
  if (volume > 0 && average > 0 && volume >= average * 1.2) score += 8;
  if (row?.underlyingLevels?.valid === true) score += 8;
  if (row?.optionPremiumSetup?.valid === true && row?.optionQuoteFresh === true && row?.optionCandlesFresh === true) score += 8;

  const rsi = Number(fast.rsi ?? fifteen?.indicators?.rsi);
  if (Number.isFinite(rsi) && (direction === "BULLISH" ? rsi >= 75 : rsi <= 25)) score -= 18;
  const smart = row?.smartMoney || {};
  if (smart.earlyEntryStatus === "ALREADY_MOVED") score -= 15;
  if (row?.marketDataFresh === false) score = Math.min(score, 45);
  return Math.max(0, Math.min(100, Math.round(score)));
}

function candidateScore(row) {
  const direction = row?.directionalAnalysis?.direction;
  const edge = Math.max(0, Math.min(100, directionalEdge(row)));
  const oi = row?.oi || {};
  const oiMood = String(oi.mood || oi.sentiment || "").toUpperCase();
  const oiConflict = direction === "BULLISH"
    ? /BEARISH|SHORT_BUILDUP|LONG_UNWINDING/.test(oiMood)
    : direction === "BEARISH" && /BULLISH|LONG_BUILDUP|SHORT_COVERING/.test(oiMood);
  let score = entryReadinessScore(row) * 0.65 + edge * 0.2 + calculatePreMoveScore(row) * 0.15;
  if (oiConflict) score -= 12;
  if (oiMood === "UNKNOWN" || !oiMood) score -= 3;
  if (row?.marketDataFresh === false) score = Math.min(score, 45);
  return Math.max(0, Math.min(100, Math.round(score)));
}

function validatedUnderlyingStructure(row) {
  const s=row?.underlyingLevels||{};
  const direction=row?.directionalAnalysis?.direction;
  const entry=Number(s.entry),stop=Number(s.stopLoss),target=Number(s.target);
  const validNumbers=[entry,stop,target].every(v=>Number.isFinite(v)&&v>0);
  if(!validNumbers||s.valid!==true||!["BULLISH","BEARISH"].includes(direction))return false;
  const risk=direction==="BULLISH"?entry-stop:stop-entry;
  const reward=direction==="BULLISH"?target-entry:entry-target;
  if(!(risk>0&&reward>0))return false;
  const calculatedRR=reward/risk;
  const reportedRR=Number(s.riskReward);
  return Number.isFinite(reportedRR)&&calculatedRR>=1.5&&reportedRR>=1.5&&
    Math.abs(reportedRR-calculatedRR)<=Math.max(0.02,calculatedRR*0.02);
}

function rankCandidates(rows) {
  const candidates=(Array.isArray(rows)?rows:[]).filter(r=>
    ["BULLISH","BEARISH"].includes(r.directionalAnalysis?.direction) &&
    r.directionalAnalysis?.dataStatus==="VALID" &&
    ["TRADE","WATCH","AVOID"].includes(r.decision)
  );
  const sorted=candidates.map(r=>{
    const preMoveScore=calculatePreMoveScore(r);
    const entryConfidence= candidateScore(r);
    return {...r,confidence:directionalConfidence(r),trendConfidence:directionalConfidence(r),
      preMoveScore,earlyMoveProbability:preMoveScore,entryConfidence,rankingScore:entryConfidence};
  }).sort((a,b)=>b.rankingScore-a.rankingScore||
    b.preMoveScore-a.preMoveScore||
    (Number(b.optionPremiumSetup?.riskReward)||0)-(Number(a.optionPremiumSetup?.riskReward)||0));
  const selected=sorted.slice(0,LIMITS.SCANNER_ROWS);
  const nifty=sorted.find(r=>(r.isNiftyIndex===true||String(r.symbol).toUpperCase()==="NIFTY")&&validatedUnderlyingStructure(r));
  if(nifty&&!selected.some(r=>r.symbol===nifty.symbol)){
    if(selected.length>=LIMITS.SCANNER_ROWS)selected[selected.length-1]=nifty;
    else selected.push(nifty);
  }
  return selected.map((r,i)=>({...r,scannerRank:i+1}));
}

function dashboardRows(rows) {
  // TRADE rows must be fully execution-ready. WATCH rows are diagnostic,
  // structurally valid setups and may appear while entry confirmation/data
  // freshness is pending. AVOID and structurally invalid rows never qualify.
  const sorted=(Array.isArray(rows)?rows:[]).filter(r=>{
    if(!validatedUnderlyingStructure(r))return false;
    if(r.decision==="WATCH")return true;
    // riskValidation is the canonical result of the complete execution
    // gate (freshness, option data/liquidity, MTF alignment, OI and entry
    // quality). Do not re-check its component flags here: some callers and
    // persisted rows carry the validated result without duplicating every
    // intermediate field.
    return r.decision==="TRADE"&&r.riskValidation?.passed===true;
  }).sort((a,b)=>(Number(b.entryConfidence??b.confidence)||0)-(Number(a.entryConfidence??a.confidence)||0));
  return sorted.slice(0,LIMITS.DASHBOARD_ROWS);
}
module.exports={candidateScore,directionalConfidence,rankCandidates,dashboardRows,validatedUnderlyingStructure,directionalEdge,calculatePreMoveScore,entryReadinessScore};

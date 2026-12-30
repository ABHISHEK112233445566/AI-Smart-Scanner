"use strict";

const assert=require("node:assert/strict");
const {validateQuote,validCandle}=require("./normalize");
const {quoteForInstrument}=require("./marketData");
const {buildFnoUniverse,buildUniverse,parseCsvSymbols,findNiftyIndex}=require("./universe");
const {combineTimeframes,deriveUnderlyingLevels,calculateTechnicalEvidence}=require("./analysis");
const {optionPremiumLevels,selectContract}=require("./options");
const {validateCandidate,buildDailyRiskState,validateEntryPermission}=require("./risk");
const {rankCandidates,dashboardRows,candidateScore,directionalConfidence,calculatePreMoveScore,entryReadinessScore}=require("./ranking");
const {calculateSectorMomentum,quoteTimestampFresh}=require("./runner");
const {calculateTimeAdjustedVolume}=require("./volume");
const {DASHBOARD_HEADERS,LIMITS}=require("./schema");
const {isCompanyNewsRelevant,classifyOptionBuildup,optionBuildupDirection}=require("./context");
const {splitDateRange}=require("../brokers/upstox");



const historyRanges=splitDateRange("2026-11-01","2026-12-28",28);
assert.equal(historyRanges.length,3,"57-day five-minute history must split into three safe requests");
assert.equal(historyRanges[0].fromDate,"2026-11-01");
assert.equal(historyRanges.at(-1).toDate,"2026-12-28");
for(let i=0;i<historyRanges.length;i++){
  const range=historyRanges[i];
  const days=(Date.parse(range.toDate+"T00:00:00Z")-Date.parse(range.fromDate+"T00:00:00Z"))/86400000+1;
  assert.ok(days<=28,"each Upstox five-minute history request must stay within 28 calendar days");
  if(i>0){
    const previous=historyRanges[i-1];
    assert.equal(Date.parse(range.fromDate+"T00:00:00Z"),Date.parse(previous.toDate+"T00:00:00Z")+86400000,"history chunks must be contiguous and non-overlapping");
  }
}

const quoteNow=Date.parse("2026-12-30T11:25:47.284Z");
assert.equal(quoteTimestampFresh(quoteNow-60000,quoteNow),true,"recent past quote timestamps are fresh");
assert.equal(quoteTimestampFresh(quoteNow+60000,quoteNow),false,"future-dated quotes must never be treated as fresh");
assert.equal(quoteTimestampFresh(quoteNow-121000,quoteNow),false,"quotes older than the freshness limit are stale");
assert.equal(quoteTimestampFresh(null,quoteNow),false,"missing quote timestamps are stale");

const volumeNow=new Date("2026-12-25T04:00:00.000Z"); // 09:30 IST
const historicalVolume=[];
let sessionsAdded=0;
for(let offset=1;sessionsAdded<20;offset++){
  const d=new Date(Date.UTC(2026,11,25-offset,3,45));
  if([0,6].includes(d.getUTCDay()))continue;
  sessionsAdded++;
  for(let bar=0;bar<3;bar++) historicalVolume.push({time:new Date(d.getTime()+bar*5*60000).toISOString(),volume:1000});
}
const sufficientVolume=calculateTimeAdjustedVolume(historicalVolume,3000,volumeNow);
assert.equal(sufficientVolume.status,"VALID");
assert.equal(sufficientVolume.eligible,true);
assert.equal(sufficientVolume.ratio,1);
const insufficientVolume=calculateTimeAdjustedVolume(historicalVolume,2400,volumeNow);
assert.equal(insufficientVolume.eligible,false);
assert.equal(insufficientVolume.reason,"TIME_ADJUSTED_VOLUME_BELOW_100_PERCENT");
const missingVolume=calculateTimeAdjustedVolume(historicalVolume,0,volumeNow);
assert.equal(missingVolume.status,"INSUFFICIENT_DATA");

assert.deepEqual(quoteForInstrument({data:{"NSE_EQ|ABC":{last_price:101},"NSE_EQ|XYZ":{last_price:202}}},"NSE_EQ|ABC"),{last_price:101},"batch quote lookup must match the requested instrument key");
assert.equal(quoteForInstrument({data:{"NSE_EQ|XYZ":{last_price:202}}},"NSE_EQ|ABC"),null,"missing requested instrument must not borrow another instrument's quote");
assert.equal(quoteForInstrument({data:{"NSE_EQ%7CABC":{last_price:101}}},"NSE_EQ|ABC").last_price,101,"encoded instrument keys must match safely");

const quote=validateQuote({ltp:2668.3,net_change:85.4});
assert.ok(Math.abs(quote.previousClose-2582.9)<1e-9);
assert.ok(Math.abs(quote.netChange-85.4)<1e-9);
assert.equal(validateQuote({ltp:197,close:197}).previousClose,null);
assert.equal(validateQuote({ltp:197,previousClose:195}).netChange,2);
assert.equal(quote.valid,true);
assert.equal(validateQuote({ltp:0}).valid,false);
assert.equal(validCandle({time:"2026-11-10",open:10,high:12,low:9,close:11,volume:100}),true);
assert.equal(validCandle({time:"2026-11-10",open:10,high:8,low:9,close:11,volume:100}),false);

const instruments=[
 {segment:"NSE_EQ",trading_symbol:"ABC",instrument_key:"NSE_EQ|abc"},
 {segment:"NSE_FO",instrument_type:"OPTSTK",underlying_key:"NSE_EQ|abc",underlying_symbol:"ABC",instrument_key:"NSE_FO|abcCE"}
];
const fno=buildFnoUniverse(instruments);
assert.equal(fno.length,1);
assert.equal(fno[0].symbol,"ABC");
const niftyIndex=findNiftyIndex([{segment:"NSE_INDEX",trading_symbol:"Nifty 50",instrument_key:"NSE_INDEX|Nifty 50"},{segment:"NSE_INDEX",trading_symbol:"Nifty Bank",instrument_key:"NSE_INDEX|Nifty Bank"}]);
assert.equal(niftyIndex.symbol,"NIFTY");
const universe=buildUniverse({symbols:["ABC","XYZ"]},fno,niftyIndex);
assert.equal(universe.nifty500.length,2);
assert.equal(universe.fnoStocks.length,1);
assert.equal(universe.combined.length,3);
assert.equal(universe.combined.find(x=>x.symbol==="NIFTY").isNiftyIndex,true);

const sectorMomentum=calculateSectorMomentum([
 {symbol:"AUTO_A",sector:"Automobile",quote:{valid:true,changePercent:2.5}},
 {symbol:"AUTO_B",sector:"Automobile",quote:{valid:true,changePercent:1.5}},
 {symbol:"AUTO_C",sector:"Automobile",quote:{valid:true,changePercent:1.0}},
 {symbol:"BANK_A",sector:"Banking",quote:{valid:true,changePercent:-0.5}},
 {symbol:"BANK_B",sector:"Banking",quote:{valid:true,changePercent:-1.0}}
]);
assert.equal(sectorMomentum.groups[0].sector,"Automobile");
assert.ok(sectorMomentum.bySector.get("Automobile").score>sectorMomentum.bySector.get("Banking").score);

const tf=combineTimeframes({daily:{direction:"BULLISH"},fourHour:{direction:"BULLISH"},oneHour:{direction:"BULLISH"},fifteenMinute:{direction:"UNKNOWN"},fiveMinute:{direction:"BEARISH"}});
assert.equal(tf.direction,"BULLISH");
assert.equal(tf.bullishTimeframes,3);
const conflict=validateCandidate({dataStatus:"VALID",quote:{previousClose:10},volumeConfirmation:{status:"VALID",eligible:true},optionLiquidityConfirmed:true,marketDataFresh:true,tradeWindowOpen:true,directionalAnalysis:{direction:"BULLISH",indicators:{latestVolume:100,averageVolume:100},rows:[]},underlyingLevels:{valid:true,riskReward:2},optionStatus:"VALID",timeframeAnalysis:{direction:"BULLISH",bullishTimeframes:4,bearishTimeframes:1,rows:[{patternStatus:"CONFIRMED",patternDirection:"BEARISH"},{patternStatus:"CONFIRMED",patternDirection:"BEARISH"}]},optionQuoteFresh:true,optionCandlesFresh:true,oi:{dataStatus:"VALID"},news:{status:"NO_MAJOR_NEWS"}});
assert.ok(conflict.reasons.includes("CONFIRMED_PATTERN_CONFLICT_ACROSS_TIMEFRAMES"));
const volumeBlocked=validateCandidate({dataStatus:"VALID",quote:{previousClose:10},volumeConfirmation:{status:"VALID",eligible:false,reason:"TIME_ADJUSTED_VOLUME_BELOW_100_PERCENT"},optionLiquidityConfirmed:true,marketDataFresh:true,tradeWindowOpen:true,directionalAnalysis:{direction:"BULLISH"},underlyingLevels:{valid:true,riskReward:2},optionStatus:"VALID",timeframeAnalysis:{direction:"BULLISH",bullishTimeframes:4,bearishTimeframes:1},optionQuoteFresh:true,optionCandlesFresh:true,oi:{dataStatus:"VALID"},news:{status:"NO_MAJOR_NEWS"}});
assert.ok(volumeBlocked.reasons.includes("UNDERLYING_VOLUME_BELOW_100_PERCENT"));
const liquidityBlocked=validateCandidate({dataStatus:"VALID",quote:{previousClose:10},volumeConfirmation:{status:"VALID",eligible:true},optionLiquidityConfirmed:false,marketDataFresh:true,tradeWindowOpen:true,directionalAnalysis:{direction:"BULLISH"},underlyingLevels:{valid:true,riskReward:2},optionStatus:"WATCH",optionReason:"OPTION_LIQUIDITY_BELOW_MINIMUM",timeframeAnalysis:{direction:"BULLISH",bullishTimeframes:4,bearishTimeframes:1},optionQuoteFresh:true,optionCandlesFresh:true,oi:{dataStatus:"VALID"},news:{status:"NO_MAJOR_NEWS"}});
assert.ok(liquidityBlocked.reasons.includes("OPTION_LIQUIDITY_BELOW_MINIMUM"));
const levels=deriveUnderlyingLevels({direction:"BULLISH",structure:{latestClose:100,nearestSupport:95,nearestResistance:115,support20:90,resistance20:120}});
assert.equal(levels.valid,true);
assert.equal(levels.stopLoss,95);
assert.equal(levels.target,115);
assert.equal(levels.riskReward,3);
// Poor reward-to-risk must retain real levels for WATCH diagnostics, never
// be marked valid or repaired by artificially moving target/stop.
const breakoutLevels=deriveUnderlyingLevels({direction:"BULLISH",structure:{latestClose:120,support20:95,resistance20:115,support:90,resistance:130}},120);
assert.equal(breakoutLevels.valid,false);
assert.equal(breakoutLevels.stopLoss,95);
assert.equal(breakoutLevels.target,130);
assert.equal(breakoutLevels.riskReward,0.4);
assert.equal(breakoutLevels.reason,"STRUCTURAL_REWARD_BELOW_1_5_RR");
const breakdownLevels=deriveUnderlyingLevels({direction:"BEARISH",structure:{latestClose:80,support20:85,resistance20:105,support:70,resistance:110}},80);
assert.equal(breakdownLevels.valid,false);
assert.equal(breakdownLevels.stopLoss,105);
assert.equal(breakdownLevels.target,70);
assert.equal(breakdownLevels.riskReward,0.4);
const fartherTargetLevels=deriveUnderlyingLevels({direction:"BULLISH",structure:{latestClose:100,nearestSupport:98,nearestResistance:101,support20:90,resistance20:106,support:85,resistance:110}});
assert.equal(fartherTargetLevels.valid,true,"select a farther real resistance when the nearest one cannot meet minimum RR");
assert.equal(fartherTargetLevels.stopLoss,98);
assert.equal(fartherTargetLevels.target,106);
assert.equal(fartherTargetLevels.riskReward,3);
const nearestPivotLevels=deriveUnderlyingLevels({direction:"BULLISH",structure:{latestClose:100,nearestSupport:98,nearestResistance:106,support20:90,resistance20:120}});
assert.equal(nearestPivotLevels.valid,true);
assert.equal(nearestPivotLevels.stopLoss,98);
assert.equal(nearestPivotLevels.target,106);
assert.equal(nearestPivotLevels.riskReward,3);
const multiTimeframeLevels=deriveUnderlyingLevels({
  direction:"BULLISH",
  structure:{latestClose:100,nearestSupport:80,nearestResistance:104,support20:70,resistance20:120},
  timeframeAnalysis:{rows:[
    {timeframe:"oneHour",dataStatus:"VALID",structure:{nearestSupport:98,nearestResistance:102,support20:97,resistance20:110,levels:{r1:108,r2:112}}},
    {timeframe:"fifteenMinute",dataStatus:"VALID",structure:{nearestSupport:99,nearestResistance:103,support20:96,resistance20:106,levels:{r1:105,r2:107}}}
  ]}
},100);
assert.equal(multiTimeframeLevels.valid,true);
assert.equal(multiTimeframeLevels.stopLoss,99);
assert.equal(multiTimeframeLevels.target,102);
assert.equal(multiTimeframeLevels.riskReward,2);
assert.equal(multiTimeframeLevels.levelSource,"INTRADAY_INVALIDATION_WITH_MULTITIMEFRAME_TARGET");

const contracts=[
 {instrument_type:"CE",strike_price:100,expiry:"2026-12-31",instrument_key:"CE100"},
 {instrument_type:"PE",strike_price:100,expiry:"2026-12-31",instrument_key:"PE100"}
];
assert.equal(selectContract(contracts,"BULLISH",101,new Date("2026-11-10")).side,"CE");
assert.equal(selectContract(contracts,"BEARISH",101,new Date("2026-11-10")).side,"PE");
const candles=Array.from({length:35},(_,i)=>({open:9+i*.1,high:10+i*.1,low:8+i*.1,close:9.5+i*.1,volume:1000,time:new Date(2026,0,i+1).toISOString()}));
assert.equal(optionPremiumLevels(candles).candlesUsed,35);
const tightCandles=Array.from({length:35},(_,i)=>({open:4.86,high:4.90,low:4.85,close:4.87,volume:1000,time:new Date(2026,0,i+1).toISOString()}));
assert.equal(optionPremiumLevels(tightCandles,4.87).reason,"OPTION_STOP_DISTANCE_TOO_TIGHT");

const oiConflict=validateCandidate({dataStatus:"VALID",quote:{previousClose:10},marketDataFresh:true,tradeWindowOpen:true,volumeConfirmation:{status:"VALID",eligible:true},directionalAnalysis:{direction:"BULLISH"},underlyingLevels:{valid:true,riskReward:2},optionStatus:"VALID",optionLiquidityConfirmed:true,timeframeAnalysis:{direction:"BULLISH",bullishTimeframes:4,bearishTimeframes:0},optionQuoteFresh:true,optionCandlesFresh:true,oi:{dataStatus:"VALID",mood:"BEARISH_BUILDUP"},news:{status:"NO_MAJOR_NEWS"}});
assert.ok(oiConflict.reasons.includes("OI_DIRECTION_CONFLICT"),"confirmed opposing OI must block a candidate");
const alignedOi=validateCandidate({dataStatus:"VALID",quote:{previousClose:10},marketDataFresh:true,tradeWindowOpen:true,volumeConfirmation:{status:"VALID",eligible:true},directionalAnalysis:{direction:"BULLISH"},underlyingLevels:{valid:true,riskReward:2},optionStatus:"VALID",optionLiquidityConfirmed:true,timeframeAnalysis:{direction:"BULLISH",bullishTimeframes:4,bearishTimeframes:0},optionQuoteFresh:true,optionCandlesFresh:true,oi:{dataStatus:"VALID",mood:"BULLISH_BUILDUP"},news:{status:"NO_MAJOR_NEWS"}});
assert.ok(!alignedOi.reasons.includes("OI_DIRECTION_CONFLICT"),"aligned OI must not be blocked");
const risk=buildDailyRiskState({date:"2026-11-10",tradeCount:1,realizedPnl:-100});
assert.equal(validateEntryPermission(risk).allowed,false);
assert.equal(validateCandidate({dataStatus:"VALID",quote:{previousClose:10},marketDataFresh:false,directionalAnalysis:{direction:"BULLISH"},underlyingLevels:{valid:true,riskReward:2},optionStatus:"VALID",oi:{dataStatus:"VALID"},news:{status:"NO_MAJOR_NEWS"}}).passed,false);

const candidate={underlyingLevels:{valid:true,entry:100,stopLoss:98,target:104,riskReward:2},directionalAnalysis:{direction:"BULLISH",dataStatus:"VALID",bullScore:90,bearScore:0},timeframeAnalysis:{bullishTimeframes:4,bearishTimeframes:1},quote:{volume:100000},optionContract:{valid:true},optionPremiumSetup:{valid:true,riskReward:2},optionQuote:{ltp:10},riskValidation:{passed:false},decision:"WATCH"};
assert.equal(rankCandidates([candidate]).length,1);
assert.ok(directionalConfidence(candidate)>0,"directional confidence must be calculated independently of quote freshness");
const staleCandidate={...candidate,marketDataFresh:false,confidence:88};
const staleRanked=rankCandidates([staleCandidate])[0];
assert.equal(staleRanked.confidence,directionalConfidence(staleCandidate),"stale quotes must not overwrite analytical confidence");
assert.ok(staleRanked.entryConfidence<=45,"stale quotes must cap entry confidence, not directional confidence");


const conflictingCandidate={...candidate,symbol:"CONFLICT",directionalAnalysis:{direction:"BULLISH",dataStatus:"VALID",bullScore:100,bearScore:0},timeframeAnalysis:{direction:"NEUTRAL",bullishTimeframes:2,bearishTimeframes:3,rows:[
 {timeframe:"daily",dataStatus:"VALID",direction:"BULLISH",bullScore:100,bearScore:0},
 {timeframe:"fourHour",dataStatus:"VALID",direction:"BULLISH",bullScore:70,bearScore:30},
 {timeframe:"oneHour",dataStatus:"VALID",direction:"BEARISH",bullScore:30,bearScore:70},
 {timeframe:"fifteenMinute",dataStatus:"VALID",direction:"BEARISH",bullScore:20,bearScore:80},
 {timeframe:"fiveMinute",dataStatus:"VALID",direction:"BEARISH",bullScore:10,bearScore:90}
]},oi:{mood:"BEARISH_BUILDUP"}};
assert.ok(candidateScore(conflictingCandidate)<candidateScore(candidate),"conflicting timeframes and bearish OI must reduce confidence");
assert.ok(candidateScore(conflictingCandidate)<50,"strong conflicts must not retain a high confidence score");
assert.equal(rankCandidates([{...candidate,optionPremiumSetup:{valid:false},symbol:"NO_PREMIUM"}]).length,1);
assert.equal(rankCandidates([{...candidate,optionContract:{valid:false},symbol:"NO_CONTRACT"}]).length,1);
const filler=Array.from({length:22},(_,i)=>({...candidate,symbol:"STOCK"+i,confidence:100-i,isNiftyIndex:false}));
const niftyCandidate={...candidate,symbol:"NIFTY",isNiftyIndex:true,confidence:1};
const forcedRank=rankCandidates([...filler,niftyCandidate]);
assert.equal(forcedRank.length,20);
assert.ok(forcedRank.some(x=>x.symbol==="NIFTY"));
const forcedDashboard=dashboardRows(forcedRank);
assert.equal(forcedDashboard.length,5,"Dashboard should fill its five-row limit with structurally valid WATCH candidates");
assert.equal(forcedDashboard[0].decision,"WATCH","Dashboard must preserve WATCH status");
const tradeReady={...candidate,decision:"TRADE",riskValidation:{passed:true},symbol:"TRADE_READY"};
assert.equal(dashboardRows([tradeReady]).length,1,"fully validated TRADE candidates belong on Dashboard");
assert.equal(dashboardRows([{...tradeReady,riskValidation:{passed:false}}]).length,0,"failed risk validation must block TRADE rows");
assert.equal(dashboardRows([{...candidate,decision:"WATCH",underlyingLevels:{...candidate.underlyingLevels,valid:false}}]).length,0,"structurally invalid WATCH rows must not enter Dashboard");
const badStructure={...candidate,symbol:"BAD_RR",underlyingLevels:{valid:false,entry:3937.7,stopLoss:3756.1,target:3954.2,riskReward:0.09},confidence:100};
assert.equal(rankCandidates([badStructure]).length,1,"invalid directional candidates remain visible in SCANNER");
assert.equal(dashboardRows([badStructure]).length,0,"invalid RR candidates must never enter Dashboard");
assert.equal(dashboardRows([{...candidate,underlyingLevels:{...candidate.underlyingLevels,riskReward:0.09}}]).length,0);
assert.equal(classifyOptionBuildup("CE",12,5),"LONG_BUILDUP");
assert.equal(classifyOptionBuildup("CE",12,-5),"SHORT_BUILDUP");
assert.equal(classifyOptionBuildup("PE",-12,-5),"LONG_UNWINDING");
assert.equal(classifyOptionBuildup("PE",-12,5),"SHORT_COVERING");
assert.equal(optionBuildupDirection("CE","LONG_BUILDUP"),"BULLISH");
assert.equal(optionBuildupDirection("CE","SHORT_BUILDUP"),"BEARISH");
assert.equal(optionBuildupDirection("PE","SHORT_BUILDUP"),"BULLISH");
assert.equal(optionBuildupDirection("PE","LONG_BUILDUP"),"BEARISH");
assert.equal(isCompanyNewsRelevant("Paytm Shares Jump 7% to Multi-Year High of ₹1,903 on UPI Fee Hopes - JournalArta","BSE"),false);
assert.equal(isCompanyNewsRelevant("Dr. Reddy's Laboratories receives regulatory approval","DRREDDY"),true);
assert.equal(isCompanyNewsRelevant("Radico Khaitan posts quarterly results","RADICO"),true);
assert.equal(isCompanyNewsRelevant("Nifty rises as Paytm shares rally","NYKAA"),false);

const earlyPositioned={...candidate,symbol:"EARLY",marketDataFresh:true,smartMoney:{dataStatus:"VALID",direction:"BULLISH",preMoveScore:78,accumulationScore:78,distributionScore:10,relativeVolume:1.6,rangeContraction:0.7,distanceToBreakout:1.2,earlyEntryStatus:"EARLY"},timeframeAnalysis:{direction:"BULLISH",bullishTimeframes:4,bearishTimeframes:1,rows:[
 {timeframe:"oneHour",dataStatus:"VALID",direction:"BULLISH",bullScore:85,bearScore:15,indicators:{rsi:62}},
 {timeframe:"fifteenMinute",dataStatus:"VALID",direction:"BULLISH",bullScore:80,bearScore:20,indicators:{rsi:61}},
 {timeframe:"fiveMinute",dataStatus:"VALID",direction:"NEUTRAL",bullScore:55,bearScore:45,indicators:{rsi:56,macd:1,macdSignal:0,latestVolume:1500,averageVolume:1000}}
]}};
assert.ok(calculatePreMoveScore(earlyPositioned)>=60,"pre-breakout positioning should receive a high pre-move score");
assert.ok(entryReadinessScore(earlyPositioned)<80,"a weak 5m trigger must keep entry readiness below full confirmation");
const rankedEarly=rankCandidates([earlyPositioned])[0];
assert.equal(rankedEarly.trendConfidence,rankedEarly.confidence);
assert.equal(rankedEarly.preMoveScore,rankedEarly.earlyMoveProbability);
assert.ok(rankedEarly.entryConfidence<rankedEarly.trendConfidence,"trend strength and entry readiness must remain separate");
const alreadyMoved={...earlyPositioned,smartMoney:{...earlyPositioned.smartMoney,earlyEntryStatus:"ALREADY_MOVED"}};
assert.ok(calculatePreMoveScore(alreadyMoved)<calculatePreMoveScore(earlyPositioned),"late extended moves must lose pre-move score");

assert.equal(LIMITS.SCANNER_ROWS,20);
assert.deepEqual(DASHBOARD_HEADERS,["stock","stockPrice","optionType","strike","stockEntryPrice","stockStopLossPrice","stockTargetPrice","riskReward","confidence","oiMood","volume","decision","rejectionReasons"]);
console.log("NEW SCANNER CORE TESTS PASSED");

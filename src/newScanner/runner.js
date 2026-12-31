"use strict";

const {setBroker,getActiveBroker,loadInstruments}=require("../brokers");
const {fetchNifty500,buildFnoUniverse,buildUniverse,buildFnoMovers,findNiftyIndex}=require("./universe");
const {mapLimit,fetchSnapshots,fetchCandles}=require("./marketData");
const {calculateTechnicalEvidence,combineTimeframes,deriveUnderlyingLevels}=require("./analysis");
const {fetchNews,fetchUnderlyingOI}=require("./context");
const {analyzeOption}=require("./options");
const {validateCandidate}=require("./risk");
const {rankCandidates,dashboardRows,directionalConfidence,entryReadinessScore}=require("./ranking");
const {publishResults,postStatus}=require("./reporting");
const {LIMITS}=require("./schema");
const {calculateTimeAdjustedVolume}=require("./volume");
const {analyzeSmartMoney,buildRelativeStrength,applyFuturesOI,smartMoneyRow,fetchFuturesOI}=require("./smartMoney");

function marketIsOpen(now=new Date()) {
  const p=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",weekday:"short",hour:"2-digit",minute:"2-digit",hour12:false}).formatToParts(now).reduce((o,x)=>(o[x.type]=x.value,o),{});
  const minute=Number(p.hour)*60+Number(p.minute);
  return ["Mon","Tue","Wed","Thu","Fri"].includes(p.weekday)&&minute>=555&&minute<930;
}
function tradeWindowOpen(now=new Date()) {
  const p=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",weekday:"short",hour:"2-digit",minute:"2-digit",hour12:false}).formatToParts(now).reduce((o,x)=>(o[x.type]=x.value,o),{});
  const minute=Number(p.hour)*60+Number(p.minute);
  return ["Mon","Tue","Wed","Thu","Fri"].includes(p.weekday)&&minute>=600&&minute<885;
}
function currentIstDate(now=new Date()) {
  return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(now);
}

function calculateSectorMomentum(rows) {
  const groups=new Map();
  for(const row of Array.isArray(rows)?rows:[]) {
    const sector=String(row.sector||"UNKNOWN").trim()||"UNKNOWN";
    if(sector==="UNKNOWN"||!row.quote?.valid||!Number.isFinite(Number(row.quote.changePercent)))continue;
    if(!groups.has(sector))groups.set(sector,{sector,count:0,advancers:0,decliners:0,returns:[]});
    const group=groups.get(sector),change=Number(row.quote.changePercent);
    group.count++;group.returns.push(change);
    if(change>0)group.advancers++;else if(change<0)group.decliners++;
  }
  const values=[...groups.values()].map(group=>{
    const averageChange=group.returns.reduce((sum,x)=>sum+x,0)/group.returns.length;
    const breadth=group.count?(group.advancers-group.decliners)/group.count:0;
    return {...group,averageChange,breadth,score:Math.max(0,Math.min(100,50+averageChange*8+breadth*25))};
  }).sort((a,b)=>b.score-a.score);
  const ranked=new Map(values.map((group,index)=>[group.sector,{...group,rank:index+1}]));
  return {groups:values,bySector:ranked};
}
async function runNewScanner({brokerName=process.env.BROKER||"UPSTOX",writeSheets=true}={}) {
  const started=Date.now(),errors=[];
  const status={status:"RUNNING",lastScanTime:new Date().toISOString(),errors:[]};
  await setBroker(brokerName);
  const broker=getActiveBroker();
  if(!broker)throw new Error("NEW_SCANNER_BROKER_NOT_CONFIGURED");

  // Stage 1: build the two independent source universes and fetch live quotes.
  const [nifty500,instruments]=await Promise.all([fetchNifty500(),loadInstruments()]);
  const fnoStocks=buildFnoUniverse(instruments);
  const niftyIndex=findNiftyIndex(instruments);
  const universe=buildUniverse(nifty500,fnoStocks,niftyIndex);
  const quoteResults=await fetchSnapshots(universe.combined,broker,instruments,{batchSize:LIMITS.QUOTE_BATCH_SIZE});
  const successfulQuotes=quoteResults.filter(r=>r.quote?.valid);
  const failedQuotes=quoteResults.filter(r=>!r.quote?.valid);
  console.log("NEW SCANNER QUOTE STAGE "+JSON.stringify({
    universeRows:universe.combined.length,masterRows:instruments.length,
    instrumentKeysFound:quoteResults.filter(r=>r.instrumentKey).length,
    successfulQuotes:successfulQuotes.length,failedQuotes:failedQuotes.length,
    failureReasons:[...new Set(failedQuotes.map(r=>r.dataReason||r.error||"UNKNOWN"))].slice(0,20)
  }));
  const fnoMovers=buildFnoMovers(successfulQuotes,Number(process.env.NEW_SCANNER_FNO_MOVERS_LIMIT||100),Number(process.env.NEW_SCANNER_MIN_MOVER_VOLUME||0));
  const analysisMap=new Map();
  for(const row of successfulQuotes.filter(r=>r.inNifty500||r.isNiftyIndex||r.fnoEligible))analysisMap.set(row.symbol,row);
  for(const row of fnoMovers)analysisMap.set(row.symbol,row);
  const snapshots=[...analysisMap.values()];

  // Stage 2: all NIFTY 500 + selected F&O movers receive daily technical analysis.
  const dailyRows=await mapLimit(snapshots,8,async stock=>{
    const data=await fetchCandles(stock,broker,[{key:"daily",interval:"ONE_DAY"}]);
    const daily=data.candles?.daily;
    const analysis=daily?.status==="VALID"?calculateTechnicalEvidence(daily.candles,{currentPrice:stock.quote?.ltp,currentVolume:stock.quote?.volume}):{direction:"UNKNOWN",dataStatus:daily?.status||"MISSING"};
    return {...data,directionalAnalysis:analysis,timeframeAnalysis:{direction:"NOT_ANALYSED",unknownTimeframes:4},scanTimestamp:new Date().toISOString()};
  });

  // Stage 3: rank F&O candidates using stock direction plus sector breadth/return.
  // Broad rallies (for example, Auto) can therefore reach deeper analysis.
  const sectorMomentum=calculateSectorMomentum(dailyRows);
  for(const row of dailyRows){
    const sector=sectorMomentum.bySector.get(row.sector);
    row.sectorMomentum=sector?{rank:sector.rank,score:sector.score,averageChange:sector.averageChange,breadth:sector.breadth,count:sector.count}:null;
    row.sectorStrengthScore=sector?.score??50;
  }
  const relativeStrength=buildRelativeStrength(dailyRows);
  const smartMoneyBySymbol=new Map();
  const smartMoneyMetrics=await mapLimit(dailyRows,4,async stock=>{
    let metrics=analyzeSmartMoney(stock,relativeStrength);
    if(stock.fnoEligible&&stock.futuresInstrumentKey){const futures=await fetchFuturesOI(stock,broker);metrics=applyFuturesOI(metrics,futures);}
    return smartMoneyRow(stock,metrics,currentIstDate());
  });
  for(const row of smartMoneyMetrics)smartMoneyBySymbol.set(row.symbol,row);
  const moverSymbols=new Set(fnoMovers.map(r=>r.symbol));
  const fnoCandidates=dailyRows.filter(r=>r.fnoEligible&&(r.inNifty500||r.isNiftyIndex||moverSymbols.has(r.symbol))&&
    r.directionalAnalysis?.dataStatus==="VALID"&&["BULLISH","BEARISH"].includes(r.directionalAnalysis.direction));
  const dailyRankScore=row=>Math.max(Number(row.directionalAnalysis?.bullScore)||0,Number(row.directionalAnalysis?.bearScore)||0);
  const earlyRankScore=row=>{const m=smartMoneyBySymbol.get(row.symbol)||{};return Math.max(m.accumulationScore||0,m.distributionScore||0);};
  fnoCandidates.sort((a,b)=>(earlyRankScore(b)*0.45+dailyRankScore(b)*0.4+(b.sectorStrengthScore-50)*0.15)-(earlyRankScore(a)*0.45+dailyRankScore(a)*0.4+(a.sectorStrengthScore-50)*0.15));
  const deepLimit=Math.max(20,Math.min(100,Number(process.env.NEW_SCANNER_DEEP_ANALYSIS_LIMIT||60)));
  const deepCandidates=fnoCandidates.slice(0,deepLimit);
  const deepRows=await mapLimit(deepCandidates,6,async stock=>{
    const deep=await fetchCandles(stock,broker,[
      {key:"fourHour",interval:"FOUR_HOUR"},
      {key:"oneHour",interval:"ONE_HOUR"},
      {key:"fifteenMinute",interval:"FIFTEEN_MINUTE"},
      {key:"fiveMinute",interval:"FIVE_MINUTE"}
    ]);
    const analyses={daily:stock.directionalAnalysis};
    for(const frame of ["fourHour","oneHour","fifteenMinute","fiveMinute"]){
      const item=deep.candles?.[frame];
      analyses[frame]=item?.status==="VALID"?calculateTechnicalEvidence(item.candles,{currentPrice:stock.quote?.ltp}):{direction:"UNKNOWN",dataStatus:item?.status||"MISSING"};
    }
    const timeframeAnalysis=combineTimeframes(analyses);
    const volumeCandles=deep.candles?.fiveMinute?.candles||[];
    const volumeConfirmation=calculateTimeAdjustedVolume(volumeCandles,stock.quote?.volume,new Date());
    const underlyingLevels=deriveUnderlyingLevels({...stock.directionalAnalysis,timeframeAnalysis},stock.quote?.ltp);
    const [news,oiResult]=await Promise.all([fetchNews(stock.symbol),fetchUnderlyingOI(stock,broker)]);
    const optionContracts=oiResult.contracts;
    const oi={...oiResult};
    delete oi.contracts;
    const timestamp=stock.quote.timestamp;
    const marketDataFresh=marketIsOpen()&&Number.isFinite(timestamp)&&Date.now()-timestamp>=0&&Date.now()-timestamp<=LIMITS.MAX_QUOTE_AGE_MS;
    const candleFreshness={};
    for(const key of ["daily","fourHour","oneHour","fifteenMinute","fiveMinute"]){
      const candles=key==="daily"?stock.candles?.daily?.candles:deep.candles?.[key]?.candles;
      const candleTime=candles?.at(-1)?.time?new Date(candles.at(-1).time).getTime():NaN;
      const maxAge=key==="daily"?4*86400000:key==="fourHour"?8*3600000:key==="oneHour"?2*3600000:15*60000;
      candleFreshness[key]=Number.isFinite(candleTime)&&Date.now()>=candleTime&&Date.now()-candleTime<=maxAge;
      if(!candleFreshness[key]&&deep.candles?.[key])deep.candles[key]={...deep.candles[key],status:"STALE"};
    }
    const allRequiredCandlesFresh=Object.values(candleFreshness).every(Boolean);
    const base={...stock,candles:{...stock.candles,...deep.candles},candleFreshness,timeframeAnalysis,underlyingLevels,news,oi,volumeConfirmation,marketDataFresh:marketDataFresh&&allRequiredCandlesFresh,tradeWindowOpen:tradeWindowOpen(),scanTimestamp:new Date().toISOString()};
    const option=await analyzeOption(base,broker,optionContracts);
    const enriched={...option,smartMoney:smartMoneyBySymbol.get(stock.symbol)||null};
    const entryConfidence=entryReadinessScore(enriched);
    const optionContractUsable=enriched.optionContract?.valid===true&&Number(enriched.optionQuote?.ltp)>0;
    const optionSetupValid=optionContractUsable&&enriched.optionPremiumSetup?.valid===true&&enriched.optionQuoteFresh===true&&enriched.optionCandlesFresh===true;
    const riskValidation=validateCandidate({...enriched,oi,news});
    if(entryConfidence<65)riskValidation.reasons.push("ENTRY_CONFIDENCE_BELOW_65");
    // Early positioning remains visible as WATCH; execution requires independent
    // intraday trigger, structural RR, fresh option data and entry readiness.
    // A stale/closed-market quote blocks execution, but it is not proof that the
    // underlying setup is invalid. Keep structurally valid candidates as WATCH
    // so Dashboard can show them with their rejection reasons; TRADE still
    // requires every freshness and execution gate to pass.
    const hardReject=["UNDERLYING_QUOTE_NOT_VALID","DIRECTION_NOT_CONFIRMED"];
    const decision=riskValidation.passed&&optionSetupValid&&entryConfidence>=65?"TRADE":
      riskValidation.reasons.some(reason=>hardReject.includes(reason))?"AVOID":"WATCH";
    return {...enriched,riskValidation,decision,confidence:directionalConfidence({...enriched,timeframeAnalysis}),trendConfidence:directionalConfidence({...enriched,timeframeAnalysis}),entryConfidence};
  });

  const deepBySymbol=new Map(deepRows.map(r=>[r.symbol,r]));
  const equityRows=dailyRows.filter(r=>r.inNifty500).map(r=>deepBySymbol.get(r.symbol)||{
    ...r,decision:"WATCH",confidence:directionalConfidence(r),trendConfidence:directionalConfidence(r),entryConfidence:0,
    deepAnalysisStatus:"NOT_SELECTED_FOR_DEEP_ANALYSIS"
  });
  for(const row of equityRows) row.smartMoney=smartMoneyBySymbol.get(row.symbol)||null;
  for(const row of deepRows) row.smartMoney=smartMoneyBySymbol.get(row.symbol)||null;
  const smartMoneyRows=[...smartMoneyBySymbol.values()].sort((a,b)=>Math.max(b.accumulationScore,b.distributionScore)-Math.max(a.accumulationScore,a.distributionScore));
  const ranked=rankCandidates(deepRows);
  const dashboard=dashboardRows(ranked);
  Object.assign(status,{
    status:successfulQuotes.length&&equityRows.length?"SUCCESS":"NO_DATA",universeSize:universe.combined.length,nifty500Size:universe.nifty500.length,
    fnoUniverseSize:universe.fnoStocks.length,fnoMoversSelected:fnoMovers.length,niftyIndexIncluded:Boolean(niftyIndex),
    sectorCount:sectorMomentum.groups.length,topSectors:sectorMomentum.groups.slice(0,5).map(({sector,score,averageChange,breadth,count})=>({sector,score,averageChange,breadth,count})),
    dailyAnalysisCount:dailyRows.length,deepAnalysisCount:deepRows.length,deepAnalysisLimit:deepLimit,
    stocksScanned:snapshots.length,successfulQuotes:successfulQuotes.length,failedQuotes:failedQuotes.length,
    tradeCount:ranked.filter(r=>r.decision==="TRADE").length,
    watchCount:ranked.filter(r=>r.decision==="WATCH").length,
    rejected:deepRows.length-ranked.length,
    optionContractCount:deepRows.filter(r=>r.optionContract?.valid===true).length,
    optionQuoteCount:deepRows.filter(r=>Number(r.optionQuote?.ltp)>0).length,
    optionSetupCount:deepRows.filter(r=>r.optionPremiumSetup?.valid===true).length,
    volumeConfirmedCount:deepRows.filter(r=>r.volumeConfirmation?.eligible===true).length,
    volumeRejectedCount:deepRows.filter(r=>r.volumeConfirmation?.eligible!==true).length,
    optionRejectReasons:Object.entries(deepRows.reduce((m,r)=>{const k=r.optionReason||r.optionPremiumSetup?.reason||"UNKNOWN";m[k]=(m[k]||0)+1;return m;},{})).sort((a,b)=>b[1]-a[1]).slice(0,10),
    errors,elapsedMs:Date.now()-started,
    lastScanTime:new Date().toISOString(),marketOpen:marketIsOpen(),tradeWindowOpen:tradeWindowOpen(),istDate:currentIstDate(),
    errors:successfulQuotes.length&&equityRows.length?errors:[...errors,"NO_VALID_EQUITY_ROWS_FROM_UPSTREAM_QUOTES"]
  });
  const result={scannerRows:ranked,dashboardRows:dashboard,equityRows,smartMoneyRows,status};
  if(writeSheets)result.sheetWrites=await publishResults(result);
  console.log("NEW SCANNER RESULT "+JSON.stringify({
    nifty500:status.nifty500Size,fnoUniverse:status.fnoUniverseSize,fnoMovers:status.fnoMoversSelected,
    dailyAnalysed:status.dailyAnalysisCount,deepAnalysed:status.deepAnalysisCount,
    quotes:status.successfulQuotes,failed:status.failedQuotes,scanner:ranked.length,
    dashboard:dashboard.length,trade:status.tradeCount,watch:status.watchCount,
    optionContracts:status.optionContractCount,optionQuotes:status.optionQuoteCount,optionSetups:status.optionSetupCount,
    optionRejectReasons:status.optionRejectReasons,smartMoneySignals:smartMoneyRows.filter(r=>r.signalEligible).length,earlyBullish:smartMoneyRows.filter(r=>r.direction==="BULLISH").length,earlyBearish:smartMoneyRows.filter(r=>r.direction==="BEARISH").length,elapsedMs:status.elapsedMs
  }));
  return result;
}
if(require.main===module)runNewScanner().catch(async error=>{
  const message=String(error?.stack||error);
  console.error("NEW SCANNER FATAL:",message);
  try {
    await postStatus({
      status:"FAILED",
      lastScanTime:new Date().toISOString(),
      stocksScanned:0,successfulQuotes:0,failedQuotes:0,
      tradeCount:0,watchCount:0,rejected:0,elapsedMs:0,
      errors:[message.slice(0,1200)]
    },process.env.GOOGLE_SHEET_WEBHOOK_URL);
    console.error("NEW SCANNER FAILURE STATUS PUBLISHED");
  } catch(statusError) {
    console.error("NEW SCANNER FAILURE STATUS PUBLISH FAILED:",statusError?.stack||statusError);
  }
  process.exitCode=1;
});
module.exports={runNewScanner,marketIsOpen,tradeWindowOpen,currentIstDate,calculateSectorMomentum};

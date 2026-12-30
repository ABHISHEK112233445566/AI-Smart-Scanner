"use strict";

const { positive } = require("./normalize");

const DAILY_MAX_LOSS_RUPEES=1000;
const MAX_TRADES_PER_DAY=1;
const NO_REENTRY_AFTER_EXIT=true;

function classifyEntryQuality(row={}) {
  const direction=row?.directionalAnalysis?.direction;
  const price=positive(row?.quote?.ltp);
  if(!price||!["BULLISH","BEARISH"].includes(direction)||row?.marketDataFresh!==true)
    return {label:"WAIT_FOR_CONFIRMATION",reason:"FRESH_DIRECTIONAL_QUOTE_REQUIRED",nearestTargetDistance:null};

  const frames=row?.timeframeAnalysis?.rows||[];
  const structures=[{timeframe:"daily",structure:row?.directionalAnalysis?.structure,indicators:row?.directionalAnalysis?.indicators},...frames]
    .filter(x=>x?.structure);
  const targetLevels=[];
  for(const item of structures) {
    const s=item.structure||{}, levels=s.levels||{};
    const keys=direction==="BEARISH"
      ?["nearestSupport","support20","support","s1","s2"]
      :["nearestResistance","resistance20","resistance","r1","r2"];
    for(const key of keys) {
      const value=positive(s[key]??levels[key]);
      if(value!==null&&(direction==="BEARISH"?value<price:value>price)) targetLevels.push(value);
    }
  }
  const nearestTarget=targetLevels.length
    ?(direction==="BEARISH"?Math.max(...targetLevels):Math.min(...targetLevels)):null;
  const atrValues=frames
    .filter(x=>["fiveMinute","fifteenMinute","oneHour"].includes(x.timeframe))
    .map(x=>positive(x.indicators?.atr)).filter(Boolean);
  const atr=atrValues.length?Math.min(...atrValues):positive(row?.directionalAnalysis?.indicators?.atr);
  const targetDistance=nearestTarget===null?null:Math.abs(price-nearestTarget);
  const proximityLimit=Math.max(price*0.002,atr?atr*0.5:0);
  if(targetDistance!==null&&targetDistance<=proximityLimit)
    return {label:"SUPPORT_TOO_CLOSE",reason:"NEAREST_STRUCTURAL_TARGET_WITHIN_HALF_ATR_OR_0_2_PERCENT",nearestTargetDistance:targetDistance,nearestTarget};

  const primary=frames.find(x=>x.timeframe==="oneHour")||frames.find(x=>x.timeframe==="fifteenMinute");
  const rsi=Number(primary?.indicators?.rsi);
  const ema20=positive(primary?.indicators?.ema20);
  const distanceFromEma=ema20===null?null:Math.abs(price-ema20);
  const stretched=direction==="BEARISH"
    ?(Number.isFinite(rsi)&&rsi<=25)||(atr!==null&&ema20!==null&&price<ema20&&ema20-price>atr*1.5)
    :(Number.isFinite(rsi)&&rsi>=75)||(atr!==null&&ema20!==null&&price>ema20&&price-ema20>atr*1.5);
  if(stretched)
    return {label:"EXTENDED_MOVE",reason:"RSI_EXTREME_OR_PRICE_MORE_THAN_1_5_ATR_FROM_EMA20",nearestTargetDistance:targetDistance,nearestTarget};

  const triggerFrames=frames.filter(x=>["fiveMinute","fifteenMinute"].includes(x.timeframe));
  const bos=direction==="BEARISH"?"BEARISH_BOS":"BULLISH_BOS";
  if(row?.underlyingLevels?.valid===true&&triggerFrames.some(x=>x.structure?.structureBreak===bos))
    return {label:"FRESH_BREAKDOWN",reason:"CONFIRMED_INTRADAY_STRUCTURE_BREAK_WITH_VALID_RR",nearestTargetDistance:targetDistance,nearestTarget};

  if(row?.underlyingLevels?.valid===true&&atr!==null&&ema20!==null&&distanceFromEma!==null&&distanceFromEma<=atr*0.5)
    return {label:"PULLBACK_ENTRY",reason:"PRICE_NEAR_INTRADAY_EMA20_WITH_VALID_RR",nearestTargetDistance:targetDistance,nearestTarget};

  return {label:"WAIT_FOR_CONFIRMATION",reason:"NO_FRESH_BREAKOUT_OR_VALID_PULLBACK_TRIGGER",nearestTargetDistance:targetDistance,nearestTarget};
}

function oiDirectionConflict(row) {
  const direction=String(row?.directionalAnalysis?.direction??"").toUpperCase();
  const raw=String(row?.oi?.mood??row?.oi?.sentiment??"").toUpperCase().replace(/[\\s-]+/g,"_");
  const bullish=["BULLISH","BULLISH_BUILDUP","LONG_BUILDUP","SHORT_COVERING"].includes(raw);
  const bearish=["BEARISH","BEARISH_BUILDUP","SHORT_BUILDUP","LONG_UNWINDING"].includes(raw);
  if(row?.oi?.dataStatus!=="VALID") return false;
  return (direction==="BULLISH"&&bearish)||(direction==="BEARISH"&&bullish);
}

function validateCandidate(row) {
  const reasons=[];
  if(oiDirectionConflict(row)) reasons.push("OI_DIRECTION_CONFLICT");
  const entryQuality=classifyEntryQuality(row);
  if(row?.dataStatus!=="VALID") reasons.push("UNDERLYING_QUOTE_NOT_VALID");
  if(row?.quote?.previousClose===null) reasons.push("PREVIOUS_CLOSE_UNAVAILABLE");
  if(row?.marketDataFresh!==true) reasons.push("UNDERLYING_QUOTE_STALE_OR_MARKET_CLOSED");
  if(row?.tradeWindowOpen!==true) reasons.push("OUTSIDE_APPROVED_TRADE_WINDOW");
  if(row?.timeframeAnalysis?.entryDirection&&row.timeframeAnalysis.entryDirection!=="NEUTRAL"&&row.timeframeAnalysis.entryDirection!==row?.directionalAnalysis?.direction) reasons.push("ENTRY_DIRECTION_CONFLICTS_WITH_TREND");
  const volume=row?.volumeConfirmation;
  if(volume?.status!=="VALID"||volume?.eligible!==true) reasons.push(volume?.reason==="TIME_ADJUSTED_VOLUME_BELOW_100_PERCENT"?"UNDERLYING_VOLUME_BELOW_100_PERCENT":"UNDERLYING_VOLUME_NOT_CONFIRMED");
  if(row?.directionalAnalysis?.direction!=="BULLISH"&&row?.directionalAnalysis?.direction!=="BEARISH") reasons.push("DIRECTION_NOT_CONFIRMED");
  if(!(row?.underlyingLevels?.valid===true&&positive(row.underlyingLevels.riskReward)>=1.5)) reasons.push("UNDERLYING_MARKET_STRUCTURE_OR_RR_INVALID");
  if(row?.optionStatus!=="VALID") reasons.push(row?.optionReason||"OPTION_SETUP_NOT_VALID");
  if(row?.optionLiquidityConfirmed!==true) reasons.push("OPTION_LIQUIDITY_BELOW_MINIMUM");
  if(entryQuality.label==="SUPPORT_TOO_CLOSE") reasons.push("SUPPORT_TOO_CLOSE_FOR_FRESH_ENTRY");
  if(entryQuality.label==="EXTENDED_MOVE") reasons.push("EXTENDED_MOVE_WAIT_FOR_PULLBACK");
  const aligned=row?.timeframeAnalysis?.direction===row?.directionalAnalysis?.direction && Math.max(row?.timeframeAnalysis?.bullishTimeframes||0,row?.timeframeAnalysis?.bearishTimeframes||0)>=3;
  if(!aligned) reasons.push("MTF_ALIGNMENT_NOT_CONFIRMED");
  const oppositePattern=row?.directionalAnalysis?.direction==="BULLISH"?"BEARISH":"BULLISH";
  const confirmedOpposingPatterns=(row?.timeframeAnalysis?.rows||[]).filter(x=>x.patternStatus==="CONFIRMED"&&x.patternDirection===oppositePattern).length;
  if(confirmedOpposingPatterns>=1) reasons.push("CONFIRMED_PATTERN_CONFLICT_ACROSS_TIMEFRAMES");
  if(row?.optionQuoteFresh!==true) reasons.push("OPTION_QUOTE_STALE_OR_TIMESTAMP_MISSING");
  if(row?.optionCandlesFresh!==true) reasons.push("OPTION_5M_CANDLES_STALE_OR_MISSING");
  if(row?.oi?.dataStatus!=="VALID") reasons.push("OI_DATA_UNAVAILABLE");
  if(row?.news?.status==="NEWS_UNAVAILABLE") reasons.push("NEWS_DATA_UNAVAILABLE");
  return { passed:reasons.length===0,reasons,entryQuality:entryQuality.label,entryQualityReason:entryQuality.reason,nearestTargetDistance:entryQuality.nearestTargetDistance };
}
function buildDailyRiskState({date,tradeCount=0,realizedPnl=0,hasExited=false}={}) {
  return {date,tradeCount:Number(tradeCount)||0,realizedPnl:Number(realizedPnl)||0,hasExited:Boolean(hasExited),maxTrades:MAX_TRADES_PER_DAY,maxLoss:DAILY_MAX_LOSS_RUPEES,entriesAllowed:(Number(tradeCount)||0)<MAX_TRADES_PER_DAY&&(Number(realizedPnl)||0)>-DAILY_MAX_LOSS_RUPEES&&!hasExited};
}
function validateEntryPermission(state={}) {
  if(!state.entriesAllowed)return {allowed:false,reason:"DAILY_RISK_LIMIT_REACHED"};
  if(state.tradeCount>=MAX_TRADES_PER_DAY)return {allowed:false,reason:"ONE_TRADE_PER_DAY_LIMIT"};
  if(state.realizedPnl<=-DAILY_MAX_LOSS_RUPEES)return {allowed:false,reason:"DAILY_MAX_LOSS_REACHED"};
  if(NO_REENTRY_AFTER_EXIT&&state.hasExited)return {allowed:false,reason:"NO_REENTRY_AFTER_EXIT"};
  return {allowed:true,reason:"RISK_LIMITS_CLEAR"};
}
module.exports={classifyEntryQuality,validateCandidate,buildDailyRiskState,validateEntryPermission,DAILY_MAX_LOSS_RUPEES,MAX_TRADES_PER_DAY};

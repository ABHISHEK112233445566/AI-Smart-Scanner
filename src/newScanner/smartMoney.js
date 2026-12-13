"use strict";

function n(value){const x=Number(value);return Number.isFinite(x)?x:null;}
function clamp(value,min=0,max=100){return Math.max(min,Math.min(max,value));}
function mean(values){const xs=values.map(n).filter(x=>x!==null);return xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:0;}
function median(values){const xs=values.map(n).filter(x=>x!==null).sort((a,b)=>a-b);if(!xs.length)return 0;const m=Math.floor(xs.length/2);return xs.length%2?xs[m]:(xs[m-1]+xs[m])/2;}
function dateKey(value){const d=new Date(value);return Number.isFinite(d.getTime())?d.toISOString().slice(0,10):String(value||"").slice(0,10);}
function pctChange(a,b){return a>0&&b>0?(a/b-1)*100:0;}
function candlePressure(c){const range=Math.max(0,c.high-c.low);return range>0?((c.close-c.low)-(c.high-c.close))/range:0;}
function deliveryEvidence(quote){
  const raw=quote?.raw||{};
  const quantity=n(raw.delivery_quantity??raw.delivery_qty??raw.deliveryQuantity??raw.deliverable_quantity);
  const percent=n(raw.delivery_percentage??raw.delivery_percent??raw.deliveryPercentage);
  return {quantity,percent,status:quantity!==null||percent!==null?"AVAILABLE_FROM_QUOTE":"NOT_PROVIDED_BY_BROKER"};
}
function getFiveSessionReturn(candles){
  if(candles.length<6)return null;
  return pctChange(candles.at(-1).close,candles.at(-6).close);
}
function buildRelativeStrength(rows){
  const valid=(Array.isArray(rows)?rows:[]).filter(r=>Array.isArray(r.candles?.daily?.candles));
  const returns=valid.map(r=>({symbol:r.symbol,sector:r.sector||"UNKNOWN",value:getFiveSessionReturn(r.candles.daily.candles)})).filter(x=>x.value!==null);
  const nifty=returns.find(x=>x.symbol==="NIFTY")?.value??0;
  const grouped=new Map();
  for(const item of returns){if(item.sector==="UNKNOWN"||item.symbol==="NIFTY")continue;if(!grouped.has(item.sector))grouped.set(item.sector,[]);grouped.get(item.sector).push(item.value);}
  const sectorReturns=new Map([...grouped].map(([sector,values])=>[sector,median(values)]));
  return {niftyReturn5:nifty,sectorReturns,stockReturns:new Map(returns.map(x=>[x.symbol,x.value]))};
}
function analyzeSmartMoney(row,relative={}){
  const candles=(row?.candles?.daily?.candles||[]).filter(c=>[c.open,c.high,c.low,c.close,c.volume].every(v=>n(v)!==null)).slice(-40);
  const base={symbol:row?.symbol||"",sector:row?.sector||"UNKNOWN",dataStatus:"INSUFFICIENT_HISTORY",direction:"NEUTRAL",phase:"NO_SETUP",accumulationScore:0,distributionScore:0,relativeVolume:null,volumePressure:null,obvFlow:null,rangeContraction:null,priceChange5:null,priceChange10:null,relativeStrengthVsNifty:null,relativeStrengthVsSector:null,distanceToBreakout:null,distanceToBreakdown:null,deliveryQuantity:null,deliveryPercent:null,deliveryDataStatus:"NOT_PROVIDED_BY_BROKER",futuresOIMood:"UNAVAILABLE",futuresOIChangePercent:null,futuresPriceChangePercent:null};
  if(candles.length<25)return base;
  const last=candles.at(-1),prior20=candles.slice(-21,-1),recent10=candles.slice(-10),previous10=candles.slice(-20,-10);
  if(prior20.length<15||recent10.length<8||previous10.length<8)return base;
  const avgVol=mean(prior20.map(c=>c.volume));
  const relativeVolume=avgVol>0?last.volume/avgVol:0;
  const pressureVolume=recent10.reduce((s,c)=>s+candlePressure(c)*c.volume,0);
  const totalRecentVolume=recent10.reduce((s,c)=>s+c.volume,0);
  const volumePressure=totalRecentVolume>0?pressureVolume/totalRecentVolume:0;
  const signedVolume=recent10.reduce((s,c)=>s+(c.close>c.open?c.volume:c.close<c.open?-c.volume:0),0);
  const obvFlow=totalRecentVolume>0?signedVolume/totalRecentVolume:0;
  const recentRange=(Math.max(...recent10.map(c=>c.high))-Math.min(...recent10.map(c=>c.low)))/Math.max(last.close,0.000001)*100;
  const previousRange=(Math.max(...previous10.map(c=>c.high))-Math.min(...previous10.map(c=>c.low)))/Math.max(mean(previous10.map(c=>c.close)),0.000001)*100;
  const rangeContraction=previousRange>0?recentRange/previousRange:1;
  const priorHigh=Math.max(...prior20.map(c=>c.high)),priorLow=Math.min(...prior20.map(c=>c.low));
  const distanceToBreakout=(priorHigh-last.close)/last.close*100;
  const distanceToBreakdown=(last.close-priorLow)/last.close*100;
  const priceChange5=getFiveSessionReturn(candles);
  const priceChange10=candles.length>=11?pctChange(last.close,candles.at(-11).close):0;
  const priorFiveLow=Math.min(...candles.slice(-10,-5).map(c=>c.low));
  const recentFiveLow=Math.min(...candles.slice(-5).map(c=>c.low));
  const priorFiveHigh=Math.max(...candles.slice(-10,-5).map(c=>c.high));
  const recentFiveHigh=Math.max(...candles.slice(-5).map(c=>c.high));
  const higherLows=recentFiveLow>priorFiveLow;
  const lowerHighs=recentFiveHigh<priorFiveHigh;
  const stockReturn=relative.stockReturns?.get(row.symbol)??priceChange5??0;
  const sectorReturn=relative.sectorReturns?.get(row.sector)??0;
  const relativeStrengthVsNifty=stockReturn-(relative.niftyReturn5||0);
  const relativeStrengthVsSector=stockReturn-sectorReturn;
  const proximityBull=distanceToBreakout>=-0.15&&distanceToBreakout<=2.5;
  const proximityBear=distanceToBreakdown>=-0.15&&distanceToBreakdown<=2.5;
  const breakout=last.close>priorHigh&&relativeVolume>=1.25&&volumePressure>0.05;
  const breakdown=last.close<priorLow&&relativeVolume>=1.25&&volumePressure< -0.05;
  const contractionPoints=rangeContraction<0.65?15:rangeContraction<0.82?11:rangeContraction<1?6:0;
  const volumePoints=clamp((relativeVolume-0.75)*22,0,18);
  const bullPressure=clamp(volumePressure*25,0,20);
  const bearPressure=clamp(-volumePressure*25,0,20);
  const bullObv=clamp(obvFlow*20,0,15);
  const bearObv=clamp(-obvFlow*20,0,15);
  const bullRelative=clamp(relativeStrengthVsNifty*3+relativeStrengthVsSector*2,0,12);
  const bearRelative=clamp(-relativeStrengthVsNifty*3-relativeStrengthVsSector*2,0,12);
  const bullStructure=(higherLows?8:0)+(proximityBull?7:0);
  const bearStructure=(lowerHighs?8:0)+(proximityBear?7:0);
  let accumulationScore=Math.round(clamp(volumePoints+bullPressure+bullObv+bullRelative+bullStructure+contractionPoints));
  let distributionScore=Math.round(clamp(volumePoints+bearPressure+bearObv+bearRelative+bearStructure+contractionPoints));
  const delivery=deliveryEvidence(row.quote);
  const direction=accumulationScore>=52&&accumulationScore-distributionScore>=10?"BULLISH":distributionScore>=52&&distributionScore-accumulationScore>=10?"BEARISH":"NEUTRAL";
  let phase="WATCH";
  if(breakout)phase="BREAKOUT_CONFIRMED";
  else if(breakdown)phase="BREAKDOWN_CONFIRMED";
  else if(direction==="BULLISH"&&accumulationScore>=68&&priceChange5>1.25)phase="POSITION_EXPANSION";
  else if(direction==="BEARISH"&&distributionScore>=68&&priceChange5< -1.25)phase="POSITION_EXPANSION";
  else if(direction==="BULLISH"&&proximityBull)phase="BREAKOUT_READY";
  else if(direction==="BEARISH"&&proximityBear)phase="BREAKDOWN_READY";
  else if(direction==="BULLISH"&&accumulationScore>=52)phase="ACCUMULATION";
  else if(direction==="BEARISH"&&distributionScore>=52)phase="DISTRIBUTION";
  else if(Math.max(accumulationScore,distributionScore)<35)phase="NO_SETUP";
  const closeHistory=Object.fromEntries(candles.slice(-8).map(c=>[dateKey(c.time),c.close]));
  return {...base,dataStatus:"VALID",direction,phase,accumulationScore,distributionScore,relativeVolume:Number(relativeVolume.toFixed(3)),volumePressure:Number(volumePressure.toFixed(3)),obvFlow:Number(obvFlow.toFixed(3)),rangeContraction:Number(rangeContraction.toFixed(3)),priceChange5:Number((priceChange5??0).toFixed(3)),priceChange10:Number(priceChange10.toFixed(3)),relativeStrengthVsNifty:Number(relativeStrengthVsNifty.toFixed(3)),relativeStrengthVsSector:Number(relativeStrengthVsSector.toFixed(3)),distanceToBreakout:Number(distanceToBreakout.toFixed(3)),distanceToBreakdown:Number(distanceToBreakdown.toFixed(3)),higherLows,lowerHighs,breakoutConfirmed:breakout,breakdownConfirmed:breakdown,prior20High:priorHigh,prior20Low:priorLow,latestDailyClose:last.close,latestDailyVolume:last.volume,latestDailyDate:dateKey(last.time),deliveryQuantity:delivery.quantity,deliveryPercent:delivery.percent,deliveryDataStatus:delivery.status,closeHistory};
}
function classifyFuturesOI(candles){
  const rows=(Array.isArray(candles)?candles:[]).filter(c=>n(c?.oi)!==null&&n(c.oi)>0&&n(c.close)>0).sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
  if(rows.length<2)return{status:"UNAVAILABLE",mood:"UNAVAILABLE",oiChangePercent:null,priceChangePercent:null};
  const a=rows.at(-2),b=rows.at(-1),oiChangePercent=pctChange(b.oi,a.oi),priceChangePercent=pctChange(b.close,a.close);
  let mood="NEUTRAL";
  if(oiChangePercent>=1)mood=priceChangePercent>=0.15?"LONG_BUILDUP":"SHORT_BUILDUP";
  else if(oiChangePercent<=-1)mood=priceChangePercent<=-0.15?"LONG_UNWINDING":"SHORT_COVERING";
  return{status:"VALID",mood,oiChangePercent:Number(oiChangePercent.toFixed(3)),priceChangePercent:Number(priceChangePercent.toFixed(3)),source:"NEAREST_STOCK_FUTURE_DAILY_CANDLES"};
}
function applyFuturesOI(metrics,oi){
  const result={...metrics,futuresOIMood:oi?.mood||"UNAVAILABLE",futuresOIChangePercent:oi?.oiChangePercent??null,futuresPriceChangePercent:oi?.priceChangePercent??null,futuresOIStatus:oi?.status||"UNAVAILABLE"};
  let accumulation=result.accumulationScore,distribution=result.distributionScore;
  if(oi?.status==="VALID"){
    if(oi.mood==="LONG_BUILDUP")accumulation+=8;
    if(oi.mood==="SHORT_BUILDUP")distribution+=8;
    if(oi.mood==="SHORT_COVERING")accumulation+=3;
    if(oi.mood==="LONG_UNWINDING")distribution+=3;
  }
  accumulation=Math.round(clamp(accumulation));distribution=Math.round(clamp(distribution));
  const direction=accumulation>=52&&accumulation-distribution>=10?"BULLISH":distribution>=52&&distribution-accumulation>=10?"BEARISH":"NEUTRAL";
  let phase=result.phase;
  if(direction==="BULLISH"&&phase==="WATCH")phase=result.distanceToBreakout!==null&&result.distanceToBreakout<=2.5?"BREAKOUT_READY":"ACCUMULATION";
  if(direction==="BEARISH"&&phase==="WATCH")phase=result.distanceToBreakdown!==null&&result.distanceToBreakdown<=2.5?"BREAKDOWN_READY":"DISTRIBUTION";
  return{...result,accumulationScore:accumulation,distributionScore:distribution,direction,phase};
}
function smartMoneyRow(row,metrics,tradeDate){
  const price=n(row?.quote?.ltp)??metrics.latestDailyClose??null;
  const preMoveScore=Math.max(Number(metrics.accumulationScore)||0,Number(metrics.distributionScore)||0);
  const priceChange5=Math.abs(Number(metrics.priceChange5)||0);
  const moved=metrics.breakoutConfirmed===true||metrics.breakdownConfirmed===true||priceChange5>=2.5;
  const ready=metrics.direction==="BULLISH"
    ? metrics.distanceToBreakout!==null&&metrics.distanceToBreakout>=-0.15&&metrics.distanceToBreakout<=1.25
    : metrics.direction==="BEARISH"&&metrics.distanceToBreakdown!==null&&metrics.distanceToBreakdown>=-0.15&&metrics.distanceToBreakdown<=1.25;
  const compressed=Number(metrics.rangeContraction)>0&&Number(metrics.rangeContraction)<=0.95;
  const early=preMoveScore>=52&&priceChange5<1.5&&compressed;
  const earlyEntryStatus=metrics.dataStatus!=="VALID"?"INSUFFICIENT_DATA"
    : !["BULLISH","BEARISH"].includes(metrics.direction)?"NO_SETUP"
    : moved?"ALREADY_MOVED"
    : ready&&preMoveScore>=60?"READY"
    : early?"EARLY":"WATCH";
  const signalEligible=metrics.dataStatus==="VALID"&&((metrics.accumulationScore>=52&&metrics.direction==="BULLISH")||(metrics.distributionScore>=52&&metrics.direction==="BEARISH"));
  const signalDate=metrics.latestDailyDate||tradeDate;
  const signalPrice=metrics.latestDailyClose??price;
  const signalId=signalEligible?[row.symbol,signalDate,metrics.direction].join("|"):"";
  return{symbol:row.symbol,sector:row.sector||"UNKNOWN",currentPrice:price,direction:metrics.direction,phase:metrics.phase,earlyEntryStatus,preMoveScore,accumulationScore:metrics.accumulationScore,distributionScore:metrics.distributionScore,relativeVolume:metrics.relativeVolume,volumePressure:metrics.volumePressure,obvFlow:metrics.obvFlow,rangeContraction:metrics.rangeContraction,priceChange5:metrics.priceChange5,priceChange10:metrics.priceChange10,relativeStrengthVsNifty:metrics.relativeStrengthVsNifty,relativeStrengthVsSector:metrics.relativeStrengthVsSector,distanceToBreakout:metrics.distanceToBreakout,distanceToBreakdown:metrics.distanceToBreakdown,prior20High:metrics.prior20High,prior20Low:metrics.prior20Low,futuresOIMood:metrics.futuresOIMood,futuresOIChangePercent:metrics.futuresOIChangePercent,futuresPriceChangePercent:metrics.futuresPriceChangePercent,futuresOIStatus:metrics.futuresOIStatus||"NOT_CHECKED",deliveryQuantity:metrics.deliveryQuantity,deliveryPercent:metrics.deliveryPercent,deliveryDataStatus:metrics.deliveryDataStatus,signalEligible,signalId,signalDate,signalPrice,closeHistory:JSON.stringify(metrics.closeHistory||{}),dataStatus:metrics.dataStatus};
}
async function fetchFuturesOI(stock,broker){
  const key=String(stock?.futuresInstrumentKey||"").trim();
  if(!key)return{status:"UNAVAILABLE",mood:"UNAVAILABLE",reason:"FUTURES_INSTRUMENT_NOT_FOUND"};
  try{
    const candles=await broker.getHistoricalData(key,"ONE_DAY",{includeLiveQuote:false});
    return classifyFuturesOI(candles);
  }catch(error){return{status:"FAILED",mood:"UNAVAILABLE",reason:String(error?.message||error).slice(0,180)};}
}
module.exports={analyzeSmartMoney,buildRelativeStrength,classifyFuturesOI,applyFuturesOI,smartMoneyRow,fetchFuturesOI,deliveryEvidence};

"use strict";

const IST_OFFSET_MS=330*60*1000;

function istParts(value) {
  const date=value instanceof Date?value:new Date(value);
  const ms=date.getTime();
  if(!Number.isFinite(ms))return null;
  const ist=new Date(ms+IST_OFFSET_MS);
  return {
    date:`${ist.getUTCFullYear()}-${String(ist.getUTCMonth()+1).padStart(2,"0")}-${String(ist.getUTCDate()).padStart(2,"0")}`,
    minute:ist.getUTCHours()*60+ist.getUTCMinutes()
  };
}

function calculateTimeAdjustedVolume(candles,currentVolume,now=new Date(),options={}) {
  const current=Number(currentVolume);
  if(!(Number.isFinite(current)&&current>0))
    return {status:"INSUFFICIENT_DATA",eligible:false,reason:"CURRENT_SESSION_VOLUME_MISSING",ratio:null,baselineVolume:null,currentVolume:Number.isFinite(current)?current:null,sessionsUsed:0};
  const currentTime=istParts(now);
  if(!currentTime)
    return {status:"INSUFFICIENT_DATA",eligible:false,reason:"CURRENT_TIME_INVALID",ratio:null,baselineVolume:null,currentVolume:current,sessionsUsed:0};

  // Compare only fully completed 5-minute bars. The current quote is cumulative
  // volume for today; the historical baseline uses the same session cutoff.
  const boundedMinute=Math.max(555,Math.min(930,currentTime.minute));
  const cutoff=boundedMinute-((boundedMinute-555)%5);
  const grouped=new Map();
  for(const candle of Array.isArray(candles)?candles:[]) {
    const time=istParts(candle?.time);
    const volume=Number(candle?.volume);
    if(!time||!Number.isFinite(volume)||volume<0||time.date>=currentTime.date)continue;
    if(time.minute<555||time.minute>=cutoff)continue;
    if(!grouped.has(time.date))grouped.set(time.date,{volume:0,count:0});
    const session=grouped.get(time.date);
    session.volume+=volume;
    session.count++;
  }

  const expectedCandles=Math.max(1,Math.floor((cutoff-555)/5));
  const minimumCandles=Number(options.minimumCandlesPerSession)||Math.max(1,Math.ceil(expectedCandles*0.8));
  const sessions=[...grouped.entries()]
    .filter(([,session])=>session.count>=minimumCandles)
    .sort((a,b)=>b[0].localeCompare(a[0]))
    .slice(0,20);
  const minimumSessions=Number(options.minimumSessions)||15;
  if(sessions.length<minimumSessions)
    return {status:"INSUFFICIENT_DATA",eligible:false,reason:"NOT_ENOUGH_HISTORICAL_INTRADAY_SESSIONS",ratio:null,baselineVolume:null,currentVolume:current,sessionsUsed:sessions.length,requiredSessions:minimumSessions,asOfMinute:cutoff};

  const baseline=sessions.reduce((sum,[,session])=>sum+session.volume,0)/sessions.length;
  const ratio=baseline>0?current/baseline:null;
  if(!(ratio!==null&&Number.isFinite(ratio)))
    return {status:"INSUFFICIENT_DATA",eligible:false,reason:"HISTORICAL_VOLUME_BASELINE_INVALID",ratio:null,baselineVolume:null,currentVolume:current,sessionsUsed:sessions.length,asOfMinute:cutoff};

  const classification=ratio<0.7?"LOW":ratio<1?"BELOW_AVERAGE":ratio<1.5?"NORMAL":ratio<2?"HIGH":"VERY_HIGH";
  return {
    status:"VALID",eligible:ratio>=1,reason:ratio>=1?"TIME_ADJUSTED_VOLUME_CONFIRMED":"TIME_ADJUSTED_VOLUME_BELOW_100_PERCENT",
    ratio:Number(ratio.toFixed(3)),ratioPercent:Number((ratio*100).toFixed(1)),
    baselineVolume:Number(baseline.toFixed(2)),currentVolume:current,
    sessionsUsed:sessions.length,requiredSessions:minimumSessions,
    asOfTime:`${String(Math.floor(cutoff/60)).padStart(2,"0")}:${String(cutoff%60).padStart(2,"0")}`,
    classification
  };
}

module.exports={calculateTimeAdjustedVolume};

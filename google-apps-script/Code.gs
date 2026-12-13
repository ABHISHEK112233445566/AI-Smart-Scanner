// ============================================================
// AI SMART SCANNER — GOOGLE APPS SCRIPT API V14
// Accuracy fixes:
// 1. Keep historical rows so weekly/monthly accuracy remains valid.
// 2. getAccuracyRows returns the newest rows, not the oldest rows.
// ============================================================
var ALLOWED_SHEETS={SCANNER:true,Dashboard:true,EQUITY:true,SMART_MONEY_TRACKER:true,SMART_MONEY_HISTORY:true,SCANNER_STATUS:true,MOBILE_CONTROL:true,PARAMETER_MASTER:true,"Parameter List":true};
var WIDE_SHEETS={SCANNER:true};
var LOCK_WAIT_MS=90000;
var IST_TZ="Asia/Kolkata";
function doPost(e){if(!e||!e.postData||!e.postData.contents)return jsonResponse({success:false,error:"No POST data received"});var raw=String(e.postData.contents||"");if(!raw.trim())return jsonResponse({success:false,error:"POST body is empty"});var payload;try{payload=JSON.parse(raw);}catch(err){return jsonResponse({success:false,error:"Invalid JSON: "+err.message});}if(!payload||typeof payload!=="object")return jsonResponse({success:false,error:"Invalid payload"});var action=String(payload.action||"").trim();try{return withScriptLock(function(){if(action==="scanner_status"){var status=payload.scannerStatus||payload.status||{},sr=updateScannerStatus(status);return jsonResponse({success:true,action,sheet:"SCANNER_STATUS",status:status.status||"UNKNOWN",lastScanTime:status.lastScanTime||"",lastScanTimeIST:status.lastScanTimeIST||"",source:status.lastScanSource||"",broker:status.broker||"",rowCount:sr.rowCount,timestamp:new Date().toISOString()});}if(action==="smart_money_upsert"){var sm=upsertSmartMoneyHistory(normalizeHeaders(payload.headers||[]),Array.isArray(payload.rows)?payload.rows:[]);return jsonResponse({success:true,action,sheet:"SMART_MONEY_HISTORY",rowCount:sm.rowCount,updated:sm.updated,inserted:sm.inserted,timestamp:new Date().toISOString()});}if(action!=="replaceSheet"&&action!=="appendRows")return jsonResponse({success:false,error:"Unknown action: "+action});var sheetName=String(payload.sheet||"").trim();if(!sheetName)return jsonResponse({success:false,error:"Missing sheet name"});if(!ALLOWED_SHEETS[sheetName])return jsonResponse({success:false,error:"Sheet not allowed: "+sheetName});var headers=normalizeHeaders(payload.headers||[]),rows=Array.isArray(payload.rows)?payload.rows:[];if(!headers.length)return jsonResponse({success:false,error:"No headers supplied for sheet: "+sheetName});for(var h=0;h<headers.length;h++)if(!headers[h])return jsonResponse({success:false,error:"Headers cannot contain empty column names"});var result=action==="replaceSheet"?replaceSheet(sheetName,headers,rows):appendRows(sheetName,headers,rows);return jsonResponse({success:true,action,sheet:sheetName,rowCount:result.rowCount,columnCount:result.columnCount,timestamp:new Date().toISOString()});});}catch(err2){console.error(err2&&err2.stack?err2.stack:err2);return jsonResponse({success:false,action,error:err2&&err2.message?err2.message:String(err2),timestamp:new Date().toISOString()});}}
function withScriptLock(callback){var lock=LockService.getScriptLock();try{lock.waitLock(LOCK_WAIT_MS);return callback();}finally{try{lock.releaseLock();}catch(_){}}}
function getSpreadsheet(){var spreadsheet=SpreadsheetApp.getActiveSpreadsheet();if(!spreadsheet)throw new Error("Unable to access active spreadsheet");return spreadsheet;}
function getOrCreateSheet(spreadsheet,sheetName){return spreadsheet.getSheetByName(sheetName)||spreadsheet.insertSheet(sheetName);}
function replaceSheet(sheetName,headers,rows){var sheet=getOrCreateSheet(getSpreadsheet(),sheetName);removeExistingFilter(sheet);sheet.clear();sheet.getRange(1,1,1,headers.length).setValues([headers]);if(rows.length){var output=[];for(var i=0;i<rows.length;i++)output.push(normalizeRow(rows[i],headers.length));sheet.getRange(2,1,output.length,headers.length).setValues(output);}lightFormat(sheet,rows.length+1,headers.length,sheetName);applyColumnFormats(sheet,headers,2,rows.length);SpreadsheetApp.flush();return{rowCount:rows.length,columnCount:headers.length};}
function appendRows(sheetName,headers,rows){var sheet=getOrCreateSheet(getSpreadsheet(),sheetName);if(sheet.getLastRow()===0){sheet.getRange(1,1,1,headers.length).setValues([headers]);lightFormat(sheet,1,headers.length,sheetName);}else{var existingCount=sheet.getLastColumn(),existingHeaders=sheet.getRange(1,1,1,existingCount).getValues()[0];if(existingCount!==headers.length)throw new Error("Header column mismatch for sheet '"+sheetName+"'");for(var h=0;h<headers.length;h++)if(String(existingHeaders[h]).trim()!==String(headers[h]).trim())throw new Error("Header mismatch at column "+(h+1)+" in sheet '"+sheetName+"'");}if(!rows.length){SpreadsheetApp.flush();return{rowCount:0,columnCount:headers.length};}var output=[];for(var i=0;i<rows.length;i++)output.push(normalizeRow(rows[i],headers.length));var appendStart=sheet.getLastRow()+1;sheet.getRange(appendStart,1,output.length,headers.length).setValues(output);applyColumnFormats(sheet,headers,2,sheet.getLastRow()-1);SpreadsheetApp.flush();return{rowCount:rows.length,columnCount:headers.length};}
function upsertSmartMoneyHistory(headers,rows){
if(!headers.length)throw new Error("SMART_MONEY_HISTORY_HEADERS_MISSING");
var sheet=getOrCreateSheet(getSpreadsheet(),"SMART_MONEY_HISTORY"),last=sheet.getLastRow(),existing=[];
if(last===0){sheet.getRange(1,1,1,headers.length).setValues([headers]);lightFormat(sheet,1,headers.length,"SMART_MONEY_HISTORY");}
else{existing=sheet.getRange(1,1,1,sheet.getLastColumn()).getValues()[0];if(existing.length!==headers.length||headers.some(function(h,i){return String(existing[i]).trim()!==String(h).trim();}))throw new Error("SMART_MONEY_HISTORY_HEADER_MISMATCH");}
var ix={};headers.forEach(function(h,i){ix[h]=i;});
["1DPrice","1DReturn","3DPrice","3DReturn","5DPrice","5DReturn"].forEach(function(h){if(ix[h]===undefined)throw new Error("SMART_MONEY_HISTORY_MISSING_COLUMN:"+h);});
var data=last>1?sheet.getRange(2,1,last-1,headers.length).getValues():[],byId={},latestBySymbol={};
rows.forEach(function(row){var sym=String(row[ix.symbol]||"");if(sym)latestBySymbol[sym]=row;});
data.forEach(function(row,i){var id=String(row[ix.signalId]||"");if(id)byId[id]=i;});
var updated=0,inserted=0;
data.forEach(function(old,i){
var sym=String(old[ix.symbol]||""),fresh=latestBySymbol[sym],history={};
try{history=JSON.parse(String(old[ix.closeHistory]||"{}"));}catch(_){history={};}
if(fresh){try{var incoming=JSON.parse(String(fresh[ix.closeHistory]||"{}"));Object.keys(incoming).forEach(function(d){history[d]=incoming[d];});}catch(_){}}
old[ix.closeHistory]=JSON.stringify(history);
var signalDate=String(old[ix.signalDate]||"").slice(0,10),base=Number(old[ix.signalPrice]),futureDates=Object.keys(history).filter(function(d){return d>signalDate&&Number(history[d])>0;}).sort();
[1,3,5].forEach(function(n){if(futureDates.length<n||!(base>0))return;var close=Number(history[futureDates[n-1]]);if(!(close>0))return;old[ix[n+"DPrice"]]=close;old[ix[n+"DReturn"]]=(close/base-1)*100;});
data[i]=old;updated++;
});
rows.forEach(function(row){var id=String(row[ix.signalId]||"");if(!id||row[ix.signalEligible]!==true||Object.prototype.hasOwnProperty.call(byId,id))return;var next=row.slice();while(next.length<headers.length)next.push("");data.push(next);inserted++;});
if(data.length){sheet.getRange(2,1,data.length,headers.length).setValues(data.map(function(row){return normalizeRow(row,headers.length);}));}
lightFormat(sheet,Math.max(1,data.length+1),headers.length,"SMART_MONEY_HISTORY");SpreadsheetApp.flush();return{rowCount:data.length,updated:updated,inserted:inserted};
}

function updateScannerStatus(status){var sheet=getOrCreateSheet(getSpreadsheet(),"SCANNER_STATUS"),headers=["Last Scan Time","Last Scan Time IST","Status","Source","Broker","Universe","Stocks Scanned","Successful Scans","Failed Scans","CALL Candidates","PUT Candidates","TRADE","WATCH","REJECT","Duration Seconds","Duration MS"],values=[normalizeCell(status.lastScanTime||""),normalizeCell(status.lastScanTimeIST||""),normalizeCell(status.status||""),normalizeCell(status.lastScanSource||""),normalizeCell(status.broker||""),normalizeCell(status.universe||""),normalizeNumber(status.stocksScanned),normalizeNumber(status.successfulScans),normalizeNumber(status.failedScans),normalizeNumber(status.callCandidates),normalizeNumber(status.putCandidates),normalizeNumber(status.tradeCount),normalizeNumber(status.watchCount),normalizeNumber(status.rejectCount),normalizeNumber(status.elapsedSeconds),normalizeNumber(status.durationMs)];removeExistingFilter(sheet);sheet.clear();sheet.getRange(1,1,2,headers.length).setValues([headers,values]);lightFormat(sheet,2,headers.length,"SCANNER_STATUS");SpreadsheetApp.flush();return{rowCount:1,columnCount:headers.length};}
function applyColumnFormats(sheet,headers,dataStartRow,dataRowCount){
if(!Array.isArray(headers)||!headers.length)return;
var lastDataRow=sheet.getLastRow();
if(lastDataRow<dataStartRow)return;
var count=lastDataRow-dataStartRow+1;
for(var i=0;i<headers.length;i++){
var h=String(headers[i]||"").trim().toLowerCase().replace(/[^a-z0-9]/g,"");
if(!h)continue;
var isDateTime=/(^|)(timestamp|datetime|predictiontime|resulttime|lastscantime|createdat|updatedat)$/.test(h)||/(^|)(date|time)$/.test(h);
if(isDateTime)continue;
var isNumeric=/(price|premium|ltp|entry|target[0-9]*|stoploss|stop|sl|t[12]|tp[12]|strike|riskreward|reward|risk|percent|percentage|ratio|score|confidence|volume|avgvolume|openinterest|oi(change|mood|sentiment)?|change|iv|delta|theta|gamma|vega|count|quantity|qty|lots?|contracts|rank|duration|age|rsi|atr|ema|sma|vwap|high|low|open|close|marketcap|pnl|profit|loss|bid|ask|spread|pace|percentile|distance|points|milliseconds|seconds|minutes|hours|days|years|volatility|momentum|strength|deviation|beta|return|drawdown|accuracy|multiplier|factor|rate|weight|depth|gap|range|period|bars|candles|reached|directiondifference|directionevidence|oicontribution)$/.test(h);
if(!isNumeric)continue;
var fmt=/(volume|openinterest|^oi$|count|quantity|qty|lots?|contracts|rank|duration|age|milliseconds|seconds|minutes|hours|days|years|bars|candles|depth)$/.test(h)?"0":"0.00";
sheet.getRange(dataStartRow,i+1,count,1).setNumberFormat(fmt);
}
// Explicitly force numeric formats for trade-level and option-premium columns.
// This also repairs stale date formats on existing Sheets without converting numbers to text.
for(var j=0;j<headers.length;j++){
var key=String(headers[j]||"").trim().toLowerCase().replace(/[^a-z0-9]/g,"");
if(/^(atmstrike|recommendedstrike|beststrike|optionstrike|strike|optionpremium(entry|stoploss|target1|target2|risk|reward|riskreward)|optionliquidityltp|optionltp|optionpremium|stock(entry|stoploss|target1|target2)|underlying(entry|stoploss|target1|target2)|marketentry|triggerprice)$/.test(key)){
sheet.getRange(dataStartRow,j+1,count,1).setNumberFormat(/(strike)$/.test(key)?"0.##":"0.00");
}
}
}
function lightFormat(sheet,rowCount,columnCount,sheetName){if(!columnCount)return;sheet.getRange(1,1,1,columnCount).setFontWeight("bold").setWrap(false);sheet.setFrozenRows(1);if(!WIDE_SHEETS[sheetName]&&rowCount>1)try{removeExistingFilter(sheet);sheet.getRange(1,1,rowCount,columnCount).createFilter();}catch(err){console.log("Filter creation skipped: "+err.message);}}
function removeExistingFilter(sheet){try{var filter=sheet.getFilter();if(filter)filter.remove();}catch(err){console.log("Filter removal skipped: "+err.message);}}
function normalizeHeaders(headers){if(!Array.isArray(headers))return[];var output=[];for(var i=0;i<headers.length;i++)output.push(headers[i]===null||headers[i]===undefined?"":String(headers[i]).trim());return output;}
function normalizeRow(row,columnCount){if(!Array.isArray(row))row=[];var output=[];for(var i=0;i<columnCount;i++)output.push(i<row.length?normalizeCell(row[i]):"");return output;}
function normalizeCell(value){if(value===null||value===undefined)return"";if(Object.prototype.toString.call(value)==="[object Date]")return isNaN(value.getTime())?"":value;if(typeof value==="number")return isFinite(value)?value:"";if(typeof value==="boolean")return value;if(typeof value==="object")try{return JSON.stringify(value);}catch(_){return String(value);}return String(value);}
function normalizeNumber(value){var number=Number(value);return isFinite(number)?number:0;}
function jsonResponse(object){return ContentService.createTextOutput(JSON.stringify(object)).setMimeType(ContentService.MimeType.JSON);}
function cleanupDeprecatedSheets(){var ss=getSpreadsheet(),names=["CALL_OPTIONS","PUT_OPTIONS","ACCURACY"],deleted=[];for(var i=0;i<names.length;i++){var sheet=ss.getSheetByName(names[i]);if(sheet){if(ss.getSheets().length<=1)throw new Error("Refusing to delete the last remaining sheet");ss.deleteSheet(sheet);deleted.push(names[i]);}}SpreadsheetApp.flush();return{deleted:deleted,kept:Object.keys(ALLOWED_SHEETS)};}
function doGet(){return jsonResponse({success:true,service:"AI Smart Scanner Google Sheet API",version:"V15",status:"RUNNING",lockWaitMs:LOCK_WAIT_MS,performanceMode:true,supportedActions:["replaceSheet","appendRows","scanner_status","smart_money_upsert"],supportedSheets:Object.keys(ALLOWED_SHEETS),deprecatedSheets:["CALL_OPTIONS","PUT_OPTIONS","ACCURACY"],cleanupFunction:"cleanupDeprecatedSheets",timestamp:new Date().toISOString()});}

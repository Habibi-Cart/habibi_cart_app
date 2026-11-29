import { performance } from 'node:perf_hooks';
import { dashboardReport, reportSummary, dashboardProducts, dashboardProgress, stickRateTrend, type ReportRange } from '../src/utils/order-reporting';
import { reuseOrderData } from '../src/utils/order-data';
import type { OrderRecord } from '../src/types/orders';
const range: ReportRange = { preset: 'custom', from: '2026-10-01', to: '2026-11-30' };
export function orderPerformanceFixture(count: number): OrderRecord[] {
  return Array.from({length:count},(_,i)=>({id:'order-'+i,key:'order-'+i,retailer:i%2?'Target':'Menards',orderNumber:String(i),status:i%5===0?'canceled':i%3===0?'shipped':'ordered',partial:false,checkoutOutcome:'succeeded',checkoutEvidence:'email',checkoutAt:'2026-11-06T12:00:00Z',orderedAt:'2026-11-06T12:00:00Z',canceledAt:i%5===0?'2026-11-07T12:00:00Z':undefined,amount:{cents:7999,currency:'USD'},products:[{name:'Pokémon fixture '+i%10,quantity:2,sku:'sku-'+i%10}],packages:[],issues:[],needsReview:false,fingerprint:String(i),sources:[],updatedAt:'2026-11-08T12:00:00Z'}));
}
const median=(values:number[])=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
for(const count of [1000,10000]) {
 const orders=orderPerformanceFixture(count),response=structuredClone(orders);const separate=[],shared=[],poll=[];
 for(let i=0;i<6;i++){
  let start=performance.now();const s=reportSummary(orders,range),products=dashboardProducts(orders,range),progress=dashboardProgress(orders,range),trend=stickRateTrend(orders,range);if(s.placed.length!==count||!products.rows.length||progress.total!==count||!trend.length)throw Error('Invalid fixture result');separate.push(performance.now()-start);
  start=performance.now();const combined=dashboardReport(orders,range);if(combined.summary.placed.length!==count||combined.progress.total!==count)throw Error('Invalid shared result');shared.push(performance.now()-start);
  start=performance.now();if(reuseOrderData(orders,response)!==orders)throw Error('Unchanged poll replaced the orders');poll.push(performance.now()-start);
 }
 console.log(JSON.stringify({count,separateReportsMs:+median(separate.slice(1)).toFixed(2),sharedDashboardMs:+median(shared.slice(1)).toFixed(2),unchangedPollMs:+median(poll.slice(1)).toFixed(2)}));
}

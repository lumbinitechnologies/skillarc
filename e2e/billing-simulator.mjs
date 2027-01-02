// Only the disposable loopback fixture imports this module. No database,
// application route, provider credentials or network access. Values are
// whole paise. A refund appends a reversal against one earlier entry.
const accounts=new Map();
const deliveries=new Map();
const identifier=value=>typeof value==='string' && /^[a-z0-9-]{1,64}$/i.test(value);
const positive=n=>Number.isSafeInteger(n) && n>0;
export function billingSimulation(data,send){
  const {invoice,event,kind,amount,original}=data;
  if(!identifier(invoice)) return send(400,{});
  if(kind==='open'){
    if(!positive(amount) || accounts.has(invoice)) return send(409,{});
    accounts.set(invoice,{total:amount,entries:[],voided:false,paid:0});
    return send(201,{invoice});
  }
  const account=accounts.get(invoice);
  if(!account) return send(404,{});
  if(kind==='read'){
    return send(200,{...account,balance:account.voided?0:account.total-account.paid});
  }
  if(!identifier(event) || !['capture','failed','refund','void'].includes(kind)) return send(400,{});
  const payload=JSON.stringify([invoice,kind,amount,original]);
  if(deliveries.has(event)){
    const delivery=deliveries.get(event);
    return delivery.payload===payload ? send(200,delivery.result) : send(409,{});
  }
  if(account.voided) return send(409,{});
  let movement=0;
  if(kind==='capture'){
    if(!positive(amount) || amount>account.total-account.paid) return send(409,{});
    movement=amount;
  }
  if(kind==='refund'){
    if(!positive(amount) || !identifier(original)) return send(400,{});
    const refundable=account.entries
      .filter(e=>(e.kind==='capture' && e.event===original) || (e.kind==='refund' && e.original===original))
      .reduce((sum,e)=>sum+e.movement,0);
    if(amount>account.paid || amount>refundable) return send(409,{});
    movement=-amount;
  }
  if(kind==='void'){
    if(account.paid!==0 || amount!=null || account.entries.some(e=>e.kind==='capture')) return send(409,{});
    account.voided=true;
  }
  account.paid+=movement;
  const entry=Object.freeze({invoice,kind,event,original,movement});
  account.entries.push(entry);
  const result={...entry,paid:account.paid,balance:account.voided?0:account.total-account.paid};
  deliveries.set(event,{payload,result});
  return send(200,result);
}

import { test, expect, signIn } from './roles.mjs';
import { asUser, rows } from './local.mjs';
import { fixtureId as id } from '../scripts/fixtures/academic.mjs';
import { amount, entries, statement, ledgerStudent, invoice, collect, adminPage, studentPage, familyPage } from './ledger.mjs';

const button=(p,name)=>p.getByRole('button',{name,exact:true});
const learner='[Synthetic] ledger-learner';
const paidLabel='₹125.75';
const restLabel='₹874.26';
const totalLabel='₹1,000.01';
const date='2099-04-30';
const read=async(db,student)=>rows(db.from('payment_plans')
  .select('id,total_amount,student_id,invoices(id,due_date,amount_due,status,installment_no)')
  .eq('student_id',student).order('id').order('installment_no',{referencedTable:'invoices'}));
const openPlan=async p=>{
  await button(p,'Create Payment Plan').click();
  const modal=p.getByRole('dialog',{name:'Create payment plan'});
  await expect(modal).toBeVisible({timeout:4000});
  return modal;
};
const plan=(client,student,n,total='1000.01',count=3,first=date,extra={})=>client.rpc('create_installment_plan',{
  p_student:student,p_request:id(n),p_total:total,p_count:count,p_due:first,...extra,
});

test('billing-plan-and-payment confirm exact schedule, record a partial transfer, reconcile and finish an invoice',async({
  page,login,browser,
})=>{
  const {db,student,guardian,relation}=await ledgerStudent();
  await login('admin',adminPage);
  const dialog=await openPlan(page);
  const save=button(dialog,'Confirm plan');
  await dialog.getByRole('combobox',{name:'Student'}).selectOption(student);
  await dialog.getByLabel('Total amount (INR)').fill('0.01');
  await dialog.getByRole('combobox',{name:'Installments',exact:true}).selectOption('3');
  await dialog.getByLabel('First due date').fill(date);
  await expect(save).toBeDisabled();
  expect(await read(db,student)).toEqual([]);
  await dialog.getByLabel('Total amount (INR)').fill('1000.01');
  await expect(dialog.getByText('₹333.34',{exact:true})).toHaveCount(2);
  await expect(dialog.getByText('₹333.33',{exact:true})).toHaveCount(1);
  await dialog.getByRole('checkbox',{name:/confirmed the student/i}).check();
  await save.click();
  await expect(dialog).toHaveCount(0);
  const [created]=await read(db,student);
  const sorted=created.invoices.sort((a,b)=>a.installment_no-b.installment_no);
  expect(sorted.map(i=>[i.due_date,i.amount_due,i.status])).toEqual([
    [date,333.34,'UNPAID'],['2099-06-30',333.34,'UNPAID'],['2099-08-30',333.33,'UNPAID'],
  ]);
  expect(created.total_amount).toBe(1000.01);
  const key=sorted[0].id;
  const row=page.getByRole('row').filter({hasText:learner});
  const locate=async()=>{
    await page.getByRole('searchbox',{name:'Find a student'}).fill('ledger-learner');
    await row.getByRole('button',{name:/ledger-learner/}).click();
  };
  // Wait for the signed-in refresh to show this exact record before
  // starting a separate full navigation. Check persistence again afterwards.
  await expect(row).toBeVisible();
  await expect(row.getByRole('cell')).toHaveText([totalLabel,'₹0',totalLabel]);
  await expect(row.getByRole('button',{name:/ledger-learner/})).toHaveAttribute('aria-pressed','true');
  await page.reload();
  await locate();
  const open=button(page,'Record payment for installment 1');
  await open.click();
  const form=page.getByRole('dialog',{name:'Record bank transfer'});
  const payment=form.getByLabel('Amount received (INR)');
  const note=form.getByLabel('Transaction reference');
  const send=button(form,'Record payment');
  await payment.fill('334');
  await note.fill('SYN-PART-1');
  await expect(send).toBeDisabled();
  await payment.fill('125.751');
  await expect(send).toBeDisabled();
  await payment.fill('125.75');
  await button(form,'Cancel').click();
  expect(await entries(db,key)).toEqual([]);
  await open.click();
  await payment.fill('125.75');
  await note.fill('SYN-PART-1');
  await send.click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText('SYN-PART-1',{exact:true})).toBeVisible();
  await expect(row.getByText(restLabel,{exact:true})).toBeVisible();
  await page.reload();
  await locate();
  for(const text of [totalLabel,paidLabel,restLabel]) await expect(row.getByText(text,{exact:true})).toBeVisible();
  await expect(page.getByText('SYN-PART-1',{exact:true})).toBeVisible();
  expect(await amount(db,key)).toMatchObject({status:'PARTIALLY_PAID',amount_due:333.34});
  const first=await entries(db,key);
  expect(first).toMatchObject([{amount_paid:125.75,reference_no:'SYN-PART-1',payment_method:'BANK_TRANSFER'}]);
  const studentPageView=await browser.newPage(),parent=await browser.newPage();
  try{
    await signIn(studentPageView,'ledger-learner',studentPage);
    await signIn(parent,'ledger-family',familyPage);
    for(const side of [studentPageView,parent]){
      for(const value of [totalLabel,paidLabel,restLabel]) await expect(side.getByText(value,{exact:true}).first()).toBeVisible();
      await expect(side.getByText(/SYN-PART-1/)).toHaveCount(0);
      await expect(side.getByRole('button',{name:/Record payment/i})).toHaveCount(0);
    }
    await expect(studentPageView.getByText('0/3 Paid',{exact:true})).toBeVisible();
    await expect(parent.getByText('13%',{exact:true})).toBeVisible();
    await rows(db.from('parent_student_relations').delete().eq('id',relation.id));
    try{
      await parent.reload();
      await expect(parent.getByText(paidLabel,{exact:true})).toHaveCount(0);
      const former=await asUser('ledger-family');
      expect(await rows(statement(former,student))).toEqual([]);
      expect((await former.auth.getUser()).data.user.id).toBe(guardian);
    }finally{await rows(db.from('parent_student_relations').insert(relation));}
    await open.click();
    await payment.fill('207.59');
    await note.fill('SYN-SETTLED-1');
    await send.click();
    await expect(form).toHaveCount(0);
    await expect(open).toHaveCount(0);
    await expect(page.getByText('SYN-SETTLED-1',{exact:true})).toBeVisible();
    await expect(page.getByText('SYN-PART-1',{exact:true})).toBeVisible();
    expect(await entries(db,key)).toMatchObject([first[0],{amount_paid:207.59}]);
    expect(await amount(db,key)).toMatchObject({status:'PAID',amount_due:333.34});
    await studentPageView.reload();
    await expect(studentPageView.getByText('1/3 Paid',{exact:true})).toBeVisible();
    await expect(studentPageView.getByText('₹666.67',{exact:true}).first()).toBeVisible();
    await button(studentPageView,'Receipt for installment 1').click();
    const receipt=studentPageView.getByRole('dialog',{name:'Payment receipt'});
    await expect(receipt).toContainText(key);
    await expect(receipt).toContainText(learner);
    await expect(receipt).toContainText('₹333.34');
    await expect(receipt).not.toContainText(/STU-REG-2026|@skillarc.edu|SYN-PART-1/);
    await studentPageView.keyboard.press('Escape');
    await expect(receipt).toHaveCount(0);
    await parent.reload();
    await expect(parent.getByText('₹666.67',{exact:true}).first()).toBeVisible();
  }finally{await studentPageView.close();await parent.close();}
});

test('billing-atomic-plans allocate each paise once, rollback invalid input and reject conflicting retries',async()=>{
  const {db,peer}=await ledgerStudent();
  const a=await asUser('admin'),b=await asUser('admin');
  const before=await read(db,peer);
  for (const request of [
    plan(a,peer,1710,'-1'),plan(a,peer,1710,'0.02'),plan(a,peer,1710,'12.345'),
    plan(a,peer,1710,'100',0),plan(a,peer,1710,'100',2,'2000-01-01'),plan(a,peer,1710,'100',5),
    plan(a,peer,1710,'100',1,date,{p_request:null}),
  ]){
    expect((await request).error).toBeTruthy();
  }
  expect(await read(db,peer)).toEqual(before);
  const pair=await Promise.all([plan(a,peer,1710,'100',3,'2099-12-31'),plan(b,peer,1710,'100',3,'2099-12-31')]);
  for(const result of pair) expect(result.error).toBeNull();
  expect(pair[1].data).toBe(pair[0].data);
  const updated=await read(db,peer);
  expect(updated).toHaveLength(before.length+1);
  const created=updated.find(p=>p.id===pair[0].data);
  expect(created.invoices.sort((x,y)=>x.installment_no-y.installment_no)
    .map(i=>[i.amount_due,i.due_date])).toEqual([[33.34,'2099-12-31'],[33.33,'2100-02-28'],[33.33,'2100-04-30']]);
  expect((await plan(a,peer,1710,'9999')).error).toBeTruthy();
  expect((await plan(a,peer,1711,'100',3,'2099-12-31')).error).toBeTruthy();
  expect(await read(db,peer)).toEqual(updated);
});

test('billing-transaction-race serialize final payments and suppress repeated requests even across invoices',async()=>{
  const {db,key}=await invoice(1712,260.05);
  const other=await invoice(1714,125);
  const a=await asUser('admin'),b=await asUser('register-other-admin');
  for (const n of ['-100.00','0','125.555','NaN','260.06']){
    expect((await collect(a,key,1716,n,'260.05','SYN-RACE')).error).toBeTruthy();
  }
  expect((await collect(a,key,1716,'10','260.05','   ')).error).toBeTruthy();
  expect(await entries(db,key)).toEqual([]);
  const record=client=>collect(client,key,1716,'60.05','260.05','SYN-RACE-001');
  const [first,again]=await Promise.all([record(a),record(a)]);
  expect(first.error).toBeNull();
  expect(again.data).toBe(first.data);
  expect((await collect(a,key,1716,'50','200','SYN-ALTER')).error).toBeTruthy();
  expect((await collect(b,other.key,1717,'70','125','  syn-race-001 ')).error).toBeTruthy();
  expect((await collect(b,key,1718,'20','260.05','SYN-OLD')).error).toBeTruthy();
  const partial=await entries(db,key);
  expect(partial).toMatchObject([{id:first.data,amount_paid:60.05}]);
  expect(await entries(db,other.key)).toEqual([]);
  expect((await amount(db,key)).status).toBe('PARTIALLY_PAID');
  const race=await Promise.all([
    collect(a,key,1719,'200','200','SYN-LAST-1'),
    collect(b,key,1720,'200','200','SYN-LAST-2'),
  ]);
  expect(race.filter(r=>!r.error)).toHaveLength(1);
  expect(await entries(db,key)).toMatchObject([partial[0],{amount_paid:200}]);
  expect((await amount(db,key)).status).toBe('PAID');
  expect((await record(a)).data).toBe(first.data);
  expect((await entries(db,key))).toHaveLength(2);
});

test('billing-authorization keep invoices and entries within the enabled campus and block direct financial changes',async({login,page})=>{
  const {db,key,plan:planId,peer}=await invoice(1721,94);
  const before=await amount(db,key);
  const office=await asUser('admin');
  const request=client=>collect(client,key,1724,30,94,'SYN-GUARD');
  const actor=await asUser('ledger-peer');
  const existing=await rows(statement(actor,peer));
  expect(existing.some(p=>p.id===planId)).toBe(true);
  for(const alias of ['ledger-learner','ledger-family','faculty','guardian','admin-au','hod','program-head']){
    const stranger=await asUser(alias);
    expect(await rows(statement(stranger,peer))).toEqual([]);
    expect(await rows(stranger.from('invoices').select('*').eq('id',key))).toEqual([]);
    expect((await request(stranger)).error).toBeTruthy();
    expect((await plan(stranger,peer,1725)).error).toBeTruthy();
  }
  for(const user of [actor,office,await asUser('org-admin'),await asUser('super-admin')]){
    const payments=user.from('payments');
    const create=await payments.insert({amount_paid:4,payment_method:'CASH',invoice_id:key});
    expect(create.error).toBeTruthy();
    for(const [mutation,target] of [
      [user.from('invoices').update({status:'CANCELLED'}),key],
      [user.from('invoices').update({amount_due:1}),key],
      [user.from('invoices').delete(),key],
      [user.from('payment_plans').update({total_amount:1}),planId],
      [user.from('payment_plans').delete(),planId],
    ]){
      const res=await mutation.eq('id',target);
      expect(res.error).toBeTruthy();
    }
    expect((await user.from('payments').select('id').eq('invoice_id',key)).error).toBeTruthy();
  }
  expect((await request(actor)).error).toBeTruthy();
  const org=await rows(db.from('organizations').select('features').eq('id',id(1)).single());
  await login('admin',adminPage);
  const toggle=features=>rows(db.from('organizations').update({features}).eq('id',id(1)));
  await toggle(org.features.filter(f=>f!=='billing'));
  try{
    await page.reload();
    await expect(button(page,'Create Payment Plan')).toHaveCount(0);
    for(const client of [office,actor]){
      expect(await rows(statement(client,peer))).toEqual([]);
      expect(await rows(client.from('invoices').select('id').eq('id',key))).toEqual([]);
      expect(await rows(client.from('payment_plans').select('id').eq('id',planId))).toEqual([]);
      expect((await request(client)).error).toBeTruthy();
    }
    expect((await plan(office,peer,1725)).error).toBeTruthy();
  }finally{await toggle(org.features);}
  expect(await amount(db,key)).toEqual(before);
  expect(await entries(db,key)).toEqual([]);
  await page.reload();
  await expect(button(page,'Create Payment Plan')).toBeVisible();
});

test('billing-reconciliation flag contradictory transaction records and protect the original invoice',async({login,page})=>{
  const {db,peer,plan:planId,key}=await invoice(1726,515.25,{status:'PAID'});
  const admin=await asUser('admin');
  const result=await rows(statement(admin,peer));
  const entry=result.find(p=>p.id===planId);
  expect(entry.reconciled).toBe(false);
  expect((await collect(admin,key,1728,5,515.25,'SYN-DO-NOT-SETTLE')).error).toBeTruthy();
  await login('admin',adminPage);
  const row=page.getByRole('row').filter({hasText:'[Synthetic] ledger-peer'}).filter({hasText:'₹515.25'});
  await expect(row.getByText('Review needed',{exact:true})).toBeVisible();
  await row.getByRole('button').click();
  await expect(page.getByText(/reconcile.*before/i)).toBeVisible();
  await expect(page.getByRole('button',{name:/Record payment|Receipt for/})).toHaveCount(0);
  expect(await entries(db,key)).toEqual([]);
  expect((await amount(db,key)).status).toBe('PAID');
});
test('billing-retry confirm a lost acknowledgement once and discard stale amounts after a competing transfer',async({page,login})=>{
  const {db,key}=await invoice(1743,480);
  await page.setViewportSize({width:390,height:844});
  await login('admin',adminPage);
  const row=page.getByRole('row').filter({hasText:'[Synthetic] ledger-peer'}).filter({hasText:'₹480'});
  await row.getByRole('button').click();
  const open=button(page,'Record payment for installment 1');
  await open.click();
  const dialog=page.getByRole('dialog',{name:'Record bank transfer'});
  const payment=dialog.getByLabel('Amount received (INR)');
  const reference=dialog.getByLabel('Transaction reference');
  const submit=button(dialog,'Record payment');
  await payment.fill('80');
  await reference.fill('SYN-OFFLINE');
  const requests=[];
  await page.route('**/rest/v1/rpc/record_invoice_payment*',async route=>{
    if(route.request().method()!=='POST') return route.continue();
    requests.push(route.request().postDataJSON().p_request);
    if(requests.length>1) return route.continue();
    const result=await route.fetch();
    expect(result.ok()).toBe(true);
    await route.abort('failed');
  });
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText(/could not confirm/i);
  await expect(payment).toBeDisabled();
  await expect(reference).toBeDisabled();
  await expect(button(dialog,'Retry confirmation')).toBeEnabled();
  const first=await entries(db,key);
  expect(first).toMatchObject([{amount_paid:80}]);
  await button(dialog,'Retry confirmation').click();
  await expect(dialog).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBeTruthy();
  expect(requests[0]).toBe(requests[1]);
  expect(await entries(db,key)).toEqual(first);
  await expect(row.getByText('₹400',{exact:true})).toBeVisible();
  await open.click();
  await payment.fill('200');
  await reference.fill('SYN-STALE');
  const other=await asUser('register-other-admin');
  expect((await collect(other,key,1745,'300','400','SYN-AT-DESK')).error).toBeNull();
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText(/balance changed/i);
  await expect(submit).toBeDisabled();
  await button(dialog,'Refresh balance').click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByText('₹100',{exact:true})).toBeVisible();
  expect(await entries(db,key)).toMatchObject([first[0],{amount_paid:300}]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});


test('BILL-04 simulated callbacks retry safely, reverse within net receipts and leave operational actions disabled',async({request,page,login})=>{
  const {db,key}=await invoice(1730,200);
  const staff=await asUser('admin');
  const url='http://127.0.0.1:38524/simulation/billing';
  const headers={authorization:'Bearer '+process.env.SKILLARC_SIMULATION_KEY};
  const post=(kind,event,amount,other={})=>request.post(url,{headers,data:{invoice:key,kind,event,amount,...other}});
  const read=async target=>(await post('read',undefined,undefined,{invoice:target})).json();
  expect((await request.post(url,{data:{kind:'open',invoice:key,amount:20000}})).status()).toBe(403);
  expect((await post('open',undefined,20000)).status()).toBe(201);
  const failed=await post('failed',id(1732),5000);
  expect(await failed.json()).toMatchObject({movement:0,paid:0,balance:20000});
  expect(await entries(db,key)).toEqual([]);
  const deliver=async()=>{
    const response=await post('capture',id(1733),9000);
    expect(response.status()).toBe(200);
    const callback=await response.json();
    expect(callback).toMatchObject({event:id(1733),invoice:key,kind:'capture',movement:9000,paid:9000,balance:11000});
    // The authenticated synthetic billing officer records a simulated
    // transfer twice from the same event. No external callback is enabled.
    return staff.rpc('record_invoice_payment',{
      p_invoice:key,p_request:callback.event,p_reference:'SYN-CALLBACK-1',p_amount:callback.movement/100,p_expected:200,
    });
  };
  const replay=await Promise.all([deliver(),deliver()]);
  expect(replay.every(result=>!result.error)).toBe(true);
  expect(replay[0].data).toBe(replay[1].data);
  expect((await post('capture',id(1733),9001)).status()).toBe(409);
  const recorded=await entries(db,key);
  expect(recorded).toMatchObject([{amount_paid:90}]);
  const original=await amount(db,key);
  expect(original.status).toBe('PARTIALLY_PAID');
  await login('admin',adminPage);
  await expect(button(page,'Create Payment Plan')).toBeVisible();
  await expect(page.getByRole('button',{name:/refund|void|cancel invoice/i})).toHaveCount(0);
  // All reversals and voids below are confined to a local in-memory ledger.
  const prefix=(await read(key)).entries;
  expect((await post('void',id(1734))).status()).toBe(409);
  expect((await post('refund',id(1735),1,{original:id(1732)})).status()).toBe(409);
  const reverse=()=>post('refund',id(1736),3500,{original:id(1733)});
  const refund=await (await reverse()).json();
  expect(refund).toMatchObject({movement:-3500,paid:5500,balance:14500});
  expect(await (await reverse()).json()).toEqual(refund);
  expect((await post('refund',id(1737),5501,{original:id(1733)})).status()).toBe(409);
  const race=await Promise.all([1738,1739].map(n=>post('refund',id(n),5500,{original:id(1733)})));
  expect(race.map(r=>r.status()).sort()).toEqual([200,409]);
  const reversed=await read(key);
  expect(reversed.entries.slice(0,2)).toEqual(prefix);
  expect(reversed.entries.map(item=>item.movement)).toEqual([0,9000,-3500,-5500]);
  expect(reversed).toMatchObject({balance:20000,paid:0,voided:false});
  expect((await post('void',id(1746))).status()).toBe(409);
  const unpaid={invoice:id(1740)};
  expect((await post('open',undefined,15000,unpaid)).status()).toBe(201);
  expect((await post('void',id(1741),undefined,unpaid)).status()).toBe(200);
  expect((await post('capture',id(1742),15000,unpaid)).status()).toBe(409);
  expect(await read(unpaid.invoice)).toMatchObject({paid:0,balance:0,voided:true,entries:[{kind:'void'}]});
  expect(await entries(db,key)).toEqual(recorded);
  expect(await amount(db,key)).toEqual(original);
});

// Existing financial rows with two concurrent plans, including a part-paid
// invoice. No new billing routines are needed to expose the old display error.
test('billing-existing-balances show every posted transfer, exact paise and only the selected child',async({page,login,browser})=>{
  const {db,student}=await ledgerStudent();
  const find=async alias=>(await rows(db.from('users').select('id')
    .eq('email',alias+'@skillarc-fixtures.invalid').single())).id;
  const owner=await find('ledger-existing'),parent=await find('ledger-household');
  await rows(db.from('students').upsert({id:owner,institution_id:id(100),program_id:id(1700),
    section_id:id(1701),semester:1,registration_number:'EXISTING-1'}));
  await rows(db.from('parent_student_relations').insert([owner,student].map((student_id,i)=>({
    id:id(1747+i),parent_id:parent,student_id,relationship:'guardian',
  }))));
  await rows(db.from('payment_plans').insert([400.2,125.05].map((total_amount,i)=>({
    id:id(1749+i),student_id:owner,institution_id:id(100),total_amount,
    created_at:i?'2026-01-01T10:00:00':'2025-01-01T10:00:00',
  }))));
  await rows(db.from('invoices').insert([400.2,125.05].map((amount_due,i)=>({
    id:id(1751+i),payment_plan_id:id(1749+i),amount_due,installment_no:1,
    status:i?'PAID':'PARTIALLY_PAID',due_date:i?'2026-02-01':'2025-02-01',
  }))));
  await rows(db.from('payments').insert([90.1,125.05].map((amount_paid,i)=>({
    id:id(1753+i),invoice_id:id(1751+i),amount_paid,payment_method:'BANK_TRANSFER',
    reference_no:'SYN-PAST-'+i,paid_at:'2026-01-15T06:30:00',
  }))));
  const check=async tab=>{
    for(const value of ['₹525.25','₹215.15','₹310.10']){
      await expect(tab.getByText(value,{exact:true}).first()).toBeVisible({timeout:5000});
    }
    await expect(tab.getByText('1/2 Paid',{exact:true})).toBeVisible();
    await expect(tab.getByText('Partly paid · overdue',{exact:true})).toBeVisible();
    await expect(tab.getByText(/SYN-PAST/)).toHaveCount(0);
  };
  await login('ledger-existing',studentPage);
  await check(page);
  const other=await browser.newPage();
  try {
    await signIn(other,'ledger-household',familyPage);
    const choose=other.getByRole('combobox',{name:'Student',exact:true});
    await choose.selectOption(owner);
    await check(other);
    await choose.selectOption(student);
    await expect(other.getByText('₹525.25',{exact:true})).toHaveCount(0);
    await choose.selectOption(owner);
    await check(other);
    await rows(db.from('parent_student_relations').delete().eq('id',id(1747)));
    await other.reload();
    await expect(other.getByRole('heading',{name:'[Synthetic] ledger-learner',exact:true})).toBeVisible();
    await expect(other.getByText('₹525.25',{exact:true})).toHaveCount(0);
    const direct=await asUser('ledger-household');
    expect(await rows(statement(direct,owner))).toEqual([]);
    const response=await other.goto(familyPage+'?student_id='+owner);
    expect(await response.text()).not.toContain('EXISTING-1');
  }finally{
    await other.close();
  }
});

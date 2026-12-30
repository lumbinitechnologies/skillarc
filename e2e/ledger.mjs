import {fixtureId as id} from '../scripts/fixtures/academic.mjs';
import {person} from './course.mjs';
import {fixtures,rows} from './local.mjs';

export const campus=id(100);
export const adminPage='/dashboard/institution-admin/billing';
export const studentPage='/dashboard/student/billing';
export const familyPage='/dashboard/parent/billing';
export const link={id:id(1702),relationship:'guardian'};
export const amount=(db,key)=>rows(db.from('invoices').select('*').eq('id',key).single());
export const entries=(db,key)=>rows(db.from('payments').select('*').eq('invoice_id',key).order('paid_at'));
export const statement=(client,key,site=campus)=>client.rpc('billing_statement',{
  p_institution:site,p_student:key,
});
export const collect=(client,invoice,request,paid,expected,reference,extra={})=>client.rpc('record_invoice_payment',{
  p_invoice:invoice,p_request:id(request),p_amount:paid,p_expected:expected,p_reference:reference,...extra,
});
export async function ledgerStudent(){
  const db=fixtures();
  const [student,guardian,peer]=await Promise.all(['ledger-learner','ledger-family','ledger-peer'].map(person));
  const section=id(1701),program=id(1700);
  await rows(db.from('programs').upsert({id:program,institution_id:campus,organization_id:id(1),
    department_id:id(101),name:'Bursary fixture'}));
  await rows(db.from('sections').upsert({id:section,institution_id:campus,program_id:program,
    semester:1,name:'Accountancy'}));
  await rows(db.from('students').upsert([student,peer].map((key,i)=>({id:key,program_id:program,
    semester:1,institution_id:campus,section_id:section,registration_number:'LEDGER-'+(1+i)}))));
  const relation={...link,student_id:student,parent_id:guardian};
  await rows(db.from('parent_student_relations').upsert(relation));
  return {db,student,guardian,relation,peer};
}
export async function invoice(number,amountDue,overrides={}){
  const fixture=await ledgerStudent();
  const {db,peer}=fixture;
  const plan=id(number),key=id(number+1);
  await rows(db.from('payment_plans').insert({
    id:plan,institution_id:campus,student_id:peer,total_amount:amountDue,
  }));
  await rows(db.from('invoices').insert({
    id:key,payment_plan_id:plan,due_date:'2099-07-15',amount_due:amountDue,status:'UNPAID',installment_no:1,...overrides,
  }));
  return {...fixture,plan,key};
}

BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.b(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95940000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name,features) VALUES
  (pg_temp.b(1),'Billing fixtures',ARRAY['billing']),
  (pg_temp.b(2),'Other org',ARRAY['billing']);
INSERT INTO institutions(id,name,organization_id,academic_time_zone)
  SELECT pg_temp.b(n),'Campus '||n,pg_temp.b(CASE WHEN n=5 THEN 2 ELSE 1 END),'Asia/Kolkata'
  FROM generate_series(3,5) n;
INSERT INTO users(id,role,organization_id,institution_id,is_active,name)
 SELECT pg_temp.b(n),r,CASE WHEN n=19 THEN NULL WHEN n IN (15,18) THEN pg_temp.b(2) ELSE pg_temp.b(1) END,
     CASE WHEN n IN (17,18,19) THEN NULL WHEN n IN (14,15) THEN pg_temp.b(n-10) ELSE pg_temp.b(3) END,
     n<>20,'User '||n
 FROM (VALUES(10,'STUDENT'),(11,'PARENT'),(12,'FACULTY'),(13,'INSTITUTION_ADMIN'),(14,'INSTITUTION_ADMIN'),
    (15,'INSTITUTION_ADMIN'),(16,'STUDENT'),(17,'ORG_ADMIN'),(18,'ORG_ADMIN'),(19,'SUPER_ADMIN'),
    (20,'INSTITUTION_ADMIN')) list(n,r);
INSERT INTO students(id,institution_id) VALUES(pg_temp.b(10),pg_temp.b(3)),(pg_temp.b(16),pg_temp.b(3));
INSERT INTO parent_student_relations(parent_id,student_id,relationship)
 VALUES(pg_temp.b(11),pg_temp.b(10),'guardian');
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',pg_temp.b(n)::text,true);
END
$$;
CREATE FUNCTION pg_temp.statement() RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.billing_statement(pg_temp.b(3),pg_temp.b(10))
$$;
CREATE FUNCTION pg_temp.plan(n int DEFAULT 30,total numeric DEFAULT 333.35,parts int DEFAULT 3)
RETURNS uuid LANGUAGE sql AS $$
  SELECT public.create_installment_plan(pg_temp.b(10),pg_temp.b(n),total,parts,'2099-12-31')
$$;
CREATE FUNCTION pg_temp.pay(n int,amount numeric DEFAULT 11.12,due numeric DEFAULT 111.12,ref text DEFAULT 'SYN-101')
RETURNS uuid LANGUAGE sql AS $$
  SELECT public.record_invoice_payment(current_setting('test.invoice')::uuid,pg_temp.b(n),amount,due,ref)
$$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(13);
SELECT throws_ok('SELECT pg_temp.plan(30,0.99)','23514',NULL,'minimum kept');
SELECT throws_ok('SELECT pg_temp.plan(30,150.019)','23514',NULL,'reject fractional paise');
SELECT throws_ok('SELECT pg_temp.plan(30,200,0)','23514',NULL,'no empty plan');
SELECT is(pg_temp.statement(),'[]'::jsonb,'invalid plans wrote nothing');
SELECT is(pg_temp.plan(),pg_temp.plan(),'plan retry');
SELECT throws_ok('SELECT pg_temp.plan(30,222)','23505',NULL,'conflicting request key');
SELECT throws_ok('SELECT pg_temp.plan(31)','23505',NULL,'same commitment in another tab');
SELECT is((SELECT count(*)::int FROM public.payment_plans),1,'one plan');
SELECT is((SELECT count(*)::int FROM public.invoices),3,'three invoices');
SELECT is((SELECT sum(amount_due) FROM public.invoices),333.35,'schedule reconciles');
SELECT is((SELECT amount_due FROM public.invoices WHERE installment_no=3),111.11,'remainder is exact');
SELECT is((SELECT due_date FROM public.invoices WHERE installment_no=2),date '2100-02-28','calendar month end');
SELECT set_config('test.invoice',(SELECT id::text FROM public.invoices WHERE installment_no=1),true);
SELECT throws_ok('UPDATE public.invoices SET status=''PAID''','42501',NULL,'direct paid label denied');
SELECT throws_ok('UPDATE public.invoices SET status=''CANCELLED''','42501',NULL,'no operational void');
SELECT throws_ok('DELETE FROM public.payment_plans','42501',NULL,'preserve plans');
SELECT throws_ok('DELETE FROM public.invoices','42501',NULL,'preserve invoices');
SELECT throws_ok('SELECT * FROM public.payments','42501',NULL,'raw ledger stays private');
SELECT throws_ok('DELETE FROM public.payments','42501',NULL,'no removal of receipts');
SELECT throws_ok($$INSERT INTO public.payments(invoice_id,amount_paid,payment_method)
  VALUES(current_setting('test.invoice')::uuid,-10,'REFUND')$$,'42501',NULL,'no direct reversal');
SELECT throws_ok('SELECT * FROM skillarc_private.billing_requests','42501',NULL,'request history private');
SELECT throws_ok('SELECT pg_temp.pay(35,-1)','23514',NULL,'no negative payments');
SELECT throws_ok('SELECT pg_temp.pay(35,0)','23514',NULL,'no zero payments');
SELECT throws_ok($$SELECT pg_temp.pay(35,'Infinity')$$,'23514',NULL,'finite amounts only');
SELECT throws_ok($$SELECT pg_temp.pay(35,'NaN')$$,'23514',NULL,'no undefined amount');
SELECT throws_ok('SELECT pg_temp.pay(35,1.006)','23514',NULL,'do not round invalid entries silently');
SELECT throws_ok('SELECT pg_temp.pay(35,111.13)','23514',NULL,'do not collect more than billed');
SELECT throws_ok($$SELECT pg_temp.pay(35,1,111.12,'')$$,'23514',NULL,'reference required');
SELECT throws_ok('SELECT pg_temp.pay(35,1,12)','40001',NULL,'stale amount');
SELECT is(pg_temp.pay(35),pg_temp.pay(35),'duplicate confirmation');
SELECT is((pg_temp.statement()->0->>'paid')::numeric,11.12,'paid counter');
SELECT is((pg_temp.statement()->0->>'balance')::numeric,322.23,'outstanding after installment');
SELECT is(pg_temp.statement()#>>'{0,installments,0,state}','PARTIALLY_PAID','partial settlement');
SELECT is(pg_temp.statement()#>>'{0,installments,0,transactions,0,reference}','SYN-101','staff can reconcile receipt');
SELECT throws_ok($$SELECT pg_temp.pay(36,50,100,' syn-101 ')$$,'23505',NULL,'case insensitive transfer identity');
SELECT throws_ok($$SELECT pg_temp.pay(35,1,100,'ALT')$$,'23505',NULL,'a retry must have identical terms');
SELECT throws_ok('SELECT pg_temp.pay(36,11.12)','40001',NULL,'cannot reuse old balance');
SELECT pg_temp.actor(10);
SELECT is((pg_temp.statement()#>>'{0,installments,0,remaining}')::numeric,100.00,'student can see invoice balance');
SELECT is(pg_temp.statement()#>'{0,installments,0,transactions}','[]'::jsonb,'no staff details for student');
SELECT throws_ok('SELECT pg_temp.pay(36)','42501',NULL,'student cannot attest settlement');
SELECT pg_temp.actor(11);
SELECT is(jsonb_array_length(pg_temp.statement()),1,'linked family has summary');
SELECT is(pg_temp.statement()#>'{0,installments,0,transactions}','[]'::jsonb,'no bank details for family');
SELECT throws_ok('SELECT pg_temp.pay(36)','42501',NULL,'family cannot confirm payments');
SELECT pg_temp.actor(12);
SELECT is(pg_temp.statement(),'[]'::jsonb,'faculty cannot read amount');
SELECT throws_ok('SELECT pg_temp.pay(36)','42501',NULL,'faculty cannot confirm');
SELECT pg_temp.actor(16);
SELECT is(pg_temp.statement(),'[]'::jsonb,'no peer disclosure');
SELECT throws_ok('SELECT pg_temp.plan(39,500)','42501',NULL,'peers cannot create commitments');
SELECT pg_temp.actor(14);
SELECT is(pg_temp.statement(),'[]'::jsonb,'campus mismatch');
SELECT throws_ok('SELECT pg_temp.pay(36)','42501',NULL,'campus mismatch on payment');
SELECT pg_temp.actor(15);
SELECT is(pg_temp.statement(),'[]'::jsonb,'other institution and organization');
SELECT throws_ok('SELECT pg_temp.plan(39,500)','42501',NULL,'other institution denied');
SELECT pg_temp.actor(18);
SELECT is(pg_temp.statement(),'[]'::jsonb,'other organization denied');
SELECT throws_ok('SELECT pg_temp.pay(36)','42501',NULL,'other organization cannot settle');
SELECT pg_temp.actor(20);
SELECT is(pg_temp.statement(),'[]'::jsonb,'inactive administrator');
SELECT throws_ok('SELECT pg_temp.pay(36)','42501',NULL,'inactive cannot confirm');
SELECT pg_temp.actor(17);
SELECT is(pg_temp.statement()#>>'{0,installments,0,transactions,0,reference}','SYN-101','organization staff reconcile');
SELECT ok(pg_temp.pay(36,50,100,'SYN-102') IS NOT NULL,'second payment');
SELECT pg_temp.actor(19);
SELECT is((pg_temp.statement()->0->>'paid')::numeric,61.12,'super admin can reconcile');
SELECT ok(pg_temp.pay(37,50,50,'SYN-103') IS NOT NULL,'remaining amount only');
SELECT is(pg_temp.statement()#>>'{0,installments,0,state}','PAID','full after three separate transfers');
SELECT is((pg_temp.statement()->0->>'balance')::numeric,222.23,'other invoices still outstanding');
SELECT is(jsonb_array_length(pg_temp.statement()#>'{0,installments,0,transactions}'),3,'independent receipts');
SELECT throws_ok($$SELECT pg_temp.pay(38,1,0,'SYN-104')$$,'23514',NULL,'no additional settlement');
RESET ROLE;
SELECT is((SELECT recorded_by FROM payments WHERE reference_no='SYN-102'),pg_temp.b(17),'payment attribution');
SELECT is((SELECT count(*)::int FROM payments),3,'only accepted payments persisted');
DELETE FROM parent_student_relations WHERE parent_id=pg_temp.b(11);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(11);
SELECT is(pg_temp.statement(),'[]'::jsonb,'link revoked');
SELECT is((SELECT count(*)::int FROM invoices),0,'no raw invoices for former family');
RESET ROLE;
UPDATE organizations SET features='{}' WHERE id=pg_temp.b(1);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(13);
SELECT is(pg_temp.statement(),'[]'::jsonb,'feature gate');
SELECT is((SELECT count(*)::int FROM payment_plans),0,'feature gate on plans');
SELECT is((SELECT count(*)::int FROM invoices),0,'feature gate on invoices');
SELECT throws_ok('SELECT pg_temp.pay(35)','42501',NULL,'recheck license on retry');
SELECT throws_ok('SELECT pg_temp.plan(40,500)','42501',NULL,'no new plan when disabled');
RESET ROLE;
UPDATE organizations SET features=ARRAY['billing'] WHERE id=pg_temp.b(1);
UPDATE invoices SET status='PAID' WHERE installment_no=3;
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(13);
SELECT is(pg_temp.statement()#>>'{0,reconciled}','false','contradictory historical status');
SELECT is(pg_temp.statement()#>'{0,balance}','null'::jsonb,'do not guess a balance');
SELECT set_config('test.invoice',(SELECT id::text FROM invoices WHERE installment_no=2),true);
SELECT throws_ok($$SELECT pg_temp.pay(38,11.12,111.12,'SYN-104')$$,'23514',NULL,'pause further transfers on inconsistent plan');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM payments),3,'reconciliation pending preserves posted history');
SELECT is((SELECT sum(amount_paid) FROM payments),111.12,'no inferred transfer or adjustment');
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT public.billing_statement(NULL,NULL)','42501',NULL,'no public statement');
SELECT throws_ok('SELECT public.record_invoice_payment(NULL,NULL,NULL,NULL,NULL)','42501',NULL,'no public confirmation');
SELECT throws_ok('SELECT public.create_installment_plan(NULL,NULL,NULL,NULL,NULL)','42501',NULL,'no public charge');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;

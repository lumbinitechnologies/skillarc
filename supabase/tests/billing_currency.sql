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
-- The accepted AUD amount is displayed unchanged; only INR may be posted
-- until an operational policy authorizes another currency.
INSERT INTO public.payment_plans(id,student_id,institution_id,total_amount,currency) VALUES
  (pg_temp.b(100),pg_temp.b(10),pg_temp.b(3),123456.78,'AUD'),
  (pg_temp.b(101),pg_temp.b(10),pg_temp.b(3),500,NULL),
  (pg_temp.b(102),pg_temp.b(10),pg_temp.b(3),600,'USD'),
  (pg_temp.b(103),pg_temp.b(10),pg_temp.b(3),100,'INR');
INSERT INTO public.invoices(id,payment_plan_id,amount_due,due_date,status,installment_no) VALUES
  (pg_temp.b(110),pg_temp.b(100),123456.78,'2099-01-01','UNPAID',1),
  (pg_temp.b(111),pg_temp.b(101),500,'2099-01-01','UNPAID',1),
  (pg_temp.b(112),pg_temp.b(102),600,'2099-01-01','UNPAID',1),
  (pg_temp.b(113),pg_temp.b(103),100,'2099-01-01','UNPAID',1);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(13);
SELECT is((SELECT value->>'currency' FROM jsonb_array_elements(pg_temp.statement()) value WHERE value->>'id'=pg_temp.b(100)::text),'AUD','statement preserves AUD currency');
SELECT is((SELECT (value->>'total')::numeric FROM jsonb_array_elements(pg_temp.statement()) value WHERE value->>'id'=pg_temp.b(100)::text),123456.78,'statement preserves AUD amount');
SELECT ok((SELECT value->'currency' = 'null'::jsonb FROM jsonb_array_elements(pg_temp.statement()) value WHERE value->>'id'=pg_temp.b(101)::text),'unknown currency remains null');
SELECT throws_ok(format('SELECT public.record_invoice_payment(%L,%L,10,123456.78,%L)',pg_temp.b(110),pg_temp.b(120),'AUD-TEST'),'23514',NULL,'AUD posting on hold');
SELECT throws_ok(format('SELECT public.record_invoice_payment(%L,%L,10,500,%L)',pg_temp.b(111),pg_temp.b(121),'UNKNOWN-TEST'),'23514',NULL,'unknown currency posting on hold');
SELECT throws_ok(format('SELECT public.record_invoice_payment(%L,%L,10,600,%L)',pg_temp.b(112),pg_temp.b(122),'USD-TEST'),'23514',NULL,'unsupported currency posting on hold');
SELECT is(public.record_invoice_payment(pg_temp.b(113),pg_temp.b(123),10,100,'INR-TEST'),public.record_invoice_payment(pg_temp.b(113),pg_temp.b(123),10,100,'INR-TEST'),'INR posting remains idempotent');
SELECT lives_ok(format('SELECT public.create_installment_plan(%L,%L,123456.78,1,%L)',
  pg_temp.b(10),pg_temp.b(125),'2099-01-01'),'matching AUD plan is not an INR duplicate');
SELECT throws_ok(format('SELECT public.create_installment_plan(%L,%L,123456.78,1,%L)',
  pg_temp.b(10),pg_temp.b(126),'2099-01-01'),'23505',NULL,'matching INR plan is still held');
SELECT pg_temp.actor(14);
SELECT throws_ok(format('SELECT public.record_invoice_payment(%L,%L,10,123456.78,%L)',pg_temp.b(110),pg_temp.b(124),'OUTSIDE-TEST'),'42501',NULL,'outside campus denied');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.payments WHERE invoice_id IN (pg_temp.b(110),pg_temp.b(111),pg_temp.b(112))),0,'held postings write no payments');
SELECT is((SELECT count(*)::int FROM public.payments WHERE invoice_id=pg_temp.b(113)),1,'INR retry writes one payment');
SELECT * FROM finish();
ROLLBACK;

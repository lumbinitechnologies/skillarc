-- Manual transfers only. Never infer an external settlement from a status,
-- update a posted transaction or cancel a financial obligation here.
ALTER TABLE public.payments ADD COLUMN recorded_by uuid;
CREATE INDEX IF NOT EXISTS payment_receipts_invoice_idx ON public.payments(invoice_id,paid_at,id);
CREATE INDEX IF NOT EXISTS invoice_installments_plan_idx ON public.invoices(payment_plan_id,installment_no,id);
CREATE INDEX IF NOT EXISTS payment_plans_campus_student_idx ON public.payment_plans(institution_id,student_id);

CREATE TABLE skillarc_private.billing_requests (
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  institution_id uuid NOT NULL,
  operation text NOT NULL CHECK(operation IN ('plan','payment')),
  reference text,
  arguments jsonb NOT NULL,
  result uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor,request_id)
);
CREATE UNIQUE INDEX billing_reference_once ON skillarc_private.billing_requests(institution_id,reference)
  WHERE reference IS NOT NULL;
ALTER TABLE skillarc_private.billing_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.billing_requests FROM PUBLIC,anon,authenticated,service_role;

-- The previous policies already recognized these staff scopes. Keep family
-- and student reads tied to existing links and the current feature setting.
CREATE FUNCTION skillarc_private.billing_access(p_campus uuid,p_student uuid,p_manage boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users u
    JOIN public.institutions i ON i.id=p_campus
    JOIN public.organizations o ON o.id=i.organization_id
    JOIN public.students st ON st.id=p_student AND st.institution_id=i.id
    WHERE u.id=auth.uid() AND u.is_active AND 'billing'=ANY(o.features)
      AND (u.role='SUPER_ADMIN' OR (u.role='ORG_ADMIN' AND u.organization_id=o.id)
        OR (u.institution_id=i.id AND (
          u.role='INSTITUTION_ADMIN' OR (NOT p_manage AND (
            (u.role='STUDENT' AND u.id=st.id) OR
            (u.role='PARENT' AND public.user_is_linked_student(st.id))
          ))
        ))
      )
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.billing_access(uuid,uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.billing_access(uuid,uuid,boolean) TO authenticated;

CREATE POLICY enabled_statement_scope ON public.payment_plans AS RESTRICTIVE FOR SELECT TO authenticated
  USING (skillarc_private.billing_access(institution_id,student_id,false));
CREATE POLICY enabled_invoice_scope ON public.invoices AS RESTRICTIVE FOR SELECT TO authenticated
  USING (EXISTS (SELECT FROM public.payment_plans p WHERE p.id=payment_plan_id));
REVOKE ALL ON public.payment_plans,public.invoices,public.payments FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.payment_plans,public.invoices TO authenticated;

-- Derive invoice balances from posted receipts, not from a status label.
-- Existing conflicting records are visible for manual reconciliation only.
CREATE FUNCTION skillarc_private.invoice_state(p_invoice uuid)
RETURNS TABLE(received numeric,remaining numeric,consistent boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  WITH entries AS (
    SELECT coalesce(sum(p.amount_paid),0) AS paid,
      coalesce(bool_and(p.amount_paid>0 AND p.amount_paid<=9999999999.99
        AND p.amount_paid=round(p.amount_paid,2)),true) AS valid
    FROM public.payments p WHERE p.invoice_id=p_invoice
  )
  SELECT e.paid,i.amount_due-e.paid,
    e.valid AND i.amount_due BETWEEN 0 AND 9999999999.99
      AND i.amount_due=round(i.amount_due,2) AND e.paid<=i.amount_due
      AND CASE i.status
        WHEN 'PAID' THEN e.paid=i.amount_due
        WHEN 'UNPAID' THEN e.paid=0
        WHEN 'OVERDUE' THEN e.paid<i.amount_due
        WHEN 'PARTIALLY_PAID' THEN e.paid>0 AND e.paid<i.amount_due
        WHEN 'CANCELLED' THEN e.paid=0
        ELSE false END
  FROM public.invoices i CROSS JOIN entries e WHERE i.id=p_invoice
$$;
REVOKE ALL ON FUNCTION skillarc_private.invoice_state(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.plan_consistent(p_plan uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.payment_plans p
    JOIN public.invoices i ON i.payment_plan_id=p.id
    CROSS JOIN LATERAL skillarc_private.invoice_state(i.id) f
    WHERE p.id=p_plan
    GROUP BY p.id,p.total_amount
    HAVING sum(i.amount_due) FILTER(WHERE i.status<>'CANCELLED')=p.total_amount
      AND bool_and(f.consistent)
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.plan_consistent(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.billing_statement(p_institution uuid,p_student uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  WITH allowed AS MATERIALIZED (
    SELECT p.*,u.name,st.registration_number,pr.name AS program,i.name AS campus,
      (now() AT TIME ZONE i.academic_time_zone)::date AS today,
      skillarc_private.billing_access(p.institution_id,p.student_id,true) AS staff,
      skillarc_private.plan_consistent(p.id) AS consistent
    FROM public.payment_plans p
    JOIN public.institutions i ON i.id=p.institution_id
    JOIN public.students st ON st.id=p.student_id AND st.institution_id=p.institution_id
    JOIN public.users u ON u.id=p.student_id
    LEFT JOIN public.programs pr ON pr.id=st.program_id AND pr.institution_id=p.institution_id
    WHERE p.institution_id=p_institution AND (p_student IS NULL OR p.student_id=p_student)
      AND skillarc_private.billing_access(p.institution_id,p.student_id,false)
  ), statements AS (
    SELECT a.id,a.created_at,a.total_amount,a.student_id,a.name,a.campus,
      a.program,a.registration_number,a.consistent,
      coalesce(sum(f.received) FILTER(WHERE i.status<>'CANCELLED'),0) AS paid,
      coalesce(jsonb_agg(jsonb_build_object(
        'id',i.id,'due',i.due_date,'amount',i.amount_due,'state',i.status,
        'paid',CASE WHEN a.consistent THEN f.received END,
        'remaining',CASE WHEN a.consistent AND i.status<>'CANCELLED' THEN f.remaining END,
        'overdue',a.consistent AND i.status<>'CANCELLED' AND f.remaining>0 AND a.today IS NOT NULL AND i.due_date<a.today,
        'lastPaid',CASE WHEN a.consistent THEN (SELECT max(p.paid_at) AT TIME ZONE 'UTC'
          FROM public.payments p WHERE p.invoice_id=i.id) END,
        'transactions',CASE WHEN a.staff THEN coalesce((
          SELECT jsonb_agg(jsonb_build_object('id',p.id,'amount',p.amount_paid,
             'method',p.payment_method,'at',p.paid_at AT TIME ZONE 'UTC',
             'reference',CASE WHEN p.recorded_by IS NOT NULL THEN p.reference_no END)
            ORDER BY p.paid_at,p.id)
          FROM public.payments p WHERE p.invoice_id=i.id
        ),'[]'::jsonb) ELSE '[]'::jsonb END
      ) ORDER BY i.due_date,i.installment_no,i.id) FILTER(WHERE i.id IS NOT NULL),'[]'::jsonb) AS installments
    FROM allowed a LEFT JOIN public.invoices i ON i.payment_plan_id=a.id
    LEFT JOIN LATERAL skillarc_private.invoice_state(i.id) f ON true
    GROUP BY a.id,a.created_at,a.total_amount,a.student_id,a.name,a.campus,
      a.program,a.registration_number,a.consistent
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'studentId',student_id,'studentName',name,'program',program,'campus',campus,
    'registration',registration_number,'total',total_amount,
    'reconciled',consistent,'paid',CASE WHEN consistent THEN paid END,
    'balance',CASE WHEN consistent THEN total_amount-paid END,
    'installments',installments
  ) ORDER BY created_at DESC,id),'[]'::jsonb) FROM statements
$$;
REVOKE ALL ON FUNCTION public.billing_statement(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.billing_statement(uuid,uuid) TO authenticated;

CREATE FUNCTION public.record_invoice_payment(p_invoice uuid,p_request uuid,p_amount numeric,
  p_expected numeric,p_reference text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
  plan public.payment_plans%ROWTYPE;
  invoice public.invoices%ROWTYPE;
  receipt uuid;
  previous skillarc_private.billing_requests%ROWTYPE;
  normalized text:=upper(btrim(p_reference));
  payload jsonb:=jsonb_build_array(p_invoice,p_amount,p_expected,upper(btrim(p_reference)));
  outstanding numeric;
BEGIN
  SELECT p.* INTO plan FROM public.payment_plans p
    JOIN public.invoices i ON i.payment_plan_id=p.id
    WHERE i.id=p_invoice AND skillarc_private.billing_access(p.institution_id,p.student_id,true)
    FOR UPDATE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO invoice FROM public.invoices WHERE id=p_invoice AND payment_plan_id=plan.id FOR UPDATE;
  IF NOT FOUND OR NOT skillarc_private.billing_access(plan.institution_id,plan.student_id,true)
    THEN RAISE EXCEPTION 'Invoice unavailable' USING ERRCODE='42501'; END IF;
  IF p_request IS NULL OR p_amount IS NULL OR p_amount<=0 OR p_amount>9999999999.99
    OR p_amount<>round(p_amount,2) OR p_expected IS NULL OR normalized IS NULL
    OR normalized !~ '^[A-Z0-9][A-Z0-9/_-]{2,63}$' THEN
    RAISE EXCEPTION 'Check receipt amount and reference' USING ERRCODE='23514';
  END IF;
  SELECT * INTO previous FROM skillarc_private.billing_requests r
    WHERE r.actor=auth.uid() AND r.request_id=p_request;
  IF FOUND THEN
    IF previous.operation<>'payment' OR previous.arguments<>payload THEN
      RAISE EXCEPTION 'Conflicting request' USING ERRCODE='23505';
    END IF;
    RETURN previous.result;
  END IF;
  IF invoice.status='CANCELLED' OR NOT skillarc_private.plan_consistent(plan.id) THEN
    RAISE EXCEPTION 'Reconciliation required' USING ERRCODE='23514';
  END IF;
  SELECT f.remaining INTO outstanding FROM skillarc_private.invoice_state(invoice.id) f;
  IF p_expected IS DISTINCT FROM outstanding THEN
    RAISE EXCEPTION 'Balance changed' USING ERRCODE='40001';
  END IF;
  IF p_amount>outstanding OR outstanding<=0 THEN
    RAISE EXCEPTION 'Amount exceeds balance' USING ERRCODE='23514';
  END IF;
  -- Check historical references without assuming they are unique. A unique
  -- index on new requests also protects simultaneous writes to other plans.
  IF EXISTS (
    SELECT FROM public.payments pay
    JOIN public.invoices i ON i.id=pay.invoice_id
    JOIN public.payment_plans p ON p.id=i.payment_plan_id
    WHERE p.institution_id=plan.institution_id AND upper(btrim(pay.reference_no))=normalized
  ) THEN RAISE EXCEPTION 'Reference already recorded' USING ERRCODE='23505'; END IF;
  INSERT INTO public.payments(invoice_id,amount_paid,paid_at,payment_method,reference_no,recorded_by)
    VALUES(invoice.id,p_amount,clock_timestamp() AT TIME ZONE 'UTC','BANK_TRANSFER',normalized,actor)
    RETURNING id INTO receipt;
  UPDATE public.invoices SET status=CASE WHEN p_amount=outstanding THEN 'PAID' ELSE 'PARTIALLY_PAID' END
    WHERE id=invoice.id;
  INSERT INTO skillarc_private.billing_requests(actor,request_id,institution_id,operation,reference,arguments,result)
    VALUES(actor,p_request,plan.institution_id,'payment',normalized,payload,receipt);
  RETURN receipt;
END
$$;
REVOKE ALL ON FUNCTION public.record_invoice_payment(uuid,uuid,numeric,numeric,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.record_invoice_payment(uuid,uuid,numeric,numeric,text) TO authenticated;

-- One manual plan per confirmed request. The existing two-month schedule
-- uses its explicitly chosen first due date as the anchor, including at
-- month end. Distribute spare paise to the earliest installments.
CREATE FUNCTION public.create_installment_plan(p_student uuid,p_request uuid,p_total numeric,
  p_count integer,p_due date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
  campus uuid;
  today date;
  plan uuid;
  previous skillarc_private.billing_requests%ROWTYPE;
  payload jsonb:=jsonb_build_array(p_student,p_total,p_count,p_due);
  minor bigint;
BEGIN
  SELECT s.institution_id,(now() AT TIME ZONE i.academic_time_zone)::date
    INTO campus,today
    FROM public.students s JOIN public.institutions i ON i.id=s.institution_id
    JOIN public.users learner ON learner.id=s.id AND learner.role='STUDENT' AND learner.is_active
      AND learner.institution_id=i.id
    WHERE s.id=p_student AND s.withdrawn_on IS NULL
      AND skillarc_private.billing_access(i.id,p_student,true)
    FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Student unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO previous FROM skillarc_private.billing_requests r
    WHERE r.actor=auth.uid() AND r.request_id=p_request;
  IF FOUND THEN
    IF previous.operation<>'plan' OR previous.arguments<>payload THEN
      RAISE EXCEPTION 'Conflicting request' USING ERRCODE='23505';
    END IF;
    RETURN previous.result;
  END IF;
  IF p_total IS NULL OR p_total<100 OR p_total>9999999999.99 OR round(p_total,2)<>p_total
    OR p_count IS NULL OR p_count NOT IN (1,2,3,4,6) OR p_total*100<p_count
    OR today IS NULL OR p_due IS NULL OR NOT isfinite(p_due) OR p_due<today OR p_due>date '9997-12-31'
    OR p_request IS NULL THEN
    RAISE EXCEPTION 'Invalid plan' USING ERRCODE='23514';
  END IF;
  minor:=(p_total*100)::bigint;
  -- Distinct requests with the same schedule need a staff review. Do not
  -- create a second obligation just because the form was reopened.
  IF EXISTS (
    SELECT FROM public.payment_plans p
    WHERE p.student_id=p_student AND p.institution_id=campus AND p.total_amount=p_total
      AND (SELECT count(*) FROM public.invoices i WHERE i.payment_plan_id=p.id)=p_count
      AND (SELECT min(i.due_date) FROM public.invoices i WHERE i.payment_plan_id=p.id)=p_due
  ) THEN RAISE EXCEPTION 'Similar plan already exists' USING ERRCODE='23505'; END IF;
  INSERT INTO public.payment_plans(student_id,institution_id,total_amount)
    VALUES(p_student,campus,p_total) RETURNING id INTO plan;
  INSERT INTO public.invoices(payment_plan_id,installment_no,amount_due,due_date,status)
    SELECT plan,n+1,(minor/p_count+CASE WHEN n<minor%p_count THEN 1 ELSE 0 END)::numeric/100,
      (p_due+make_interval(months=>2*n))::date,'UNPAID'
    FROM generate_series(0,p_count-1) n;
  INSERT INTO skillarc_private.billing_requests(actor,request_id,institution_id,operation,arguments,result)
    VALUES(actor,p_request,campus,'plan',payload,plan);
  RETURN plan;
END
$$;
REVOKE ALL ON FUNCTION public.create_installment_plan(uuid,uuid,numeric,integer,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.create_installment_plan(uuid,uuid,numeric,integer,date) TO authenticated;

-- Requires 20270101155000_accepted_admission_terms.sql.
-- Manual plans created after this change preserve their program at issue.
-- Existing unsourced plans retain an unknown historical program.
ALTER TABLE public.payment_plans ADD COLUMN program_id uuid REFERENCES public.programs(id) ON DELETE SET NULL;

-- Preserve the existing statement shape while identifying each plan currency.
CREATE OR REPLACE FUNCTION public.billing_statement(p_institution uuid,p_student uuid DEFAULT NULL)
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
    LEFT JOIN public.enrolments original ON original.source_application_id=p.source_application_id
      AND original.student_id=p.student_id AND original.institution_id=p.institution_id
    LEFT JOIN public.admissions_applications application ON application.id=p.source_application_id
      AND application.student_id=p.student_id AND application.institution_id=p.institution_id
    LEFT JOIN public.programs pr ON pr.institution_id=p.institution_id AND pr.id=CASE
      WHEN p.source_application_id IS NULL THEN p.program_id
      ELSE coalesce(original.program_id,application.program_id) END
    WHERE p.institution_id=p_institution AND (p_student IS NULL OR p.student_id=p_student)
      AND skillarc_private.billing_access(p.institution_id,p.student_id,false)
  ), statements AS (
    SELECT a.id,a.created_at,a.total_amount,a.student_id,a.name,a.campus,
      a.program,a.registration_number,a.consistent,a.currency,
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
      a.program,a.registration_number,a.consistent,a.currency
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'studentId',student_id,'studentName',name,'program',program,'campus',campus,
    'registration',registration_number,'total',total_amount,'currency',currency,
    'reconciled',consistent,'paid',CASE WHEN consistent THEN paid END,
    'balance',CASE WHEN consistent THEN total_amount-paid END,
    'installments',installments
  ) ORDER BY created_at DESC,id),'[]'::jsonb) FROM statements
$$;

CREATE OR REPLACE FUNCTION public.record_invoice_payment(p_invoice uuid,p_request uuid,p_amount numeric,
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
  -- BIL-05 permits INR manual recording only. Preserve retry results above,
  -- but hold new postings for unknown and other currencies pending policy.
  IF plan.currency IS DISTINCT FROM 'INR' THEN
    RAISE EXCEPTION 'Currency requires billing policy review' USING ERRCODE='23514';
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


-- A manual INR plan is only a duplicate of the same INR schedule.
CREATE OR REPLACE FUNCTION public.create_installment_plan(p_student uuid,p_request uuid,p_total numeric,
  p_count integer,p_due date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid:=auth.uid();
  campus uuid;
  qualification uuid;
  today date;
  plan uuid;
  previous skillarc_private.billing_requests%ROWTYPE;
  payload jsonb:=jsonb_build_array(p_student,p_total,p_count,p_due);
  minor bigint;
BEGIN
  SELECT s.institution_id,p.id,(now() AT TIME ZONE i.academic_time_zone)::date
    INTO campus,qualification,today
    FROM public.students s JOIN public.institutions i ON i.id=s.institution_id
    LEFT JOIN public.programs p ON p.id=s.program_id AND p.institution_id=s.institution_id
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
    WHERE p.student_id=p_student AND p.institution_id=campus AND p.total_amount=p_total AND p.currency='INR'
      AND (SELECT count(*) FROM public.invoices i WHERE i.payment_plan_id=p.id)=p_count
      AND (SELECT min(i.due_date) FROM public.invoices i WHERE i.payment_plan_id=p.id)=p_due
  ) THEN RAISE EXCEPTION 'Similar plan already exists' USING ERRCODE='23505'; END IF;
  INSERT INTO public.payment_plans(student_id,institution_id,program_id,total_amount)
    VALUES(p_student,campus,qualification,p_total) RETURNING id INTO plan;
  INSERT INTO public.invoices(payment_plan_id,installment_no,amount_due,due_date,status)
    SELECT plan,n+1,(minor/p_count+CASE WHEN n<minor%p_count THEN 1 ELSE 0 END)::numeric/100,
      (p_due+make_interval(months=>2*n))::date,'UNPAID'
    FROM generate_series(0,p_count-1) n;
  INSERT INTO skillarc_private.billing_requests(actor,request_id,institution_id,operation,arguments,result)
    VALUES(actor,p_request,campus,'plan',payload,plan);
  RETURN plan;
END
$$;
